"""bilibili 的命令参数与执行逻辑。"""
from __future__ import annotations
from sau_commands.metadata import register_update_parser, run_update
import argparse
import sys
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from uploader.bilibili_uploader.runtime import run_biliup_command
from uploader.opencli_backend import (
    OpenCliError,
    check_platform_login,
    publish_bilibili_video,
)
from sau_commands.arguments import (
    add_ai_flag, ai_requested, bili_category_name,
    validate_copy,
    SCHEDULE_FORMAT,
    existing_file_path,
    has_interactive_terminal,
    parse_tags,
    resolve_account_file,
    schedule_value,
)


def register(platform_parsers):
    """声明本平台命令、参数及合法选项。"""
    schedule_help = SCHEDULE_FORMAT.replace("%", "%%")
    bilibili_parser = platform_parsers.add_parser("bilibili", help="Bilibili operations")
    bilibili_actions = bilibili_parser.add_subparsers(dest="action", required=True)
    register_update_parser(bilibili_actions)

    for action_name in ("login", "check"):
        action_parser = bilibili_actions.add_parser(action_name, help=f"Bilibili {action_name}")
        action_parser.add_argument("--account", required=True, help="Bilibili user-defined account_name")
        if action_name == "check":
            action_parser.add_argument("--backend", choices=("patchright","opencli"), default="opencli", help="检查后端")

    bilibili_upload_video_parser = bilibili_actions.add_parser("upload-video", help="Upload one video to Bilibili")
    bilibili_upload_video_parser.add_argument("--account", required=True, help="Bilibili user-defined account_name")
    bilibili_upload_video_parser.add_argument("--file", required=True, type=existing_file_path, help="Video file path")
    bilibili_upload_video_parser.add_argument("--title", required=True, help="Video title")
    bilibili_upload_video_parser.add_argument("--desc", required=True, help="Video description")
    category = bilibili_upload_video_parser.add_mutually_exclusive_group()
    category.add_argument("--category-name", type=bili_category_name, default=argparse.SUPPRESS,
                          help="B 站分区名称，按网页所选值核对")
    category.add_argument("--tid", type=int, help="兼容旧版分区号")
    bilibili_upload_video_parser.add_argument("--tags", default="", help="Comma-separated tags, such as tag1,tag2")
    bilibili_upload_video_parser.add_argument("--thumbnail", type=existing_file_path, help="4:3 横图，仅填表时可留空并在原页手选视频帧")
    bilibili_upload_video_parser.add_argument(
        "--creation-declaration", choices=(
            "含AI生成内容", "含虚构演绎内容", "内容含营销信息",
            "个人观点，仅供参考", "内容为转载", "内容无需标注",
        ), help="B站创作声明，按实际内容选择（OpenCLI）",
    )
    add_ai_flag(bilibili_upload_video_parser)
    bilibili_upload_video_parser.add_argument("--prepare-only", action="store_true", help="上传并核验封面和话题 不点击发布")
    bilibili_upload_video_parser.add_argument("--resume", action="store_true", help="复用本CLI会话现有编辑表单 不重新上传视频")
    bilibili_upload_video_parser.add_argument("--session", help="OpenCLI session name")
    bilibili_upload_video_parser.add_argument("--receipt", type=Path, help="Write verified fields and submission outcome to JSON")
    bilibili_upload_video_parser.add_argument("--backend", choices=("patchright","opencli"), default="opencli", help="发布后端：opencli 复用已登录 Chrome（默认）")
    bilibili_upload_video_parser.add_argument("--schedule", type=schedule_value, help=f"Schedule time in {schedule_help}")


@dataclass(slots=True)
class BilibiliVideoUploadRequest:
    account_name: str
    video_file: Path
    title: str
    description: str
    tid: int
    tags: list[str]
    publish_date: datetime | int
    thumbnail_file: Path | None = None


async def login_bilibili_account(account_name: str) -> dict:
    account_file = resolve_account_file("bilibili", account_name)
    if not has_interactive_terminal():
        return {
            "success": False,
            "message": (
                "Bilibili login requires a local interactive terminal. "
                f"Please run `sau bilibili login --account {account_name}` yourself in a local terminal. "
                "If the terminal QR code does not render completely, open `./qrcode.png` and scan that image."
            ),
            "account_file": str(account_file),
        }

    result = run_biliup_command(["-u", str(account_file), "login"], interactive=True)
    success = result.returncode == 0
    return {
        "success": success,
        "message": (result.stderr or result.stdout or "").strip() or "Bilibili login completed" if success else (result.stderr or result.stdout or "").strip() or "Bilibili login failed",
        "account_file": str(account_file),
    }


