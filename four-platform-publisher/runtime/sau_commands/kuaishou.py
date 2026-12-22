"""kuaishou 的命令参数与执行逻辑。"""
from __future__ import annotations
import sys
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from uploader.ks_uploader.main import (
    KUAISHOU_PUBLISH_STRATEGY_IMMEDIATE,
    KUAISHOU_PUBLISH_STRATEGY_SCHEDULED,
    KSNote,
    KSVideo,
    cookie_auth as kuaishou_cookie_auth,
    ks_setup,
)
from uploader.opencli_backend import (
    OpenCliError,
    check_platform_login,
    publish_kuaishou_video,
)
from sau_commands.arguments import (
    add_ai_flag, ai_requested,
    validate_copy,
    SCHEDULE_FORMAT,
    add_runtime_flags,
    existing_file_path,
    parse_image_files,
    parse_tags,
    resolve_account_file,
    schedule_value,
)


def register(platform_parsers):
    """声明本平台命令、参数及合法选项。"""
    schedule_help = SCHEDULE_FORMAT.replace("%", "%%")
    kuaishou_parser = platform_parsers.add_parser("kuaishou", help="Kuaishou operations")
    kuaishou_actions = kuaishou_parser.add_subparsers(dest="action", required=True)

    for action_name in ("login", "check"):
        action_parser = kuaishou_actions.add_parser(action_name, help=f"Kuaishou {action_name}")
        action_parser.add_argument("--account", required=True, help="Kuaishou user-defined account_name")
        if action_name == "check":
            action_parser.add_argument("--backend", choices=("patchright","opencli"), default="opencli", help="检查后端")
        if action_name == "login":
            add_runtime_flags(action_parser)

    kuaishou_upload_video_parser = kuaishou_actions.add_parser("upload-video", help="Upload one video to Kuaishou")
    kuaishou_upload_video_parser.add_argument("--account", required=True, help="Kuaishou user-defined account_name")
    kuaishou_upload_video_parser.add_argument("--file", required=True, type=existing_file_path, help="Video file path")
    kuaishou_upload_video_parser.add_argument("--title", required=True, help="Video title")
    kuaishou_upload_video_parser.add_argument("--desc", default="", help="Optional video description")
    kuaishou_upload_video_parser.add_argument("--tags", default="", help="Comma-separated tags, such as tag1,tag2")
    kuaishou_upload_video_parser.add_argument("--schedule", type=schedule_value, help=f"Schedule time in {schedule_help}")
    kuaishou_upload_video_parser.add_argument("--thumbnail", type=existing_file_path, help="Optional thumbnail path")
    add_ai_flag(kuaishou_upload_video_parser)
    kuaishou_upload_video_parser.add_argument("--prepare-only", action="store_true", help="上传并核验封面和话题 不点击发布")
    kuaishou_upload_video_parser.add_argument("--resume", action="store_true", help="复用本CLI会话现有编辑表单 不重新上传视频")
    kuaishou_upload_video_parser.add_argument("--session", help="OpenCLI session name")
    kuaishou_upload_video_parser.add_argument("--receipt", type=Path, help="Write verified fields and submission outcome to JSON")
    kuaishou_upload_video_parser.add_argument("--collection", default=None, help="Optional collection name to add the work into (must already exist)")
    kuaishou_upload_video_parser.add_argument("--backend", choices=("patchright","opencli"), default="opencli", help="发布后端：opencli 复用已登录 Chrome（默认）")
    add_runtime_flags(kuaishou_upload_video_parser)

    kuaishou_upload_note_parser = kuaishou_actions.add_parser("upload-note", help="Upload one note to Kuaishou")
    kuaishou_upload_note_parser.add_argument("--account", required=True, help="Kuaishou user-defined account_name")
    kuaishou_upload_note_parser.add_argument("--images", required=True, nargs="+", type=existing_file_path, help="Image file paths")
    kuaishou_upload_note_parser.add_argument("--title", required=True, help="Note title")
    kuaishou_upload_note_parser.add_argument("--note", default="", help="Optional note content")
    kuaishou_upload_note_parser.add_argument("--tags", default="", help="Comma-separated tags, such as tag1,tag2")
    kuaishou_upload_note_parser.add_argument("--schedule", type=schedule_value, help=f"Schedule time in {schedule_help}")
    add_runtime_flags(kuaishou_upload_note_parser)


@dataclass(slots=True)
class KuaishouVideoUploadRequest:
    account_name: str
    video_file: Path
    title: str
    description: str
    tags: list[str]
    publish_date: datetime | int
    thumbnail_file: Path | None = None
    publish_strategy: str = KUAISHOU_PUBLISH_STRATEGY_IMMEDIATE
    debug: bool = True
    headless: bool = True
    collection_name: str | None = None


@dataclass(slots=True)
class KuaishouNoteUploadRequest:
    account_name: str
    image_files: list[Path]
    title: str
    note: str
    tags: list[str]
    publish_date: datetime | int
    publish_strategy: str = KUAISHOU_PUBLISH_STRATEGY_IMMEDIATE
    debug: bool = True
    headless: bool = True


async def login_kuaishou_account(account_name: str, headless: bool = True) -> dict:
    account_file = resolve_account_file("kuaishou", account_name)
    return await ks_setup(str(account_file), handle=True, return_detail=True, headless=headless)


