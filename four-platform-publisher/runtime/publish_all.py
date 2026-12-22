"""One local job per original video. No browser or account probes during planning."""
from __future__ import annotations

import argparse
import asyncio
from contextlib import contextmanager
from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import signal
import stat
import subprocess
import sys
import tempfile
import time
import uuid

from sau_commands.arguments import add_ai_flag, ai_requested, bili_category_name, parse_tags, validate_copy
from uploader.opencli_backend import (RECEIPT_PLATFORMS, bili_form_issue, definitely_unsubmitted, staged_receipt,
                                      verified_ai_label, verified_original, verified_preparation, verified_submission)

ROOT = Path.home() / ".local/share/social-publish/jobs"
CHANNELS = ("douyin", "kuaishou", "tencent", "bilibili")
NAMES = dict(zip(CHANNELS, ("抖音", "快手", "视频号", "B站")))
IDS = dict(zip(CHANNELS, ("aweme_id", "work_id", "object_id", "bvid")))
LABELS = {"clicked": "已点击发布，未查询结果", "received": "已受理", "not_submitted": "未提交", "prepared": "仅填表",
          "confirmation_required": "待本人确认，未提交", "access_blocked": "访问受限，已停止",
          "uncertain": "待核实，禁止重投", "candidate": "疑似已有作品", "in_progress": "执行中或中断",
          "conflict": "同一原片已有不同参数的任务，需核实", "pending": "待执行"}


def digest(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def local_file(value):
    p = Path(value).expanduser().resolve()
    if not p.is_file() or not p.stat().st_size:
        raise argparse.ArgumentTypeError(f"文件不存在或为空 {p}")
    return p


def options(argv, *, from_desktop=False):
    parser = argparse.ArgumentParser(prog="publish.sh all", allow_abbrev=False,
                                     description="串行发布同一作品。重复调用只续办明确未提交的平台。")
    parser.add_argument("--only", choices=CHANNELS, help="仅运行指定平台，共用原片回执")
    parser.add_argument("video", type=local_file)
    parser.add_argument("title", nargs="?")
    parser.add_argument("desc", nargs="?")
    parser.add_argument("tags", nargs="?", default="")
    portrait = parser.add_mutually_exclusive_group()
    portrait.add_argument("--thumbnail", dest="portrait", type=local_file)
    portrait.add_argument("--thumbnail-portrait", dest="portrait", type=local_file)
    parser.add_argument("--thumbnail-landscape", dest="landscape", type=local_file,
                        help="共享4:3封面，默认仅抖音和B站使用。视频号默认只接收3:4竖图")
    parser.add_argument("--require-tencent-landscape", action="store_true",
                        help="视频号必须设置4:3，缺少该入口时停止该平台")
    parser.add_argument("--tencent-account", help="核实目标视频号昵称，识别失败时停止该平台")
    parser.add_argument("--require-original", "--declare-original", action="store_true",
                        help="仅视频号核验已勾选原创，不自动勾选或同意协议")
    parser.add_argument("--auto-original", action="store_true", help="视频号正式发布时勾选原创协议并声明原创")
    parser.add_argument("--direct-if-offered",action="store_true",help="仅在可选原创分成弹窗选择直接发表")
    parser.add_argument("--short-title", help="仅视频号使用的短标题")
    parser.add_argument("--bilibili-video", type=local_file, help="另备的B站原片")
    parser.add_argument("--bilibili-thumbnail", type=local_file)
    category = parser.add_mutually_exclusive_group()
    category.add_argument("--category-name", type=bili_category_name, help="B 站分区名称，按网页所选值核对")
    category.add_argument("--tid", type=int, help="兼容旧版 B 站分区号")
    parser.add_argument("--creation-declaration", help="B站实际创作声明")
    add_ai_flag(parser)
    parser.add_argument("--receipt", type=Path, help="导出四平台汇总 JSON，分平台原回执另存")
    parser.add_argument("--session", default="sau", help="OpenCLI 会话名前缀")
    parser.add_argument("--location", type=str.strip, help="抖音位置名称，如「合肥滨湖银泰」")
    # 接收旧选项以兼容已有命令。调度时只传位置名称。
    parser.add_argument("--location-address", help=argparse.SUPPRESS)
    parser.add_argument("--location-first-result", action="store_true", help=argparse.SUPPRESS)
    for flag in ("product-id", "product-search",
                 "product-price", "product-stores", "promotion-title"):
        parser.add_argument("--" + flag)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="仅本地检查并列出分发参数，无浏览器操作")
    mode.add_argument("--prepare-only", action="store_true", help="在线上传并填写四个表单，不点发布")
    mode.add_argument("--status", action="store_true", help="仅查看这条原片的本地回执")
    args = parser.parse_args(argv)
    try:
        if ai_requested(args) and args.only in (None, "bilibili"):
            args.creation_declaration = "含AI生成内容"
    except ValueError as exc:
        parser.error(str(exc))
    if args.auto_original:
        if args.prepare_only or args.only not in (None, "tencent"):
            parser.error("自动原创仅限视频号正式发布或离线检查")
        args.require_original = True
    if args.direct_if_offered and args.require_original:
        parser.error("直接发表与要求原创不可同时指定")
    if args.status:
        return args
    if args.title is None or args.desc is None:
        parser.error("请传入视频、标题和正文")
    args.title, _ = validate_copy(args.title, args.tags, description=args.desc, upload_platform=args.only)
    if args.only in (None, "tencent"):
        short = (args.short_title if args.short_title is not None else args.title).strip()
        validate_copy(short, args.tags, description=args.desc)
        if len(short) < 6:
            parser.error("视频号短标题需6至15字，可单独传 --short-title")
        args.short_title = short
    if re.search(r"#[^\s#]+", args.desc):
        parser.error("请将正文中的话题统一放入逗号分隔的话题参数")
    args.tags = ",".join(parse_tags(args.tags))
    if args.require_tencent_landscape and not args.landscape:
        parser.error("指定视频号横封面时请提供 --thumbnail-landscape")
    # The desktop selection is authoritative. An empty slot requests manual
    # completion, never a thumbnail from an unrelated CLI environment.
    if (not from_desktop and args.only in (None, "bilibili") and not args.bilibili_thumbnail
            and not args.landscape and os.getenv("BILIBILI_THUMBNAIL")):
        try:
            args.bilibili_thumbnail = local_file(os.environ["BILIBILI_THUMBNAIL"])
        except argparse.ArgumentTypeError as exc:
            parser.error(str(exc))
    if (not from_desktop and args.only in (None, "bilibili") and args.tid is None
            and not args.category_name and os.getenv("BILIBILI_TID")):
        try:
            args.tid = int(os.environ["BILIBILI_TID"])
        except ValueError:
            parser.error("B 站分区号无效，请使用 --category-name")
    if args.tid is not None and args.tid < 1:
        parser.error("B站分区号必须为正整数")
    if not args.location and (args.location is not None or args.location_address is not None
                              or args.location_first_result):
        parser.error("挂位置请用 --location 提供非空位置名称")
    if args.location and args.only not in (None, "douyin"):
        parser.error("--location 仅适用于抖音")
    product = [args.product_id, args.product_search, args.product_price, args.product_stores, args.promotion_title]
    if any(x is not None for x in product):
        if args.location or not all(x and x.strip() for x in product):
            parser.error("团购需要五个完整参数，且与位置互斥")
        if (not re.fullmatch(r"[0-9]{10,24}", args.product_id)
                or not re.search(r"[一-鿿]", args.product_search)
                or not re.fullmatch(r"(?:0|[1-9][0-9]*)(?:\.[0-9]{1,2})?", args.product_price)
                or not re.fullmatch(r"[1-9][0-9]*", args.product_stores) or len(args.promotion_title) > 10):
            parser.error("请核对商品编号、中文搜索词、价格、门店数和至多10字的推广标题")
    return args