async def check_bilibili_account(account_name: str) -> bool:
    account_file = resolve_account_file("bilibili", account_name)
    if not account_file.exists():
        return False
    result = run_biliup_command(["-u", str(account_file), "renew"])
    return result.returncode == 0


async def upload_bilibili_video(request: BilibiliVideoUploadRequest) -> Path:
    account_file = resolve_account_file("bilibili", request.account_name)
    if not account_file.exists():
        raise RuntimeError(
            f"Bilibili account file is missing: {account_file}. Run `sau bilibili login --account {request.account_name}` first."
        )

    arguments = [
        "-u",
        str(account_file),
        "upload",
        str(request.video_file),
        "--title",
        request.title,
        "--desc",
        request.description,
        "--tid",
        str(request.tid),
    ]
    if request.tags:
        arguments.extend(["--tag", ",".join(request.tags)])
    if request.thumbnail_file:
        arguments.extend(["--cover", str(request.thumbnail_file)])
    if isinstance(request.publish_date, datetime):
        arguments.extend(["--dtime", str(int(request.publish_date.timestamp()))])

    result = run_biliup_command(arguments)
    if result.returncode != 0:
        raise RuntimeError((result.stderr or result.stdout or "").strip() or "Bilibili upload failed")
    return account_file


async def run(args):
    """执行本平台命令；发布结果由平台实现核验。"""
    if args.action == "update-video":
        return await run_update("bilibili", args)

    if args.action == "login":
        result = await login_bilibili_account(args.account)
        if not result["success"]:
            raise RuntimeError(result["message"])
        print(f"Bilibili login flow completed: {result['account_file']}")
        return 0

    if args.action == "check":
        if getattr(args, "backend", "opencli") == "opencli":
            is_valid = check_platform_login("bilibili")
        else:
            is_valid = await check_bilibili_account(args.account)
        print("valid" if is_valid else "invalid")
        return 0 if is_valid else 1

    if args.action == "upload-video":
        ai = ai_requested(args)
        args.title, _ = validate_copy(args.title, args.tags, description=args.desc, upload_platform="bilibili")
        if args.tid is not None and args.tid < 1:
            print("分区号必须为正整数，请改用 --category-name 指定分区名称", file=sys.stderr)
            return 2
        if args.tid is None and not getattr(args, "category_name", None) and not args.prepare_only:
            print("投稿前请指定 --category-name，或使用 --prepare-only 到原页选择分区", file=sys.stderr)
            return 2
        if getattr(args, "backend", "opencli") == "opencli":
            if not args.thumbnail and not args.prepare_only:
                print("请提供 4:3 横封面，或使用 --prepare-only 到原页选择横向视频帧", file=sys.stderr)
                return 2
            if args.schedule:
                print("opencli 后端暂不支持定时发布，请改用 --backend patchright", file=sys.stderr)
                return 2
            try:
                result = publish_bilibili_video(
                    video_file=args.file, title=args.title,
                    description=args.desc, tags=parse_tags(args.tags),
                    thumbnail=getattr(args, "thumbnail", None),
                    creationDeclaration="含AI生成内容" if ai else args.creation_declaration, tid=args.tid,
                    categoryName=getattr(args, "category_name", None),
                    aiGenerated=True if ai else None,
                    prepareOnly=args.prepare_only, resume=args.resume, receipt=args.receipt,
                    **({"session": args.session} if args.session else {}),
                )
            except OpenCliError as exc:
                print(f"Bilibili publish failed: {exc}", file=sys.stderr)
                return 1
            if result.get("prepared_only"):
                print("Prepared and verified only No publish click")
                print(result.get("fields"))
                return 0
            print(f"Bilibili video upload submitted: {args.file}")
            if result.get("bvid"):
                print(f"Bilibili bvid: {result['bvid']}")
                print(f"Bilibili video url: {result['url']}")
            elif result.get("warning"):
                print(f"Bilibili warning: {result['warning']}", file=sys.stderr)
            return 0

        if getattr(args, "category_name", None):
            print("--category-name 仅支持 OpenCLI，请保留原页面核对分区", file=sys.stderr)
            return 2
        if args.prepare_only or args.resume or args.creation_declaration:
            print("--prepare-only/--resume/--creation-declaration requires --backend opencli", file=sys.stderr)
            return 2
        request = BilibiliVideoUploadRequest(
            account_name=args.account,
            video_file=args.file,
            title=args.title,
            description=args.desc,
            tid=args.tid,
            tags=parse_tags(args.tags),
            publish_date=args.schedule or 0,
            thumbnail_file=args.thumbnail,
        )
        await upload_bilibili_video(request)
        print(f"Bilibili video upload submitted: {request.video_file}")
        return 0

    raise RuntimeError(f"Unsupported Bilibili action: {args.action}")
