"""opencli 后端：通过 opencli 复用已登录 Chrome，完成发布并回读作品链接。

不启动独立浏览器，不复制 cookie，直接使用用户当前 Chrome 的登录态。
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

BRIDGE_DIR = Path(__file__).parent
# 不写死 profile id：它是「本机 Chrome 扩展」的连接标识，换电脑就会变。
# 留空表示交给 opencli 自己仲裁（读 ~/.opencli/browser-profiles.json 的
# defaultContextId，且只作为偏好，会对着真实连接匹配）。需要指定时用
# 环境变量 SAU_OPENCLI_PROFILE 或 CLI 的 --profile 参数覆盖。
OPENCLI_DEFAULT_PROFILE = os.environ.get("SAU_OPENCLI_PROFILE", "").strip()

PLATFORM_SCRIPTS = {
    "metadata": "metadata_bridge.mjs",
    "douyin": "douyin_bridge.mjs",
    "kuaishou": "kuaishou_bridge.mjs",
    "tencent": "tencent_bridge.mjs",
    "bilibili": "bilibili_bridge.mjs",
}


class OpenCliError(RuntimeError):
    """opencli 桥接失败。"""


_AI_OPTIONS = {
    "douyin": ("内容由AI生成",),
    "kuaishou": ("内容为AI生成", "内容由AI生成"),
    "tencent": ("含AI生成内容", "含有AI生成内容"),
    "bilibili": ("含AI生成内容", "含有AI生成内容"),
}

RECEIPT_PLATFORMS = frozenset(("kuaishou", "tencent", "bilibili"))


def staged_receipt(result):
    """Detect stage-aware reports even before adding the on-disk version."""
    return any(k in result for k in ("receipt_version", "receipt_sha256", "accepted", "upload_attempted", "ai_attempted"))


def verified_ai_label(platform, result):
    """Require a positive control readback, never infer a declaration from the caption."""
    fields = result.get("fields")
    if (not isinstance(fields, dict) or fields.get("ai_declared") is not True
            or result.get("ai_attempted", True) is not True
            or result.get("err") == "ai_declaration_unverified"):
        return None
    if platform == "tencent" and any(
        obj.get(k) for obj in (fields, result)
        for k in ("original_checked", "original_required", "original_confirmed", "original_terms_checked",
                  "original_source")
    ):
        return None
    label = fields.get("ai_label")
    return label if label in _AI_OPTIONS.get(platform, ()) else None


def definitely_unsubmitted(result):
    return result.get("submitted") is False and not any(
        result.get(k) for k in ("clicked", "accepted", "published", "verified_in_list", "submission_response",
                                "object_id", "work_id", "bvid", "aweme_id", "url")
    ) and result.get("stage") not in ("clicked", "receipt", "received")


def _positive_result(result):
    return (result.get("ok") is True and result.get("receipt_version", 2) == 2
            and (not staged_receipt(result) or result.get("upload_attempted") is True)
            and result.get("uploaded", True) is True
            and not any(result.get(k) for k in (
                "err", "identity_required", "confirmation_required", "access_blocked",
                "candidate_work_ids", "candidate_bvid"))
            and all(type(result[k]) is bool for k in (
                "accepted", "clicked", "ai_attempted", "prepared_only") if k in result))


def verified_original(result, required, automatic):
    fields = result.get("fields")
    if not (required or automatic or result.get("original_required") is True
            or isinstance(fields, dict) and fields.get("original_required") is True):
        return True
    if not isinstance(fields, dict) or fields.get("original_checked") is not True:
        return False
    return (not automatic or fields.get("original_source") == "preselected"
            or (fields.get("original_source") == "dialog" and fields.get("original_terms_checked") is True
                and fields.get("original_confirmed") is True))


def bili_form_issue(result, request=None):
    """Check new evidence against the plan. Old stored receipts retain their own shape."""
    fields = result.get("fields")
    if not isinstance(fields, dict):
        fields = {}
    if request is None and not any(k in fields for k in ("cover_pending", "requested_category", "category_verified")):
        return None
    cover = fields.get("cover")
    if (fields.get("cover_pending") is not False or not isinstance(cover, dict)
            or cover.get("verified") is not True or cover.get("ratio") != "4:3"
            or not isinstance(cover.get("sha256"), str) or not re.fullmatch("[0-9a-f]{64}", cover["sha256"])):
        return "cover"
    if request is not None:
        file = request.get("thumbnail")
        try:
            if not file or hashlib.sha256(Path(file).read_bytes()).hexdigest() != cover["sha256"]:
                return "cover"
        except (OSError, ValueError, TypeError):
            return "cover"
    name = request.get("categoryName") if request is not None else fields.get("requested_category")
    tid = request.get("tid") if request is not None else fields.get("requested_tid")
    if name is not None:
        if (not isinstance(name, str) or not name.strip() or tid is not None
                or fields.get("requested_tid") is not None or fields.get("category_verified") is not True
                or fields.get("requested_category") != name or fields.get("actual_category") != name):
            return "category"
    elif (type(tid) is not int or tid <= 0 or fields.get("requested_category") is not None
          or fields.get("tid_verified") is not True or fields.get("requested_tid") != tid
          or str(fields.get("actual_tid")) != str(tid)):
        return "category"
    return None


def verified_preparation(result):
    """A form is never a platform submission, even if the upload succeeded."""
    return (_positive_result(result) and result.get("prepared_only") is True
            and definitely_unsubmitted(result)
            and isinstance(result.get("fields"), dict) and bool(result["fields"])
            and (result.get("stage") == "ready" or (not staged_receipt(result) and "stage" not in result)))


def verified_submission(platform, result):
    """Accepted by the platform, not necessarily reviewed or publicly visible."""
    if (not _positive_result(result) or result.get("submitted") is not True
            or result.get("prepared_only") or result.get("clicked") is False):
        return False
    if platform == "bilibili" and bili_form_issue(result):
        return False
    modern = staged_receipt(result)
    if modern:
        if result.get("accepted") is not True or result.get("stage") != "received":
            return False
    elif (result.get("stage") not in (None, "received")
          or (platform == "tencent" and result.get("published") is False)
          or (platform != "tencent" and result.get("published") is not True)):
        # Older installations used published + response/list evidence. Never
        # apply this compatibility branch to an explicit accepted:false.
        return False
    if platform == "kuaishou":
        response = result.get("submission_response")
        if (not isinstance(response, dict) or type(response.get("status")) is not int
                or not 200 <= response["status"] < 300 or type(response.get("result")) is not int
                or response["result"] != 1):
            return False
        if modern or "method" in response or "path" in response:
            path = response.get("path")
            if not isinstance(path, str) or not re.fullmatch(r"/(?:[\w.-]+/)*video/pc/(?:isolation/)?submit", path):
                return False
            if response.get("method") != "POST" and (modern or "method" in response):
                return False
        return True
    if platform not in ("tencent", "bilibili"):
        return False
    field = "object_id" if platform == "tencent" else "bvid"
    work = result.get(field)
    if not (result.get("verified_in_list") is True and isinstance(work, str) and work.strip()):
        return False
    if platform == "tencent":
        # Keep in sync with validTencentId: a native export ID is one opaque key.
        if "/" in work:
            if not re.fullmatch(r"export/[A-Za-z0-9_-]{20,256}", work):
                return False
        elif (re.fullmatch(r"0+|null|undefined|nan|-[0-9]+|\.+", work, re.I)
              or re.search(r"[\s?#\\\x00-\x1f\x7f-\x9f\ufeff]|%(?:2f|5c)", work, re.I)):
            return False
    response = result.get("submission_response")
    if modern and platform == "bilibili":
        return bool(re.fullmatch(r"BV[a-zA-Z0-9]{10}", work)
                    and isinstance(response, dict) and response.get("success") is True
                    and response.get("kind") == "success_notice_and_new_bvid" and response.get("bvid") == work)
    if response is not None and (not isinstance(response, dict) or response.get("success") is False
                                 or response.get(field, work) != work):
        return False
    return True


def find_node() -> str:
    node = shutil.which("node")
    if not node:
        raise OpenCliError("未找到 node，opencli 后端需要 Node.js")
    return node


def _parse_result(stdout: str) -> dict:
    for line in reversed((stdout or "").strip().splitlines()):
        line = line.strip()
        if line.startswith("RESULT:"):
            try:
                return json.loads(line[len("RESULT:"):])
            except json.JSONDecodeError as exc:
                raise OpenCliError(f"桥接输出无法解析: {exc}") from exc
    raise OpenCliError("桥接未返回 RESULT 行")


def _only_ready(data):
    return (isinstance(data, dict) and data.get("ok") is True
            and not staged_receipt(data)
            and data.get("stage") == "ready" and data.get("published") is False
            and data.get("submitted") is not True and not data.get("object_id")
            and not data.get("verified_in_list") and not data.get("err"))


def _tencent_response(stdout):
    # Some older packages end in a pretty-printed object with exit code 0.
    # Only accept that output as evidence of an *unsubmitted* form.
    if not any(line.strip().startswith("RESULT:") for line in stdout.splitlines()):
        pos = stdout.rfind("\n{")
        try:
            data = json.loads(stdout[pos+1:])
        except ValueError:
            data = None
        if _only_ready(data):
            return data
    return _parse_result(stdout)


def _run_bridge(platform: str, payload: dict, *, timeout_s: int) -> dict:
    if "aiGenerated" in payload and type(payload["aiGenerated"]) is not bool:
        raise OpenCliError("AI 生成声明参数必须为布尔值")
    ai = payload.get("aiGenerated") is True
    if ai and any(payload.get(k) for k in ("autoOriginal", "requireOriginal", "directIfOffered", "reviewedRetry")):
        raise OpenCliError("AI 生成作品不能执行原创确认或恢复此前的原创任务")
    if ai and platform == "bilibili" and payload.get("creationDeclaration") != "含AI生成内容":
        raise OpenCliError("AI 生成作品缺少 B 站 AI 生成声明")
    script_name = PLATFORM_SCRIPTS.get(platform)
    if not script_name:
        raise OpenCliError(f"不支持的平台: {platform}")
    script = BRIDGE_DIR / script_name
    if not script.is_file():
        raise OpenCliError(f"桥接脚本缺失: {script}")

    if OPENCLI_DEFAULT_PROFILE:
        payload.setdefault("contextId", OPENCLI_DEFAULT_PROFILE)
    payload.setdefault("session", f"sau-{platform}")

    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False, encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False)
        args_file = fh.name

    # A unique receipt also functions as a durable lock. A process killed after
    # a submit must never make the next invocation assume no post exists.
    original_required = platform == "tencent" and payload.get("requireOriginal") is True
    if (platform in RECEIPT_PLATFORMS or ai) and payload.get("receipt"):
        path = Path(payload["receipt"])
        pending = {"ok": False, "err": "submission_uncertain", "submitted": None,
                   "title": payload.get("shortTitle") or payload.get("title"),
                   "detail": "未收到完整回执，请在作品管理查重后再处理"}
        if platform in RECEIPT_PLATFORMS:
            pending["receipt_version"] = 2
        if original_required:
            pending["original_required"] = True
        if ai:
            pending["ai_required"] = True
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open("x", encoding="utf-8") as marker:
                json.dump(pending, marker, ensure_ascii=False, indent=2)
                marker.flush()
                os.fsync(marker.fileno())
        except OSError as exc:
            os.unlink(args_file)
            raise OpenCliError(f"未启动投稿，回执文件已存在或不可写，请核对原回执: {path}") from exc

    try:
        proc = subprocess.run(
            [find_node(), str(script), args_file],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout_s,
            cwd=str(BRIDGE_DIR),
        )
    except subprocess.TimeoutExpired as exc:
        if platform == "tencent":
            raise OpenCliError("视频号命令超时，稿件状态不确定，请核对作品管理，勿重投") from exc
        raise OpenCliError(f"发布超时（{timeout_s}s）") from exc
    finally:
        try:
            os.unlink(args_file)
        except OSError:
            pass

    if proc.returncode != 0 and "RESULT:" not in (proc.stdout or ""):
        detail = (proc.stderr or proc.stdout or "").strip().splitlines()
        tail = " / ".join(detail[-3:]) if detail else "无输出"
        raise OpenCliError(f"桥接失败（exit {proc.returncode}）: {tail}")

    result = (_tencent_response(proc.stdout or "") if platform == "tencent"
              else _parse_result(proc.stdout or ""))
    if not isinstance(result, dict):
        raise OpenCliError("桥接回执格式异常，状态不确定，勿重投")
    if platform in RECEIPT_PLATFORMS:
        if sum(line.strip().startswith("RESULT:") for line in (proc.stdout or "").splitlines()) > 1:
            raise OpenCliError("桥接返回多份回执，请先核对原稿与作品，勿重投")
        if staged_receipt(result):
            result.setdefault("receipt_version", 2)
    if ai:
        result["ai_required"] = True
        if (result.get("ok") is True or result.get("prepared_only")) and not verified_ai_label(platform, result):
            if definitely_unsubmitted(result):
                result.update(ok=False, err="ai_declaration_unverified", confirmation_required=True,
                              stage="ai_declaration", detail="未核实 AI 生成声明，保留原稿，请在原页面核对。")
            else:
                result.update(ok=False, err="submission_uncertain", submitted=None,
                              detail="回执缺少 AI 生成声明依据，请先核对原稿与提交结果，勿重投。")
    if platform == "bilibili" and result.get("ok") is True:
        issue = bili_form_issue(result, payload)
        if issue and definitely_unsubmitted(result):
            reason = "横封面未核实，请在原页选横向视频帧或补 4:3 横图" if issue == "cover" else "请在原页核对分区名称"
            result.update(ok=False, err=issue + "_unverified", stage=issue, confirmation_required=True,
                          detail="工具未投稿。" + reason + "，勿再次上传。")
        elif issue:
            result.update(ok=False, err="submission_uncertain", submitted=None,
                          detail="B 站分区或横封面证据不完整，先查稿件管理，勿再次投稿。")
    if platform in RECEIPT_PLATFORMS:
        if original_required:
            result["original_required"] = True
        if platform == "tencent" and _only_ready(result) and not payload.get("prepareOnly"):
            result.update(ok=False, err="form_only", submitted=False, prepared_only=True,
                          detail="程序在填表后退出，未执行发表。保留原表单和回执，勿重复上传。")
        if result.get("ok") is not False:
            prepared = verified_preparation(result)
            original_ok = platform != "tencent" or verified_original(
                result, original_required, payload.get("autoOriginal") is True)
            valid = proc.returncode == 0 and (
                prepared if payload.get("prepareOnly") else verified_submission(platform, result))
            if not valid or not original_ok:
                # Keep the original evidence for read-only reconciliation. In
                # particular a returned ID never authorizes another submission.
                if valid and prepared and not original_ok:
                    result.update(ok=False, err="original_unconfirmed", confirmation_required=True,
                                  detail="表单未能证明已勾选原创，未提交。")
                else:
                    result.update(ok=False, err="submission_uncertain", submitted=None,
                                  detail="视频号回执缺少原创勾选依据，勿重投" if not original_ok
                                  else "回执缺少核验依据或与操作模式冲突，状态不确定，勿重投")
    if payload.get("receipt"):
        receipt_path = Path(payload["receipt"])
        receipt_path.parent.mkdir(parents=True, exist_ok=True)
        if platform == "tencent":
            result.setdefault("title", payload.get("shortTitle") or payload.get("title"))
        with tempfile.NamedTemporaryFile("w", dir=receipt_path.parent, delete=False, encoding="utf-8") as tmp:
            json.dump(result, tmp, ensure_ascii=False, indent=2)
            tmp.flush()
            os.fsync(tmp.fileno())
        os.replace(tmp.name, receipt_path)
    if result.get("err") == "ai_declaration_unverified":
        raise OpenCliError(result.get("detail") or "未能确认 AI 生成声明，请保留原稿并核对，勿重投。")
    if platform == "tencent" and result.get("err") == "duplicate_candidate":
        ids = ", ".join(result.get("candidate_work_ids") or [])
        message = result.get("detail") or "发现疑似同稿，请先在作品管理中核实，勿重投。"
        raise OpenCliError(message + (" 候选作品 ID " + ids if ids else ""))
    if platform == "tencent":
        if result.get("err") == "submission_uncertain":
            raise OpenCliError("投稿结果不确定，请先在后台核对，勿重投。" + str(result.get("detail", "")))
        if result.get("access_blocked") or result.get("err") == "site_access_denied":
            raise OpenCliError("视频号访问受限，已停止，勿重投或切换后端。")
        if result.get("err") == "original_unconfirmed" and result.get("submitted") is False:
            if (result.get("fields") or {}).get("original_entry") == "absent":
                raise OpenCliError("编辑页没有原创入口，已在发表前停止，请在原页处理，勿重复上传。")
            action = "原创条款" if result.get("confirmation_kind") == "original_terms" else "原创选择"
            raise OpenCliError(f"视频号{action}待本人确认，尚未提交，勿重复上传。")
        if result.get("confirmation_required"):
            raise OpenCliError("视频号仍有待确认提示，未获得发表回执，勿重复提交。")
    if not result.get("ok"):
        if os.environ.get("SAU_OPENCLI_DEBUG") == "1":
            for line in (proc.stderr or "").splitlines():
                if line.startswith(("[bili]", "[ks]")) and not any(
                    word in line.lower() for word in ("token", "cookie", "authorization")
                ):
                    print(line, file=os.sys.stderr)
        raise OpenCliError(
            f"发布未完成: {result.get('err')} {result.get('detail') or ''}".strip()
        )
    return result


def publish_douyin_video(
    *, video_file, title, description="", tags=None, thumbnail=None, product=None, location=None,
    session="sau-douyin", profile=None, timeout_s=900, **options,
) -> dict:
    payload = {
        "file": str(Path(video_file).expanduser().resolve()),
        "title": title,
        "desc": description,
        "tags": tags or [],
        "thumbnail": str(Path(thumbnail).expanduser().resolve()) if thumbnail else "",
    }
    if product:
        payload["product"] = product
    if location:
        payload["location"] = location
    payload.update({k: str(v.expanduser().resolve()) if isinstance(v, Path) else v for k, v in options.items() if v is not None})
    if profile:
        payload["contextId"] = profile
    if session:
        payload["session"] = session
    return _run_bridge("douyin", payload, timeout_s=timeout_s)


def publish_kuaishou_video(
    *, video_file, title, description="", tags=None, thumbnail=None,
    session="sau-kuaishou", profile=None, timeout_s=900, **options,
) -> dict:
    payload = {
        "file": str(Path(video_file).expanduser().resolve()),
        "title": title,
        "desc": description,
        "tags": tags or [],
        "thumbnail": str(Path(thumbnail).expanduser().resolve()) if thumbnail else "",
    }
    payload.update({k: str(v.expanduser().resolve()) if isinstance(v, Path) else v for k, v in options.items() if v is not None})
    if profile:
        payload["contextId"] = profile
    if session:
        payload["session"] = session
    return _run_bridge("kuaishou", payload, timeout_s=timeout_s)


def publish_tencent_video(
    *, video_file, title, description="", tags=None, short_title=None,
    session="sau-tencent", profile=None, timeout_s=1200, **options,
) -> dict:
    payload = {
        "file": str(Path(video_file).expanduser().resolve()),
        "title": title,
        "shortTitle": short_title or title,
        "desc": description,
        "tags": tags or [],
    }
    payload.update({k: str(v.expanduser().resolve()) if isinstance(v, Path) else v for k, v in options.items() if v is not None})
    if profile:
        payload["contextId"] = profile
    if session:
        payload["session"] = session
    return _run_bridge("tencent", payload, timeout_s=timeout_s)


def publish_bilibili_video(
    *, video_file, title, description="", tags=None, thumbnail=None,
    session="sau-bilibili", profile=None, timeout_s=1200, **options,
) -> dict:
    payload = {
        "file": str(Path(video_file).expanduser().resolve()),
        "title": title,
        "desc": description,
        "tags": tags or [],
        "thumbnail": str(Path(thumbnail).expanduser().resolve()) if thumbnail else "",
    }
    payload.update({k: str(v.expanduser().resolve()) if isinstance(v, Path) else v for k, v in options.items() if v is not None})
    if profile:
        payload["contextId"] = profile
    if session:
        payload["session"] = session
    return _run_bridge("bilibili", payload, timeout_s=timeout_s)

def check_douyin_login(*, session="sau-douyin-check", profile=None, timeout_s=180) -> bool:
    """只读检查 opencli 侧抖音是否已登录。"""
    script = BRIDGE_DIR / "douyin_check.mjs"
    if not script.is_file():
        return False
    env = dict(os.environ)
    resolved = profile or OPENCLI_DEFAULT_PROFILE
    if resolved:
        env["SAU_OPENCLI_PROFILE"] = resolved
    else:
        env.pop("SAU_OPENCLI_PROFILE", None)
    env["SAU_OPENCLI_SESSION"] = session
    try:
        proc = subprocess.run(
            [find_node(), str(script)],
            capture_output=True, text=True, encoding="utf-8", errors="replace",
            timeout=timeout_s, cwd=str(BRIDGE_DIR), env=env,
        )
        result = _parse_result(proc.stdout or "")
        return bool(result.get("logged_in"))
    except Exception:
        return False


def check_platform_login(platform: str, *, profile=None, timeout_s=180) -> bool:
    """通过 opencli 只读检查指定平台是否已登录。"""
    script = BRIDGE_DIR / "check_bridge.mjs"
    if not script.is_file():
        return False
    env = dict(os.environ)
    env["SAU_PLATFORM"] = platform
    resolved = profile or OPENCLI_DEFAULT_PROFILE
    if resolved:
        env["SAU_OPENCLI_PROFILE"] = resolved
    else:
        env.pop("SAU_OPENCLI_PROFILE", None)
    env["SAU_OPENCLI_SESSION"] = f"sau-{platform}-check"
    try:
        proc = subprocess.run(
            [find_node(), str(script)],
            capture_output=True, text=True, encoding="utf-8", errors="replace",
            timeout=timeout_s, cwd=str(BRIDGE_DIR), env=env,
        )
        result = _parse_result(proc.stdout or "")
        return bool(result.get("logged_in"))
    except Exception:
        return False