def check_images(a):
    # Reuse the Tencent decoder and ratio rules. These imports do not load OpenCLI.
    covers = [{"thumbnailPortrait": str(a.portrait or ""), "thumbnailLandscape": str(a.landscape or "")}]
    if a.bilibili_thumbnail:
        covers.append({"thumbnailLandscape": str(a.bilibili_thumbnail)})
    if any(any(c.values()) for c in covers):
        script = """import {coverPlan} from './tencent_covers.mjs';
        try { for (const spec of JSON.parse(process.argv[1])) coverPlan(spec); }
        catch(e) { console.error(e.message); process.exitCode=2; }"""
        result = subprocess.run(["node", "--input-type=module", "-e", script, json.dumps(covers)],
                                cwd=Path(__file__).resolve().parent / "uploader/opencli_backend",
                                capture_output=True, text=True, timeout=20)
        if result.returncode:
            raise ValueError(result.stderr.strip()[:300])


def plan(a):
    from sau_cli import build_parser
    if a.only in (None, "bilibili") and not a.dry_run and not a.prepare_only:
        if not a.bilibili_thumbnail and not a.landscape:
            raise ValueError("B 站投稿需要 4:3 横封面，也可先仅填表，再到原页选横向视频帧")
        if not a.category_name and a.tid is None:
            raise ValueError("请填写 B 站分区名称，也可先仅填表，再到原页核对分区")
    check_images(a)
    parser = build_parser()
    account = os.environ.get("SAU_ACCOUNT") or os.environ.get("USER") or os.environ.get("USERNAME") or "default"
    commands = {}
    for p in ([a.only] if a.only else CHANNELS):
        video = (a.bilibili_video or a.video) if p == "bilibili" else a.video
        flags = {"file": video, "account": account, "backend": "opencli", "title": a.title,
                 "desc": a.desc, "tags": a.tags, "session": f"{a.session}-{p}", "prepare-only": a.prepare_only}
        if ai_requested(a):
            flags["ai-generated"] = True
        if p == "douyin":
            flags.update({"thumbnail-portrait": a.portrait, "thumbnail-landscape": a.landscape})
            for key in ("location", "product_id",
                        "product_search", "product_price", "product_stores", "promotion_title"):
                flags[key.replace("_", "-")] = getattr(a, key)
        elif p == "kuaishou":
            flags["thumbnail"] = a.portrait
        elif p == "tencent":
            flags["short-title"] = a.short_title
            flags["tencent-account"] = a.tencent_account
            flags["require-original"] = a.require_original
            flags["auto-original"] = a.auto_original
            flags["direct-if-offered"] = a.direct_if_offered
            flags["thumbnail-portrait"] = a.portrait
            if a.require_tencent_landscape:
                flags["thumbnail-landscape"] = a.landscape
        else:
            flags.update({"tid": a.tid, "category-name": a.category_name, "creation-declaration": a.creation_declaration,
                          "thumbnail": a.bilibili_thumbnail or a.landscape})
        argv = [p, "upload-video"]
        for key, value in flags.items():
            if value is True:
                argv.append("--" + key)
            elif value is not None and value is not False:
                argv.append(f"--{key}={value}")
        # Use each actual platform parser before any dispatch so a bad fourth
        # command cannot be discovered only after three live submissions.
        commands[p] = parser.parse_args(argv)
    return commands


def fingerprint(cmd, files):
    args = vars(cmd).copy()
    if args.get("platform") == "douyin":
        args.pop("location_address", None)
        args.pop("location_first_result", None)
        if args.get("location"):
            args["location"] = args["location"].strip()
    return _command_hash(args, files)


def _command_hash(args, files):
    # Moving the files, renaming a session or changing the report location
    # does not authorize a new post.
    payload = {}
    for k, v in args.items():
        if k in ("session", "receipt", "prepare_only"):
            continue
        if isinstance(v, Path):
            if v not in files:
                files[v] = digest(v)
            v = files[v]
        payload[k] = v
    return hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()


def classify(p, receipt, prepare, require_original=False, auto_original=False, ai_required=False):
    if not isinstance(receipt, dict):
        return "uncertain"
    err = receipt.get("err")
    if err in ("submission_uncertain", "publish_not_confirmed", "submit_not_confirmed"):
        return "uncertain"
    if err in ("duplicate_candidate", "existing_work_requires_review", "existing_submission_requires_review"):
        return "candidate"
    unsubmitted = definitely_unsubmitted(receipt)
    if ai_required or receipt.get("ai_required") is True or err == "ai_declaration_unverified":
        if (err == "ai_declaration_unverified" or receipt.get("stage") == "ai_declaration"
                or ((receipt.get("ok") is True or receipt.get("prepared_only"))
                    and not verified_ai_label(p, receipt))):
            return "confirmation_required" if unsubmitted else "uncertain"
    if receipt.get("ok") is False and not unsubmitted:
        return "uncertain"
    if p == "douyin" and err == "cover_unverified":
        if (receipt.get("ok") is False and receipt.get("submitted") is False
                and receipt.get("confirmation_required") is True and receipt.get("stage") == "cover"
                and not any(receipt.get(k) for k in ("clicked", "published", "aweme_id", "prepared_only"))):
            return "confirmation_required"
        return "uncertain"
    if p == "tencent":
        if receipt.get("access_blocked") or err == "site_access_denied":
            return "access_blocked" if unsubmitted and receipt.get("ok") is False else "uncertain"
        if receipt.get("confirmation_required") or err == "original_unconfirmed":
            return "confirmation_required" if unsubmitted and receipt.get("ok") is False else "uncertain"
        if (receipt.get("ok") is True or receipt.get("prepared_only")) and not verified_original(
                receipt, require_original, auto_original):
            return "uncertain"
        if (err == "form_only" and not staged_receipt(receipt) and receipt.get("prepared_only") is True and
                receipt.get("stage") == "ready" and receipt.get("submitted") is False):
            return "prepared"
    if receipt.get("ok") is False:
        # A failed declaration or post-upload edit already occupies an editor.
        # Only pre-upload failures may release the local duplicate guard.
        if (receipt.get("fields") is not None or receipt.get("uploaded") or receipt.get("prepared_only")
                or receipt.get("confirmation_required") or receipt.get("identity_required")):
            return "confirmation_required"
        if p in RECEIPT_PLATFORMS and staged_receipt(receipt):
            # The bridge sets upload_attempted before the first event that
            # might reach the site. Unknown or lost acknowledgements stay locked.
            if (receipt.get("receipt_version", 2) != 2 or receipt.get("upload_attempted") is not False
                    or receipt.get("ai_attempted", False) is not False or receipt.get("access_blocked")
                    or receipt.get("candidate_work_ids") or receipt.get("candidate_bvid")
                    or not isinstance(err, str) or not err or err in ("site_access_denied", "original_unconfirmed")):
                return "confirmation_required"
            if p == "tencent":
                if receipt.get("stage") in ("connect", "editor", "upload") and err == "not_submitted":
                    return "not_submitted"
                return "confirmation_required"
            if receipt.get("stage") not in ("connect", "open", "file_control", "file_transfer", "file_verify", "dedup"):
                return "confirmation_required"
        if (receipt.get("stage") in ("upload", "fields", "processing", "cover", "verify",
                                     "original", "ready", "verify_fields", "dedup_before_submit",
                                     "original_verify", "submit", "ai_declaration")
                or err in ("composer_timeout", "upload_timeout", "upload_failed", "publish_failed",
                           "publish_click_failed", "publish_button_unavailable", "exception", "not_submitted")):
            return "confirmation_required"
        return "not_submitted"
    if receipt.get("ok") is not True or err:
        return "uncertain"
    if p == "bilibili" and bili_form_issue(receipt):
        return "confirmation_required" if unsubmitted else "uncertain"
    if p in RECEIPT_PLATFORMS:
        if prepare:
            return "prepared" if verified_preparation(receipt) else "uncertain"
        return "received" if verified_submission(p, receipt) else "uncertain"
    if prepare:
        if receipt.get("prepared_only") is True and unsubmitted and receipt.get("fields"):
            return "prepared"
        return "uncertain"
    if (p == "douyin" and receipt.get("stage") == "clicked" and receipt.get("clicked") is True
            and receipt.get("submitted") is None and not receipt.get("prepared_only")
            and not receipt.get("identity_required") and not receipt.get("published")):
        return "clicked"
    if receipt.get("prepared_only") or receipt.get("submitted") is not True:
        return "uncertain"
    work = receipt.get(IDS[p])
    has_id = isinstance(work, str) and bool(work.strip())
    good = receipt.get("published") is True and receipt.get("verified_in_list") is True and has_id
    return "received" if good else "uncertain"


