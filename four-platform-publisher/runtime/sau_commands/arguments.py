"""CLI 共用的路径、标签和时间参数规则。"""
from __future__ import annotations
import argparse
import sys
import re
import unicodedata
from datetime import datetime
from pathlib import Path
from typing import Iterable
from conf import BASE_DIR

SCHEDULE_FORMAT = "%Y-%m-%d %H:%M"


def add_ai_flag(parser):
    # Suppression keeps old non-AI command fingerprints byte-for-byte intact.
    parser.add_argument("--ai-generated", action="store_true", default=argparse.SUPPRESS,
                        help="核验平台 AI 生成声明，未确认则保留原稿并停止")


def ai_requested(args):
    if not getattr(args, "ai_generated", False):
        return False
    if getattr(args, "backend", "opencli") != "opencli":
        raise ValueError("AI 声明仅支持 OpenCLI，已停止")
    if any(getattr(args, key, False) for key in ("require_original", "auto_original", "direct_if_offered")):
        raise ValueError("AI 生成作品不能同时启用视频号原创或跳过原创提示")
    if getattr(args, "creation_declaration", None) not in (None, "含AI生成内容"):
        raise ValueError("AI 生成作品的 B 站创作声明需选择「含AI生成内容」")
    if getattr(args, "declaration", None) not in (None, "内容由AI生成"):
        raise ValueError("AI 生成作品的抖音自主声明需选择「内容由AI生成」")
    return True


def has_interactive_terminal() -> bool:
    return sys.stdin.isatty() and sys.stdout.isatty()


def resolve_account_file(platform: str, account_name: str) -> Path:
    account_file = Path(BASE_DIR) / "cookies" / f"{platform}_{account_name}.json"
    account_file.parent.mkdir(exist_ok=True)
    return account_file


def parse_tags(raw_tags: str | None) -> list[str]:
    if not raw_tags:
        return []

    tags: list[str] = []
    for item in raw_tags.split(","):
        cleaned = item.strip().lstrip("#")
        if cleaned:
            tags.append(cleaned)
    return tags


# ---------------------------------------------------------------------------
# 桌面逐平台生成新稿。共用标题与已发作品编辑保留默认上限。
# ---------------------------------------------------------------------------
MAX_TITLE_CHARS = 15
DOUYIN_UPLOAD_TITLE_CHARS = 15
BILIBILI_UPLOAD_TITLE_CHARS = 15
MAX_TAGS = 5
BILIBILI_UPLOAD_TAGS = 5  # 当前工具对 B 站新稿的上限，不代表平台上限。


def bili_category_name(value: str) -> str:
    if (not isinstance(value, str) or not 1 <= len(value.strip()) <= 40
            or not any(c.isalpha() for c in value)
            or any(unicodedata.category(c) in {"Cc", "Cf", "Cs", "Zl", "Zp"} for c in value)):
        raise argparse.ArgumentTypeError("请填写 B 站页面显示的分区名称，如人工智能，不要填分区号")
    return value.strip()


def validate_copy(title: str | None, raw_tags: str | None,
                  allow_exit: bool = True, description: str | None = None,
                  *, upload_platform: str | None = None) -> tuple[str, str]:
    """校验并返回 (title, raw_tags)。违规时打印中文原因并退出。

    标题按字符数计（中文算 1 个字），超限直接拒绝。
    话题按逗号分隔后计数，四个平台最多 5 个。
    """
    if upload_platform == "bilibili" and re.search(
            r"[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069\ud800-\udfff]",
            title or ""):
        _fail("B站标题不可包含换行或控制字符", allow_exit)
    title = (title or "").strip()
    if not title or (upload_platform == "bilibili" and all(
            c.isspace() or unicodedata.category(c) == "Cf" for c in title)):
        _fail("标题不能为空", allow_exit)
    limit = {"douyin": DOUYIN_UPLOAD_TITLE_CHARS, "bilibili": BILIBILI_UPLOAD_TITLE_CHARS}.get(
        upload_platform, MAX_TITLE_CHARS)
    if len(title) > limit:
        _fail(
            f"标题 {len(title)} 字，超过本次发布规则上限 {limit} 字：\n"
            f"  「{title}」\n"
            f"请缩短后重试，例如去掉副标题或品牌后缀。",
            allow_exit,
        )

    if upload_platform != "bilibili" and any(not (c.isalnum() or c == " ") for c in title):
        _fail("标题只能包含文字 数字和空格 不能带标点 符号或感叹号", allow_exit)
    tags = parse_tags(raw_tags)
    if raw_tags and any(not t.strip().lstrip("#") for t in raw_tags.split(",")):
        _fail("话题不能为空", allow_exit)
    if len(set(tags)) != len(tags):
        _fail("话题不能重复", allow_exit)
    if any(not t.isalnum() for t in tags):
        _fail("话题只能包含文字和数字", allow_exit)
    inline_tags = re.findall(r"#([^\s#]+)", description or "")
    tag_limit = BILIBILI_UPLOAD_TAGS if upload_platform == "bilibili" else MAX_TAGS
    if len(tags) + len(inline_tags) > tag_limit:
        _fail(f"正文话题和 --tags 合计不能超过{tag_limit}个 请把话题统一放到 --tags", allow_exit)
    return title, raw_tags or ""


def _fail(message: str, allow_exit: bool) -> None:
    print(f"文案校验未通过：{message}", file=sys.stderr)
    if allow_exit:
        raise SystemExit(2)
    raise ValueError(message)


def parse_image_files(raw_files: Iterable[Path]) -> list[Path]:
    return [Path(file) for file in raw_files]


def parse_schedule(raw_schedule: str | None) -> datetime | int:
    if not raw_schedule:
        return 0
    return datetime.strptime(raw_schedule, SCHEDULE_FORMAT)


def existing_file_path(value: str) -> Path:
    path = Path(value)
    if not path.is_file():
        raise argparse.ArgumentTypeError(f"File not found: {value}")
    return path


def schedule_value(value: str):
    try:
        return parse_schedule(value)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(
            f"Invalid schedule '{value}'. Expected format: {SCHEDULE_FORMAT}"
        ) from exc


def add_runtime_flags(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--debug", action="store_true", help="Enable debug mode")
    headless_group = parser.add_mutually_exclusive_group()
    headless_group.add_argument("--headed", dest="headless", action="store_false", help="Run with browser UI")
    headless_group.add_argument("--headless", dest="headless", action="store_true", help="Run in headless mode")
    parser.set_defaults(headless=True)