async def check_kuaishou_account(account_name: str) -> bool:
    account_file = resolve_account_file("kuaishou", account_name)
    if not account_file.exists():
        return False
    return await kuaishou_cookie_auth(str(account_file))


async def upload_kuaishou_video(request: KuaishouVideoUploadRequest) -> Path:
    account_file = resolve_account_file("kuaishou", request.account_name)
    is_ready = await ks_setup(str(account_file), handle=False)
    if not is_ready:
        raise RuntimeError(
            f"Kuaishou cookie is missing or expired: {account_file}. Run `sau kuaishou login --account {request.account_name}` first."
        )

    app = KSVideo(
        title=request.title,
        file_path=str(request.video_file),
        desc=request.description,
        tags=request.tags,
        publish_date=request.publish_date,
        account_file=str(account_file),
        thumbnail_path=str(request.thumbnail_file) if request.thumbnail_file else None,
        publish_strategy=request.publish_strategy,
        debug=request.debug,
        headless=request.headless,
        collection_name=request.collection_name,
    )
    await app.main()
    return account_file


async def upload_kuaishou_note(request: KuaishouNoteUploadRequest) -> Path:
    account_file = resolve_account_file("kuaishou", request.account_name)
    is_ready = await ks_setup(str(account_file), handle=False)
    if not is_ready:
        raise RuntimeError(
            f"Kuaishou cookie is missing or expired: {account_file}. Run `sau kuaishou login --account {request.account_name}` first."
        )

    app = KSNote(
        image_paths=[str(path) for path in request.image_files],
        title=request.title,
        note=request.note,
        tags=request.tags,
        publish_date=request.publish_date,
        account_file=str(account_file),
        publish_strategy=request.publish_strategy,
        debug=request.debug,
        headless=request.headless,
    )
    await app.main()
    return account_file


async def run(args):
    """执行本平台命令；发布结果由平台实现核验。"""
    if args.action == "login":
        result = await login_kuaishou_account(args.account, headless=args.headless)
        if not result["success"]:
            raise RuntimeError(result["message"])
        print(f"Kuaishou login flow completed: {result['account_file']}")
        return 0

    if args.action == "check":
        if getattr(args, "backend", "opencli") == "opencli":
            is_valid = check_platform_login("kuaishou")
        else:
            is_valid = await check_kuaishou_account(args.account)
        print("valid" if is_valid else "invalid")
        return 0 if is_valid else 1

    publish_strategy = KUAISHOU_PUBLISH_STRATEGY_SCHEDULED if args.schedule else KUAISHOU_PUBLISH_STRATEGY_IMMEDIATE

    if args.action == "upload-video":
        ai = ai_requested(args)
        # 四平台文案硬性限制（标题≤15字、话题≤5个），不通过直接退出，避免平台侧静默失败
        validate_copy(args.title, args.tags, description=args.desc)
        if getattr(args, "backend", "opencli") == "opencli":
            if args.schedule:
                print("opencli 后端暂不支持定时发布，请改用 --backend patchright", file=sys.stderr)
                return 2
            try:
                result = publish_kuaishou_video(
                    video_file=args.file, title=args.title,
                    description=args.desc, tags=parse_tags(args.tags), thumbnail=args.thumbnail,
                    aiGenerated=True if ai else None,
                    prepareOnly=args.prepare_only, resume=args.resume, receipt=args.receipt,
                    **({"session": args.session} if args.session else {}),
                )
            except OpenCliError as exc:
                print(f"Kuaishou publish failed: {exc}", file=sys.stderr)
                return 1
            if result.get("prepared_only"):
                print("Prepared and verified only No publish click")
                print(result.get("fields"))
                return 0
            print(f"Kuaishou video upload submitted: {args.file}")
            if result.get("work_id"):
                print(f"Kuaishou work_id: {result['work_id']}")
                print(f"Kuaishou video url: {result['url']}")
            elif result.get("warning"):
                print(f"Kuaishou warning: {result['warning']}", file=sys.stderr)
            return 0

        if args.prepare_only or args.resume:
            print("--prepare-only/--resume requires --backend opencli", file=sys.stderr)
            return 2
        request = KuaishouVideoUploadRequest(
            account_name=args.account,
            video_file=args.file,
            title=args.title,
            description=args.desc,
            tags=parse_tags(args.tags),
            publish_date=args.schedule or 0,
            thumbnail_file=args.thumbnail,
            publish_strategy=publish_strategy,
            debug=args.debug,
            headless=args.headless,
            collection_name=args.collection,
        )
        await upload_kuaishou_video(request)
        print(f"Kuaishou video upload submitted: {request.video_file}")
        return 0

    if args.action == "upload-note":
        request = KuaishouNoteUploadRequest(
            account_name=args.account,
            image_files=parse_image_files(args.images),
            title=args.title,
            note=args.note,
            tags=parse_tags(args.tags),
            publish_date=args.schedule or 0,
            publish_strategy=publish_strategy,
            debug=args.debug,
            headless=args.headless,
        )
        await upload_kuaishou_note(request)
        print(f"Kuaishou note upload submitted: {len(request.image_files)} images")
        return 0

    raise RuntimeError(f"Unsupported Kuaishou action: {args.action}")