def write_json(path, data):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", dir=path.parent, delete=False, encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=2)
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(fh.name, path)


@contextmanager
def exclusive(root):
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (root / ".chrome.lock").open("a+b") as lock:
        try:
            if os.name == "nt":
                import msvcrt
                lock.seek(0)
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as e:
            raise RuntimeError("另一个四平台任务正在使用 Chrome，本次未启动") from e
        yield


def _reset_entry(path, *, directory=False):
    """Allow missing paths, never follow links or handle special files."""
    try:
        meta = path.lstat()
    except FileNotFoundError:
        return False
    valid = stat.S_ISDIR(meta.st_mode) if directory else stat.S_ISREG(meta.st_mode) and meta.st_nlink == 1
    if not valid or getattr(meta, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        raise RuntimeError("任务路径异常，未清空")
    return True


MANUAL_SCHEMA = "social-publish/manual-1"
MANUAL_STATUSES = {"listed": "已提交并列出，审核未知", "reviewing": "审核中", "accepted": "已受理", "published": "已发布"}
MANUAL_ELIGIBLE = ("prepared", "confirmation_required", "clicked", "uncertain", "access_blocked")


def _valid_observation(status, reported):
    """Optional publication metadata transcribed from the user's platform view."""
    if status != "published" or not isinstance(reported, dict) or set(reported) != {"published_at", "duration_seconds"}:
        return False
    at, duration = reported["published_at"], reported["duration_seconds"]
    if not isinstance(at, str) or type(duration) is not int or not 0 < duration <= 9007199254740991:
        return False
    try:
        stamp = datetime.fromisoformat(at)
        return stamp.tzinfo is not None and stamp.isoformat(timespec="minutes") == at
    except ValueError:
        return False


NATIVE_STATUSES = MANUAL_STATUSES


def _native_evidence(folder, p):
    """Read a pre-upload interruption or a clean absence of automation evidence."""
    path = folder / "summary.json"
    summary = path.read_bytes() if _reset_entry(path) else b""
    version = hashlib.sha256(summary).hexdigest()
    item = None
    if summary:
        info = json.loads(summary)
        if info["schema"] != "social-publish/1" or info["video_sha256"] != folder.name:
            raise ValueError("原片任务不匹配")
        item = info["channels"].get(p)
    if item is None:
        if any(folder.glob(p+"-*.json")):
            raise ValueError("发现孤立回执，请核对原稿")
        return version, {}
    file = Path(item["receipt"])
    if (file.parent != folder or not file.match(p+"-*.json") or not _reset_entry(file)
            or item["state"] not in ("not_submitted", "confirmation_required", "access_blocked")
            or item.get("upload_attempted") is not False):
        raise ValueError("有原稿记录，请从原回执登记")
    data = file.read_bytes()
    raw = json.loads(data)
    sha = hashlib.sha256(data).hexdigest()
    if (raw.get("upload_attempted") is not False or raw.get("submitted") is not False or
            raw.get("ok") is not False or raw.get("accepted") or raw.get("clicked") or
            sha != item.get("receipt_sha256") or not item.get("fingerprint")):
        raise ValueError("原回执无法证明工具未尝试上传")
    return version, dict(receipt=file.name, receipt_sha256=sha, prior_state=item["state"],
                         fingerprint=item["fingerprint"])


def confirm_native(key, p, status, *, title, expected_summary, expected_receipt, root=ROOT):
    """User checked a separate native submission, possibly with no automatic attempt."""
    if (not isinstance(key, str) or not re.fullmatch(r"[0-9a-f]{64}", key) or p not in CHANNELS
            or not isinstance(status, str) or status not in NATIVE_STATUSES or not isinstance(title, str)
            or not 1 <= len(title.strip()) <= 200 or not title.isprintable()):
        raise ValueError("请核对平台、作品名称和投稿状态")
    root = Path(root).absolute()
    folder = root / key
    dest = folder / ("confirmed-" + p)
    for d in [root.parent, root, folder]:
        _reset_entry(d, directory=True)
    _reset_entry(root / ".chrome.lock")
    with exclusive(root):
        folder.mkdir(mode=0o700, exist_ok=True)
        if _reset_entry(dest):
            raise RuntimeError("已经登记，禁止重复确认")
        version, evidence = _native_evidence(folder, p)
        if version != expected_summary or evidence.get("receipt_sha256", "") != expected_receipt:
            raise RuntimeError("原记录已变化，未登记")
        record = dict(schema=MANUAL_SCHEMA, state="manual", kind="native", source="user", video_sha256=key,
                      title=title.strip(), platform=p, status=status, recorded_at=int(time.time()),
                      summary_sha256=version, **evidence)
        with tempfile.NamedTemporaryFile("w", dir=folder, encoding="utf-8") as tmp:
            json.dump(record, tmp, ensure_ascii=False, indent=2)
            tmp.flush()
            os.fsync(tmp.fileno())
            if _native_evidence(folder, p) != (version, evidence):
                raise RuntimeError("原记录已变化，未登记")
            os.link(tmp.name, dest)
        return record


def _manual_marker(folder, p):
    """An unreadable marker still locks the job. Never infer acceptance from invalid JSON."""
    path = folder / ("confirmed-" + p)
    if not _reset_entry(path):
        return None
    legacy = {"state": "manual", "source": "user"}
    invalid = {"state": "uncertain", "source": "user", "protected": True,
               "detail": "人工确认记录与任务不一致，请核对原稿，禁止重新上传。"}
    raw = path.read_bytes().strip()
    if not raw.startswith(b"{") and MANUAL_SCHEMA.encode() not in raw:
        return legacy
    try:
        data = json.loads(raw)
    except ValueError:
        return invalid
    if not isinstance(data, dict) or data.get("schema") != MANUAL_SCHEMA:
        return legacy if MANUAL_SCHEMA.encode() not in raw else invalid
    status = data.get("status")
    receipt = data.get("receipt")
    if data.get("kind") == "native":
        try:
            _, evidence = _native_evidence(folder, p)
            if (data.get("platform") != p or data.get("video_sha256") != folder.name
                    or data.get("state") != "manual" or data.get("source") not in ("user","operator")
                    or not isinstance(status, str) or status not in NATIVE_STATUSES
                    or type(data.get("recorded_at")) is not int or not isinstance(data.get("title"), str)
                    or not data["title"].strip() or not re.fullmatch("[0-9a-f]{64}", data["summary_sha256"])
                    or (data["source"] == "operator" and data.get("verified_by") != "Computer Use")
                    or any(data.get(k) != evidence.get(k) for k in
                           ("receipt", "receipt_sha256", "prior_state", "fingerprint"))):
                return invalid
        except (RuntimeError, KeyError, AttributeError, TypeError, ValueError, OSError):
            return invalid
        return dict(data, protected=True, detail="人工核实（代用户操作）" if data["source"]=="operator" else "本人登记平台结果")
    if (data.get("platform") != p or data.get("video_sha256") != folder.name
            or data.get("source") != "user" or data.get("state") != "manual"
            or not isinstance(status, str) or status not in MANUAL_STATUSES
            or type(data.get("recorded_at")) is not int or not isinstance(receipt, str)
            or not re.fullmatch(p + r"-[^/\\]+[.]json", receipt)):
        return invalid
    if not _reset_entry(folder / receipt) or digest(folder / receipt) != data.get("receipt_sha256"):
        return invalid
    # Other platforms can append to this video after confirmation. Compare only
    # the confirmed row and receipt; the complete summary hash will have changed.
    path = folder / "summary.json"
    if not _reset_entry(path):
        return invalid
    try:
        info = json.loads(path.read_bytes())
        item = info["channels"][p]
        if (info.get("video_sha256") != folder.name or info.get("schema") != "social-publish/1"
                or item["receipt"] != str(folder / receipt) or item["fingerprint"] != data.get("fingerprint")
                or item.get("receipt_sha256", data["receipt_sha256"]) != data["receipt_sha256"]
                or item.get("state") != data.get("prior_state")):
            return invalid
    except (ValueError, TypeError, KeyError):
        return invalid
    if "reported" in data and not _valid_observation(status, data["reported"]):
        return invalid
    return dict(legacy, **({"reported": data["reported"]} if "reported" in data else {}),
                protected=True, status=status, recorded_at=data["recorded_at"],
                detail=f"本人确认{MANUAL_STATUSES[status]}，已锁定防重。原自动化回执保留，未重新查询平台。")


def confirm_manual(key, platform, status, *, expected_summary, root=ROOT, expected_receipt=None, reported=None):
    """Record a user assertion beside the original evidence without touching it or the browser."""
    if not isinstance(key, str) or not re.fullmatch(r"[0-9a-f]{64}", key):
        raise ValueError("原片编号无效")
    if platform not in CHANNELS or not isinstance(status, str) or status not in MANUAL_STATUSES:
        raise ValueError("请选择平台和已人工确认的投稿状态")
    if reported is not None and not _valid_observation(status, reported):
        raise ValueError("本人核对的发布时间或时长无效")
    for checksum in [expected_summary] + ([expected_receipt] if expected_receipt is not None else []):
        if not isinstance(checksum, str) or not re.fullmatch(r"[0-9a-fA-F]{64}", checksum):
            raise ValueError("人工确认校验值无效")
    root = Path(root).absolute()
    folder = root / key
    summary = folder / "summary.json"
    marker = folder / ("confirmed-" + platform)
    for directory in (root.parent, root, folder):
        if not _reset_entry(directory, directory=True):
            raise RuntimeError("未找到该原片的本地任务")
    _reset_entry(root / ".chrome.lock")
    with exclusive(root):
        if _reset_entry(marker):
            raise RuntimeError("已有人工确认记录，禁止重复确认或重投")
        if not _reset_entry(summary) or digest(summary) != expected_summary.lower():
            raise RuntimeError("任务记录已变化，请重新核对")
        info = json.loads(summary.read_bytes())
        if (not isinstance(info, dict) or info.get("schema") != "social-publish/1"
                or info.get("video_sha256") != key or not isinstance(info.get("channels"), dict)):
            raise RuntimeError("任务摘要与原片不一致")
        item = info["channels"].get(platform)
        if (not isinstance(item, dict) or item.get("state") not in MANUAL_ELIGIBLE
                or not isinstance(item.get("fingerprint"), str) or not item["fingerprint"]
                or not isinstance(item.get("receipt"), str)):
            raise RuntimeError("当前平台没有可人工确认的原回执")
        receipt = Path(item["receipt"])
        if (receipt.parent != folder or not receipt.match(f"{platform}-*.json")
                or not _reset_entry(receipt)):
            raise RuntimeError("原回执路径异常或文件缺失")
        data, checksum = read_receipt(platform, item)
        if (not data or not checksum or type(data.get("ok")) is not bool
                or ("receipt_sha256" in item and checksum != item["receipt_sha256"])
                or (expected_receipt is not None and checksum != expected_receipt.lower())
                or item.get("upload_attempted") is False or data.get("upload_attempted") is False
                or item["state"] == "access_blocked" and data.get("upload_attempted") is not True
                or classify(platform, data, item.get("prepare"), item.get("original_required") is True,
                            item.get("auto_original") is True, item.get("ai_required") is True) != item["state"]):
            raise RuntimeError("原回执已变化或没有对应的稿件，请核对")
        record = dict(schema=MANUAL_SCHEMA, state="manual", source="user", video_sha256=key,
                      platform=platform, status=status, recorded_at=int(time.time()),
                      receipt=receipt.name, receipt_sha256=checksum, summary_sha256=expected_summary.lower(),
                      fingerprint=item["fingerprint"], prior_state=item["state"])
        if reported is not None:
            record["reported"] = dict(reported)
        # fsync first, then create the final name atomically and exclusively.
        # A crash cannot expose a half-written or empty legacy marker.
        with tempfile.NamedTemporaryFile("w", dir=folder, encoding="utf-8") as tmp:
            json.dump(record, tmp, ensure_ascii=False, indent=2)
            tmp.flush()
            os.fsync(tmp.fileno())
            if digest(summary) != expected_summary.lower() or digest(receipt) != checksum:
                raise RuntimeError("任务或回执已变化，请重新核对")
            os.link(tmp.name, marker)
        return record


def reset_job(key, platforms, *, root=ROOT, expected_summary=None):
    """Archive selected local records under the same lock as publish and review."""
    if not isinstance(key, str) or not re.fullmatch(r"[a-f0-9]{64}", key):
        raise ValueError("原片编号无效")
    if (not isinstance(platforms, list) or not platforms or any(p not in CHANNELS for p in platforms)
            or len(set(platforms)) != len(platforms)):
        raise ValueError("请指定有效且不重复的平台")
    if expected_summary is not None and (not isinstance(expected_summary, str)
                                         or not re.fullmatch(r"[a-fA-F0-9]{64}", expected_summary)):
        raise ValueError("任务摘要校验值无效")

    root = Path(root).absolute()
    folder = root / key
    path = folder / "summary.json"
    _reset_entry(root.parent, directory=True)
    _reset_entry(root, directory=True)
    _reset_entry(root / ".chrome.lock")
    with exclusive(root):
        exists = _reset_entry(folder, directory=True)
        has_summary = _reset_entry(path)
        raw = path.read_bytes() if has_summary else b""
        if expected_summary is not None and hashlib.sha256(raw).hexdigest() != expected_summary.lower():
            raise RuntimeError("任务记录已变化，请刷新后重新确认清空")

        for p in platforms:
            if exists and (_manual_marker(folder, p) or {}).get("protected"):
                raise RuntimeError(f"{NAMES[p]}已有人工确认记录，已保护整次操作。请单独清空其他平台。")

        # Do not call inspect_job here. It recovers in-progress records for
        # other platforms and rejects orphaned files left by interrupted jobs.
        info = json.loads(raw) if has_summary else {}
        if has_summary and (not isinstance(info, dict) or info.get("schema") != "social-publish/1"
                            or info.get("video_sha256") != key or not isinstance(info.get("channels"), dict)):
            raise RuntimeError("任务摘要与原片不一致，未清空")
        items = info.get("channels", {})
        for p, item in items.items():
            if p not in CHANNELS or not isinstance(item, dict):
                raise RuntimeError("任务平台异常，未清空")
            for field in ("receipt", "previous_receipt", "last_failed_receipt"):
                if field in item:
                    receipt = Path(item[field])
                    if receipt.parent != folder or not receipt.match(f"{p}-*.json"):
                        raise RuntimeError("分平台回执路径异常，未清空")

        # Only use local directory entries. Include old attempts and editor notes.
        markers = {"tencent-review": "tencent", "douyin-editor-repair": "douyin",
                   **{"confirmed-" + p: p for p in CHANNELS}}
        files = {}
        for entry in folder.iterdir() if exists else ():
            owner = markers.get(entry.name)
            if entry.suffix == ".json":
                owner = entry.name.partition("-")[0]
            if owner in platforms:
                _reset_entry(entry)
                files[entry] = owner
        cleared = [p for p in platforms if p in items or p in files.values()]
        if not cleared:
            return {"cleared": [], "archive": None}
        for p in cleared:
            items.pop(p, None)
        for label in ("received", "clicked", "prepared"):
            info[label] = sum(x.get("state") == label for x in items.values())

        base = root.parent / "reset-archive"
        _reset_entry(base, directory=True)
        base.mkdir(mode=0o700, exist_ok=True)
        archive = Path(tempfile.mkdtemp(prefix=key + "-", dir=base))
        if has_summary:
            with (archive / path.name).open("xb") as backup:
                backup.write(raw)
                backup.flush()
                os.fsync(backup.fileno())
        moved = []
        try:
            for entry in files:
                os.replace(entry, archive / entry.name)
                moved.append(entry)
            if has_summary:
                write_json(path, info)  # commit last, after all records are safe
        except BaseException:
            for entry in reversed(moved):
                os.replace(archive / entry.name, entry)
            raise
        return {"cleared": cleared, "archive": str(archive)}


def read_receipt(p, item):
    try:
        receipt = Path(item["receipt"])
        if not receipt.name.startswith(p + "-") or receipt.is_symlink() or not receipt.is_file():
            raise ValueError("unexpected receipt path")
        raw = receipt.read_bytes()
        data = json.loads(raw.decode("utf-8"))
        if not isinstance(data, dict):
            raise ValueError("malformed receipt")
        return data, hashlib.sha256(raw).hexdigest()
    except (OSError, ValueError):
        return {}, None


def recover(p, item):
    data, checksum = read_receipt(p, item)
    ai_required = (item.get("ai_required") is True or data.get("ai_required") is True
                   or data.get("err") == "ai_declaration_unverified")
    item["state"] = classify(p, data, item.get("prepare"), item.get("original_required") is True,
                             item.get("auto_original") is True, ai_required)
    if p == "douyin" and data.get("confirmation_required") is True:
        for field in ("upload_attempted", "ai_attempted"):
            if type(data.get(field)) is bool:
                item[field] = data[field]
    if p in RECEIPT_PLATFORMS and staged_receipt(data):
        item.update(receipt_version=2, receipt_sha256=checksum)
        # A site can return a new ID while omitting its review status. Keep
        # explicit null distinct from a key lost in the local summary.
        for field in ("platform_status", IDS[p]):
            if field in data:
                item[field] = data[field]
        for field in ("upload_attempted", "ai_attempted", "accepted"):
            if type(data.get(field)) is bool:
                item[field] = data[field]
    for k in ("url", IDS[p], "err", "stage", "warning", "platform_status", "candidate_work_ids",
              "candidate_bvid", "run_log", "identity_required", "confirmation_required", "confirmation_kind", "access_blocked"):
        if data.get(k) is not None:
            item[k] = data[k]
    # Persist only bounded diagnostic strings. The stage stays ai_declaration.
    for name, limit in (("ai_step", 48), ("ai_reason", 180)):
        if isinstance(data.get(name), str) and data[name]:
            item[name] = data[name][:limit]
    if isinstance(data.get("ai_trace"), list):
        item["ai_trace"] = [step[:64] for step in data["ai_trace"][:24] if isinstance(step, str)]
    if isinstance(data.get("detail"), str):
        item["detail"] = data["detail"][:220]
    if ai_required:
        label = verified_ai_label(p, data)
        item.update(ai_required=True, ai_declared=bool(label), ai_label=label)
        if not label and (data.get("ok") is True or data.get("prepared_only")
                          or data.get("err") == "ai_declaration_unverified"):
            if item["state"] == "confirmation_required":
                item.update(confirmation_required=True, err="ai_declaration_unverified")
                item.setdefault("detail", "AI 生成声明未核实，尚未提交。请在原页面检查，勿重复上传。")
            elif item["state"] == "uncertain":
                item["detail"] = "AI 生成声明和提交结果待核实，勿重复投稿。"
        elif label and item["state"] in ("prepared", "clicked", "received"):
            item.setdefault("detail", "AI 生成声明已核对 · " + label)
    fields = data.get("fields")
    if p == "bilibili" and isinstance(fields, dict):
        for key in ("category_verified", "tid_verified", "cover_pending"):
            if type(fields.get(key)) is bool:
                item[key] = fields[key]
        for key in ("requested_category", "actual_category"):
            if isinstance(fields.get(key), str):
                item[key] = fields[key][:80]
    if isinstance(fields, dict) and fields.get("cover_mode"):
        item["cover_mode"] = fields["cover_mode"]
    if p == "douyin" and item.get("location_required"):
        # 已经上传的作品保留原页。位置失败只允许人工核对，不解锁重传。
        location = data.get("location")
        if (isinstance(location, dict) and location.get("verified") is True
                and location.get("ok") is not False and isinstance(location.get("name"), str)
                and location["name"].strip() and location.get("match") in ("exact", "first_result")):
            item["location"] = location
            if item["state"] in ("prepared", "clicked", "received"):
                rule = "名称完全匹配" if location["match"] == "exact" else "已选首条结果"
                item["detail"] = ("位置已核对 · " + rule + " · " + location["name"].strip()
                                  + (" · " + str(location["address"]) if location.get("address") else ""))[:220]
        elif item["state"] == "prepared":
            item.update(state="confirmation_required", err="location_unverified",
                        detail="回执缺少已选门店，请在原抖音页核对位置，勿重复上传。")
        elif item["state"] == "confirmation_required" and data.get("err") == "location_tag_failed":
            item.setdefault("detail", "位置未确认，请在原抖音页核对，勿重复上传。")
    if item["state"] == "confirmation_required":
        item["confirmation_required"] = True
        item.setdefault("detail", "请核对原页面，勿重复上传。")
    if p == "tencent":
        for source in (data, fields):
            if not isinstance(source, dict):
                continue
            if isinstance(source.get("original_required"), bool):
                item["original_required"] = item.get("original_required") is True or source["original_required"]
            if source.get("original_source") in ("preselected", "dialog"):
                item["original_source"] = source["original_source"]
            if source.get("original_entry") == "absent":
                item["original_entry"] = "absent"
            for key in ("original_terms_checked", "original_confirmed"):
                if isinstance(source.get(key), bool):
                    item[key] = source[key]
            if isinstance(source.get("original_checked"), bool):
                item["original_checked"] = source["original_checked"]


def inspect_job(path, key):
    if not path.exists():
        if path.parent.exists() and any(path.parent.glob("*.json")):
            raise RuntimeError("存在孤立回执，未重建任务，请先核对")
        return {"schema": "social-publish/1", "video_sha256": key, "summary": str(path), "channels": {}}
    info = json.loads(path.read_text(encoding="utf-8"))
    if (info.get("schema") != "social-publish/1" or info.get("video_sha256") != key or
            not isinstance(info.get("channels"), dict)):
        raise RuntimeError("任务摘要与原片不一致，已停止")
    for f in path.parent.glob("*.json"):
        if f != path and f.name.split("-")[0] not in info["channels"]:
            raise RuntimeError("存在未登记的分平台回执，需核对原任务")
    for p, item in info["channels"].items():
        if p not in CHANNELS or item.get("state") not in {"in_progress","received","clicked","prepared","candidate","uncertain","not_submitted","confirmation_required","access_blocked"} or not item.get("fingerprint"):
            raise RuntimeError("任务状态不完整，已停止")
        if not item.get("receipt") or Path(item["receipt"]).parent != path.parent:
            raise RuntimeError("分平台回执路径异常，需核对原任务")
        prior_failure = item["state"] == "not_submitted" and classify(
            p, {"ok": False, "submitted": False, **item}, item.get("prepare")) != "not_submitted"
        # A summary is a cache. Never report receipt-backed success or
        # release the guard if the underlying stage-aware evidence changed.
        if (p in RECEIPT_PLATFORMS and staged_receipt(item)
                and item["state"] in ("not_submitted", "received", "prepared")):
            raw, checksum = read_receipt(p, item)
            evidence = classify(p, raw, item.get("prepare"), item.get("original_required") is True,
                                item.get("auto_original") is True, item.get("ai_required") is True)
            if (prior_failure or not checksum or checksum != item.get("receipt_sha256") or item.get("receipt_version") != 2
                    or evidence != item["state"] or not staged_receipt(raw)
                    or (raw.get("ai_required") is True and item.get("ai_required") is not True)
                    or any(item.get(k) != raw.get(k) for k in (
                        "err", "stage", "accepted", "upload_attempted", "ai_attempted", IDS[p], "platform_status", "url"))
                    or (p == "bilibili" and isinstance(raw.get("fields"), dict)
                        and "cover_pending" in raw["fields"] and any(item.get(k) != raw["fields"].get(k)
                            for k in ("cover_pending", "requested_category", "actual_category", "category_verified", "tid_verified")))
                    or (item.get("ai_required") and item.get("ai_label") != verified_ai_label(p, raw))):
                item.update(state="uncertain", detail="本地摘要与原回执不一致，请核对原稿，勿重复投稿。")
        # Old clients treated some failed edits as safe to upload again.
        elif item["state"] in ("in_progress", "not_submitted"):
            recover(p, item)
            if prior_failure and item["state"] == "not_submitted":
                item.update(state="uncertain", detail="本地摘要与回执不一致，请先核对原稿，勿重复投稿。")
        if item.get("ai_required") and item["state"] in ("received", "clicked", "prepared"):
            if not verified_ai_label(p, {"fields": item}):
                item.update(state="uncertain", detail="AI 生成声明回执不完整，请核对原稿，勿重投。")
    for label in ("received","clicked","prepared"):
        info[label] = sum(x["state"] == label for x in info["channels"].values())
    return info


def manual_posts(folder):
    # Imported history is kept separate from platform receipts and cannot imply a verified ID.
    return {p: record for p in CHANNELS if (record := _manual_marker(folder, p)) is not None}


def paused_original(item):
    if not item or item.get("ai_required") or item.get("prepare") is not False or item.get("original_confirmed"):
        raise ValueError("没有待恢复的原创任务")
    receipt = Path(item["receipt"])
    if not re.fullmatch(r"tencent-[0-9a-f]{32}\.json", receipt.name) or receipt.is_symlink():
        raise ValueError("回执路径有误")
    raw = json.loads(receipt.read_text(encoding="utf-8"))
    fields = raw.get("fields") or {}
    kind = item.get("confirmation_kind")
    phase = (item["state"], item.get("stage"), item.get("err"))
    expected = {("uncertain", "confirmation_required", "submission_uncertain"): None,
                ("confirmation_required", "original", "original_unconfirmed"): False}
    if (phase not in expected or kind not in ("original_choice", "original_terms")
            or raw.get("ok") is not False or raw.get("submitted", True) is not expected[phase]
            or not item.get("title") or fields.get("title") != item["title"]
            or fields.get("fields_verified") is not True or fields.get("original_confirmed")
            or any(x.get("confirmation_required") is not True or x.get("confirmation_kind") != kind
                   or x.get("stage") != phase[1] or x.get("err") != phase[2]
                   or any(x.get(k) for k in ("object_id", "url", "submitted", "verified_in_list", "published",
                                            "candidate_work_ids", "access_blocked", "identity_required"))
                   for x in (item, raw))):
        raise ValueError("原稿状态不满足恢复条件，保留原回执")
    return fields


def review_tencent(payload, root=ROOT):
    video = local_file(payload["video"])
    key = digest(video)
    if key != payload["sha256"]:
        raise ValueError("原片已改变，请重新识别")
    folder = root / key
    with exclusive(root):
        info = inspect_job(folder / "summary.json", key)
        if "tencent" in manual_posts(folder):
            raise ValueError("该视频号作品已有人工确认记录，不再重新上传")
        item = info["channels"].get("tencent")
        fields = paused_original(item)
        path = folder / "tencent-review"
        path.unlink(missing_ok=True)
        checksum = digest(Path(item["receipt"]))
        script = Path(__file__).parent / "uploader/opencli_backend/tencent_review.mjs"
        run = subprocess.run(["node", str(script)], input=json.dumps({"file": str(video), "fields": fields}),
                             capture_output=True, text=True, timeout=180)
        if run.returncode:
            raise ValueError(run.stderr.strip()[-300:] or "作品核对失败，保留原回执")
        result = json.loads(run.stdout)
        if (result.get("clear") is not True or not result.get("account") or
                type(result.get("total")) is not int or result["total"] < 0):
            raise ValueError("未完整核实账号和作品，保留原回执")
        write_json(path, dict(result, sha256=key, receipt=item["receipt"], checksum=checksum,
                              token=uuid.uuid4().hex, reviewed=int(time.time())))
        return {"mode": "review", "total": result["total"]}


def validate_retry(folder, item, token, cmd):
    if ai_requested(cmd):
        raise ValueError("AI 作品不能使用原创任务的重试回执")
    fields = paused_original(item)
    path = folder / "tencent-review"
    if not path.is_file():
        raise ValueError("请先核对视频号作品")
    proof = json.loads(path.read_text(encoding="utf-8"))
    if (not token or proof.get("token") != token or proof.get("sha256") != folder.name
            or proof.get("receipt") != item["receipt"] or proof.get("clear") is not True
            or proof.get("checksum") != digest(Path(item["receipt"])) or not proof.get("account")
            or not 0 <= time.time() - proof.get("reviewed", 0) < 86400
            or fields.get("verified_account", proof["account"]) != proof["account"]):
        raise ValueError("查重结果已失效，请重新核对视频号作品")
    if (getattr(cmd, "short_title", None) or cmd.title) != item["title"]:
        raise ValueError("恢复原稿时请保留原标题")
    cmd.tencent_account = proof["account"]
    cmd.reviewed_retry = True
    return proof


def recheck_candidate(item):
    if not item or item.get("state") != "candidate" or not isinstance(item.get("receipt"), str):
        return False
    file = Path(item["receipt"])
    if file.is_symlink() or not re.fullmatch(r"tencent-[0-9a-f]{32}\.json", file.name):
        return False
    data, checksum = read_receipt("tencent", item)
    return (bool(checksum) and checksum == item.get("receipt_sha256") and data.get("ok") is False
            and data.get("submitted") is False and data.get("title") == item.get("title")
            and all(v.get("receipt_version") == 2 and v.get("stage") == "dedup"
                    and v.get("err") == "duplicate_candidate" and v.get("upload_attempted") is False
                    and v.get("ai_attempted") is False and not any(v.get(k) for k in (
                        "accepted", "clicked", "submitted", "published", "object_id", "fields", "uploaded",
                        "url", "submission_response", "verified_in_list", "prepared_only", "previous_receipt"))
                    for v in (data, item)))


def execute(a, commands, dispatch, root=ROOT):
    key = digest(a.video)
    if key != getattr(a, "expected_hash", key):
        raise ValueError("原片已改变，请重新识别")
    path = root / key / "summary.json"
    files = {a.video: key}
    fingerprints = {p: fingerprint(cmd, files) for p, cmd in commands.items()}
    with exclusive(root):
        info = inspect_job(path, key)
        items = info["channels"]
        external = manual_posts(path.parent)
        selected = {p: cmd for p,cmd in commands.items() if p not in external}
        if not selected and not getattr(a, "retry_token", None):
            return dict(info, manual=external, conflicts=[], complete=False,
                        detail="所选平台已有人工确认记录，未执行上传或投稿。")
        if "tencent" in selected and recheck_candidate(items.get("tencent")):
            items["tencent"] = dict(items["tencent"], state="not_submitted")
        accepted = {p: [value] for p, value in fingerprints.items()}
        # Old Douyin fingerprints included even the unused address and first-result
        # defaults. Compare only, never rewrite those receipts or repeat a post.
        prior_douyin = items.get("douyin")
        if ("douyin" in selected and prior_douyin
                and prior_douyin["fingerprint"] not in accepted["douyin"]):
            legacy = vars(commands["douyin"]).copy()
            legacy["location"] = legacy.get("location") or ""
            previous = prior_douyin.get("location")
            addresses = [""]
            if isinstance(previous, dict) and previous.get("address"):
                addresses.append(previous["address"])
            for address in addresses:
                for first in (False, True):
                    legacy.update(location_address=address, location_first_result=first)
                    accepted["douyin"].append(_command_hash(legacy, files))
        # Older jobs forwarded a shared horizontal image to Tencent, using
        # auto_cover only with a pair. Recognize that exact old command for
        # comparison only. Never dispatch it or rewrite an existing fingerprint.
        prior_tencent = items.get("tencent")
        retry = getattr(a, "retry_token", None)
        if retry:
            if set(commands) != {"tencent"} or "tencent" not in selected:
                raise ValueError("恢复仅适用于单个未完成的视频号任务")
            proof = validate_retry(path.parent, prior_tencent, retry, commands["tencent"])
            fingerprints["tencent"] = fingerprint(commands["tencent"], files)

        if ("tencent" in selected and prior_tencent and "cover_policy" not in prior_tencent and a.landscape
                and not a.require_tencent_landscape):
            legacy = argparse.Namespace(**vars(commands["tencent"]))
            legacy.thumbnail_landscape = a.landscape
            legacy.auto_cover = bool(a.portrait)
            accepted["tencent"].append(fingerprint(legacy, files))
        # Check every protected platform before the first write. Never mix a
        # changed caption with an already submitted version of the same video.
        conflicts = [p for p, old in items.items() if p in selected and not (p == "tencent" and retry)
                     if (old["state"] != "not_submitted" and old["fingerprint"] not in accepted[p])
                     or (old.get("ai_required") and not ai_requested(commands[p]))
                     or (old.get("original_required") and not getattr(commands[p], "require_original", False))]
        if conflicts:
            return dict(info, complete=False, conflicts=conflicts, detail=LABELS["conflict"])
        report = a.receipt.expanduser().resolve() if a.receipt else None
        if report and report != path:
            if report.is_relative_to(root):
                raise ValueError("请将汇总回执导出到任务库以外的路径")
            if report.exists():
                prior = json.loads(report.read_text(encoding="utf-8"))
                if (not isinstance(prior, dict) or prior.get("schema") != info["schema"] or
                        prior.get("summary") != str(path) or prior.get("video_sha256") != key):
                    raise ValueError("指定的汇总回执已存在且不属于本任务，未覆盖")
                if (not isinstance(prior.get("channels"), dict) or not path.exists()
                        or not set(prior["channels"]).issubset(items)):
                    raise ValueError("外部回执有记录但本地账本缺失，未启动")
                for p, old in prior["channels"].items():
                    if old.get("state") in ("received", "clicked", "prepared", "uncertain", "candidate",
                                             "confirmation_required", "access_blocked") and (
                        old.get("receipt") != items[p]["receipt"] or old.get("state") != items[p]["state"]):
                        raise ValueError("汇总回执与本地账本不一致，未启动")
            else:
                report.parent.mkdir(parents=True, exist_ok=True)
                with report.open("x", encoding="utf-8") as fh:
                    json.dump(info, fh, ensure_ascii=False)
        def save():
            info["clicked"] = sum(x["state"] == "clicked" for x in items.values())
            info["received"] = sum(x["state"] == "received" for x in items.values())
            info["prepared"] = sum(x["state"] == "prepared" for x in items.values())
            write_json(path, info)
            if report and report != path:
                write_json(report, info)
        print(f"本地任务 {path}", file=sys.stderr, flush=True)
        for p, cmd in selected.items():
            old = items.get(p)
            if old and old["state"] != "not_submitted" and not (p == "tencent" and retry):
                print(f"{NAMES[p]} · 保留原回执 · {LABELS[old['state']]}", file=sys.stderr, flush=True)
                continue
            for field, v in vars(cmd).items():
                if field != "receipt" and isinstance(v, Path) and digest(v) != files[v]:
                    raise RuntimeError(f"{NAMES[p]} 的素材发生变化，已停止")
            cmd.receipt = path.parent / f"{p}-{uuid.uuid4().hex}.json"
            item = items[p] = {"state": "in_progress", "fingerprint": fingerprints[p],
                               "title": getattr(cmd, "short_title", None) or cmd.title,
                               "prepare": getattr(cmd, "prepare_only", a.prepare_only), "receipt": str(cmd.receipt)}
            if ai_requested(cmd):
                item["ai_required"] = True
            if p == "douyin" and getattr(cmd, "location", None):
                item["location_required"] = True
            if p == "tencent":
                item["cover_policy"] = "explicit-landscape" if a.require_tencent_landscape else "portrait-default"
                if getattr(cmd, "auto_original", False):
                    item["auto_original"] = True
                if getattr(cmd, "require_original", False):
                    item["original_required"] = True
            if retry:
                item["previous_receipt"] = old["receipt"]
                item["reviewed_at"] = proof["reviewed"]
                item["reviewed_account"] = proof["account"]
                (path.parent / "tencent-review").unlink()
            save()  # durable before any browser write
            print(f"{NAMES[p]} · 开始", file=sys.stderr, flush=True)
            try:
                dispatch(cmd)
            except (Exception, SystemExit) as e:
                item["detail"] = str(e)[:220]
            recover(p, item)
            if retry and item["state"] == "not_submitted":
                old["last_failed_receipt"] = item["receipt"]
                old["detail"] = item.get("detail") or item.get("err") or "未提交，请重新核对"
                item = items[p] = old
            save()
            if (p in RECEIPT_PLATFORMS and item.get("stage")
                    and item["state"] not in ("prepared", "received")):
                print(f"{NAMES[p]} · 停在 {item['stage']} · {item.get('err') or LABELS[item['state']]}",
                      file=sys.stderr, flush=True)
            if item.get("ai_required"):
                if item.get("ai_declared"):
                    print(f"{NAMES[p]} · AI 声明已核对 · {item['ai_label']}", file=sys.stderr, flush=True)
                elif item.get("ai_attempted") is False:
                    print(f"{NAMES[p]} · 尚未执行 AI 声明", file=sys.stderr, flush=True)
                else:
                    detail = " · ".join(item[n] for n in ("ai_step", "ai_reason") if item.get(n))
                    print(f"{NAMES[p]} · AI 声明未核实" + (" · " + detail if detail else ""),
                          file=sys.stderr, flush=True)
            if p == "douyin" and (item.get("location_required") or item.get("err") == "cover_unverified") and item.get("detail"):
                print(f"抖音 · {item['detail']}", file=sys.stderr, flush=True)
            if p == "tencent" and item.get("original_entry") == "absent" and item["state"] == "confirmation_required":
                print("视频号 · 编辑页没有原创入口，已在发表前停止，勿重复上传", file=sys.stderr, flush=True)
            print(f"{NAMES[p]} · {LABELS[item['state']]}", file=sys.stderr, flush=True)
        save()
        # The desktop batch can have a different action for every target.
        return dict(info, manual=external, conflicts=[], complete=all(
            items[p]["state"] in ({"prepared"} if getattr(cmd, "prepare_only", a.prepare_only)
                                  else {"received", "clicked"} if p == "douyin" else {"received"})
            for p, cmd in selected.items()))


def desktop(payload):
    # Only allow structured fields. User copy must never be parsed as CLI options.
    targets = payload["targets"]
    if not targets or set(targets) - set(CHANNELS) or payload["mode"] not in ("dry","prepare","publish","mixed"):
        raise ValueError("平台或模式不正确")
    declarations = [t.get("aiGenerated", False) for t in targets.values()]
    if any(type(value) is not bool for value in declarations) or len(set(declarations)) != 1:
        raise ValueError("同一原片各平台的 AI 声明必须一致且为布尔值")
    ai = declarations[0]
    if ai and payload.get("retryToken"):
        raise ValueError("AI 作品不能使用原创任务的重试回执")
    commands = {}
    for p in CHANNELS:
        if p not in targets:
            continue
        item = targets[p]
        action = item.get("action") if payload["mode"] == "mixed" else payload["mode"]
        if ((payload["mode"] == "mixed" and action not in ("prepare", "publish"))
                or item.get("action", action) != action):
            raise ValueError("平台操作缺失或冲突，请重新选择")
        flags = ["--only",p]
        if ai:
            if any(item.get(k) for k in ("autoOriginal", "requireOriginal", "directIfOffered")):
                raise ValueError("AI 生成作品不能启用原创声明或跳过原创提示")
            flags.append("--ai-generated")
        flags += {"dry":["--dry-run"],"prepare":["--prepare-only"],"publish":[]}[action]
        keys = {"portrait":"thumbnail-portrait","landscape":"thumbnail-landscape",
                "tid":"tid","declaration":"creation-declaration",
                "productId":"product-id","productSearch":"product-search",
                "productPrice":"product-price","productStores":"product-stores","promotionTitle":"promotion-title"}
        if p == "bilibili":
            if "categoryName" in item and not isinstance(item["categoryName"], str):
                raise ValueError("请按 B 站页面填写分区名称")
            keys["categoryName"] = "category-name"
        for field, flag in keys.items():
            if item.get(field):
                flags.append(f"--{flag}={item[field]}")
        if p == "douyin" and ("location" in item or "locationAddress" in item or item.get("firstResult")):
            if not isinstance(item.get("location"), str) or not item["location"].strip():
                raise ValueError("请填写抖音位置名称")
            flags.append("--location=" + item["location"].strip())
        if p=="tencent" and item.get("autoOriginal") is True and action != "prepare":
            flags.append("--auto-original")
        if p=="tencent" and item.get("directIfOffered") is True and action != "prepare":
            flags.append("--direct-if-offered")
        flags.extend(["--",payload["video"],item["title"],item["desc"],",".join(item["tags"])])
        a = options(flags, from_desktop=True)
        commands.update(plan(a))
    if digest(a.video) != payload["sha256"]:
        raise ValueError("原片已改变，请重新识别")
    a.expected_hash = payload["sha256"]
    a.retry_token = payload.get("retryToken")
    if a.retry_token and (a.dry_run or set(commands) != {"tencent"}):
        raise ValueError("请单独恢复视频号任务")
    return a, commands


def main(argv):
    if argv == ["--desktop-review"]:
        print(json.dumps(review_tencent(json.load(sys.stdin))))
        return 0
    if argv == ["--desktop-json"]:
        a, commands = desktop(json.load(sys.stdin))
    else:
        a = options(argv)
        commands = None
    if a.status:
        key = digest(a.video)
        result = inspect_job(ROOT / key / "summary.json", key)
        result["manual"] = manual_posts(ROOT / key)
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0
    if commands is None:
        commands = plan(a)
    if a.dry_run:
        warnings = []
        if "bilibili" in commands:
            command = commands["bilibili"]
            if not command.thumbnail:
                warnings.append("B 站缺少 4:3 横封面，可仅填表后在原页选择横向视频帧")
            if not getattr(command, "category_name", None) and not command.tid:
                warnings.append("B 站缺少分区名称，可仅填表后在原页核对分区")
        print(json.dumps({"mode": "offline", "submitted": False, "warnings": warnings, "channels":
                          {p: {k:v for k,v in vars(c).items() if v is not None and v != "" and v is not False}
                           for p,c in commands.items()}}, ensure_ascii=False, indent=2, default=str))
        return 0
    from sau_cli import dispatch
    from contextlib import redirect_stdout
    with redirect_stdout(sys.stderr):
        result = execute(a, commands, lambda cmd: asyncio.run(dispatch(cmd)))
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result["complete"] else 1


class StopDesktopTask(BaseException):
    """Escape the per-platform exception handler and unwind the bridge cleanup."""


def stop_desktop_task(signum, frame):
    raise StopDesktopTask()


if __name__ == "__main__":
    if sys.argv[1:2] == ["--desktop-json"]:
        signal.signal(signal.SIGTERM, stop_desktop_task)
    try:
        raise SystemExit(main(sys.argv[1:]))
    except StopDesktopTask:
        raise SystemExit(143)
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as e:
        print(f"四平台任务已停止 · {e}", file=sys.stderr)
        raise SystemExit(2)
