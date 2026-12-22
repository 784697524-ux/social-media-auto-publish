"""douyin 的命令参数与执行逻辑。"""
from __future__ import annotations
import argparse
from sau_commands.metadata import register_update_parser, run_update
import sys
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from uploader.douyin_uploader.main import (
    DOUYIN_PUBLISH_STRATEGY_IMMEDIATE,
    DOUYIN_PUBLISH_STRATEGY_SCHEDULED,
    DouYinNote,
    DouYinVideo,
    cookie_auth as douyin_cookie_auth,
    douyin_setup,
)
from uploader.opencli_backend import (
    OpenCliError,
    check_douyin_login,
    publish_douyin_video,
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
    douyin_parser = platform_parsers.add_parser("douyin", help="Douyin operations")
    douyin_actions = douyin_parser.add_subparsers(dest="action", required=True)
    register_update_parser(douyin_actions)

    for action_name in ("login", "check"):
        action_parser = douyin_actions.add_parser(action_name, help=f"Douyin {action_name}")
        action_parser.add_argument("--account", required=True, help="Douyin user-defined account_name")
        if action_name == "login":
            add_runtime_flags(action_parser)

    upload_video_parser = douyin_actions.add_parser("upload-video", help="Upload one video to Douyin")
    upload_video_parser.add_argument("--account", required=True, help="Douyin user-defined account_name")
    upload_video_parser.add_argument("--file", required=True, type=existing_file_path, help="Video file path")
    upload_video_parser.add_argument("--title", required=True, help="Video title")
    upload_video_parser.add_argument("--desc", default="", help="Optional video description")
    upload_video_parser.add_argument("--tags", default="", help="Comma-separated tags, such as tag1,tag2")
    upload_video_parser.add_argument("--schedule", type=schedule_value, help=f"Schedule time in {schedule_help}")
    upload_video_parser.add_argument("--thumbnail", type=existing_file_path, help="Optional 3:4 portrait thumbnail path")
    add_ai_flag(upload_video_parser)
    upload_video_parser.add_argument("--prepare-only", action="store_true", help="上传并核验封面和话题 不点击发布")
    upload_video_parser.add_argument("--resume", action="store_true", help="复用本CLI会话现有编辑表单 不重新上传视频")
    upload_video_parser.add_argument("--session", help="OpenCLI session name")
    upload_video_parser.add_argument("--receipt", type=Path, help="Write verified fields and submission outcome to JSON")
    upload_video_parser.add_argument("--thumbnail-landscape", type=existing_file_path, help="Optional 4:3 landscape thumbnail path")
    upload_video_parser.add_argument("--thumbnail-portrait", type=existing_file_path, help="Optional 3:4 portrait thumbnail path")
    upload_video_parser.add_argument("--product-link", default="", help="Optional product link")
    upload_video_parser.add_argument("--product-id", default="", help="团购商品ID（10-24位数字）")
    upload_video_parser.add_argument("--product-search", default="", help="团购搜索关键词")
    upload_video_parser.add_argument("--product-price", default="", help="团购价格，如 99 或 99.9")
    upload_video_parser.add_argument("--product-stores", type=int, default=0, help="团购适用门店数")
    upload_video_parser.add_argument("--promotion-title", default="", help="团购推广标题（≤10字）")
    upload_video_parser.add_argument("--location", type=str.strip, help="位置名称，如「合肥滨湖银泰」")
    # 仅兼容旧命令。位置只由名称决定，旧选项不传给浏览器。
    upload_video_parser.add_argument("--location-address", default=argparse.SUPPRESS, help=argparse.SUPPRESS)
    upload_video_parser.add_argument("--location-first-result", action="store_true",
                                     default=argparse.SUPPRESS, help=argparse.SUPPRESS)
    upload_video_parser.add_argument("--product-title", default="", help="Optional product title")
    upload_video_parser.add_argument(
        "--declaration",
        help="Exact Douyin self-declaration option text; omitted means do not set one",
    )
    upload_video_parser.add_argument("--collection", default=None, help="Optional collection name to add the work into (must already exist)")
    upload_video_parser.add_argument(
        "--backend",
        choices=("patchright", "opencli"),
        default="opencli",
        help="发布后端：opencli 复用已登录 Chrome（默认）；patchright 启动独立浏览器",
    )
    add_runtime_flags(upload_video_parser)

    upload_note_parser = douyin_actions.add_parser("upload-note", help="Upload one note to Douyin")
    upload_note_parser.add_argument("--account", required=True, help="Douyin user-defined account_name")
    upload_note_parser.add_argument("--images", required=True, nargs="+", type=existing_file_path, help="Image file paths")
    upload_note_parser.add_argument("--title", required=True, help="Note title")
    upload_note_parser.add_argument("--note", default="", help="Optional note content")
    upload_note_parser.add_argument("--notef", default="", help="Read note content from file (txt/md)")
    upload_note_parser.add_argument("--tags", default="", help="Comma-separated tags, such as tag1,tag2")
    upload_note_parser.add_argument("--bgm", default="", help="BGM music name to search and select")
    upload_note_parser.add_argument("--schedule", type=schedule_value, help=f"Schedule time in {schedule_help}")
    add_runtime_flags(upload_note_parser)


@dataclass(slots=True)
class DouyinVideoUploadRequest:
    account_name: str
    video_file: Path
    title: str
    description: str
    tags: list[str]
    publish_date: datetime | int
    thumbnail_file: Path | None = None
    thumbnail_landscape_file: Path | None = None
    thumbnail_portrait_file: Path | None = None
    product_link: str = ""
    product_title: str = ""
    publish_strategy: str = DOUYIN_PUBLISH_STRATEGY_IMMEDIATE
    debug: bool = True
    headless: bool = True
    declaration: str | None = None
    collection_name: str | None = None


@dataclass(slots=True)
class DouyinNoteUploadRequest:
    account_name: str
    image_files: list[Path]
    title: str
    note: str
    tags: list[str]
    publish_date: datetime | int
    publish_strategy: str = DOUYIN_PUBLISH_STRATEGY_IMMEDIATE
    debug: bool = True
    headless: bool = True
    bgm: str = ""


async def login_douyin_account(account_name: str, headless: bool = True) -> dict:
    account_file = resolve_account_file("douyin", account_name)
    return await douyin_setup(str(account_file), handle=True, return_detail=True, headless=headless)


async def check_douyin_account(account_name: str) -> bool:
    account_file = resolve_account_file("douyin", account_name)
    if not account_file.exists():
        return False
    return await douyin_cookie_auth(str(account_file))


async def upload_video(request: DouyinVideoUploadRequest) -> Path:
    account_file = resolve_account_file("douyin", request.account_name)
    is_ready = await douyin_setup(str(account_file), handle=False)
    if not is_ready:
        raise RuntimeError(
            f"Douyin cookie is missing or expired: {account_file}. Run `sau douyin login --account {request.account_name}` first."
        )

    app = DouYinVideo(
        request.title,
        str(request.video_file),
        request.tags,
        request.publish_date,
        str(account_file),
        desc=request.description,
        thumbnail_landscape_path=(
            str(request.thumbnail_landscape_file) if request.thumbnail_landscape_file else None
        ),
        thumbnail_portrait_path=str(
            request.thumbnail_portrait_file or request.thumbnail_file
        ) if request.thumbnail_portrait_file or request.thumbnail_file else None,
        productLink=request.product_link,
        productTitle=request.product_title,
        declaration=request.declaration,
        publish_strategy=request.publish_strategy,
        debug=request.debug,
        headless=request.headless,
        collection_name=request.collection_name,
    )
    await app.douyin_upload_video()
    return account_file, getattr(app, "published_aweme_id", "")


async def upload_note(request: DouyinNoteUploadRequest) -> Path:
    account_file = resolve_account_file("douyin", request.account_name)
    is_ready = await douyin_setup(str(account_file), handle=False)
    if not is_ready:
        raise RuntimeError(
            f"Douyin cookie is missing or expired: {account_file}. Run `sau douyin login --account {request.account_name}` first."
        )

    app = DouYinNote(
        image_paths=[str(path) for path in request.image_files],
        title=request.title,
        note=request.note,
        tags=request.tags,
        publish_date=request.publish_date,
        account_file=str(account_file),
        publish_strategy=request.publish_strategy,
        debug=request.debug,
        headless=request.headless,
        bgm=request.bgm,
    )
    await app.douyin_upload_note()
    return account_file


async def run(args):
    """执行本平台命令；发布结果由平台实现核验。"""
    if args.action == "update-video":
        return await run_update("douyin", args)

    if args.action == "login":
        result = await login_douyin_account(args.account, headless=args.headless)
        if not result["success"]:
            raise RuntimeError(result["message"])
        print(f"Douyin login flow completed: {result['account_file']}")
        return 0

    if args.action == "check":
        # opencli 后端：检查已登录 Chrome 的会话
        if getattr(args, "backend", "opencli") == "opencli":
            is_valid = check_douyin_login()
        else:
            is_valid = await check_douyin_account(args.account)
        print("valid" if is_valid else "invalid")
        return 0 if is_valid else 1

    publish_strategy = DOUYIN_PUBLISH_STRATEGY_SCHEDULED if args.schedule else DOUYIN_PUBLISH_STRATEGY_IMMEDIATE

    if args.action == "upload-video":
        ai = ai_requested(args)
        validate_copy(args.title, args.tags, description=args.desc, upload_platform="douyin")
        name = (args.location or "").strip()
        if not name and (args.location is not None or hasattr(args, "location_address")
                         or getattr(args, "location_first_result", False)):
            print("挂位置请用 --location 提供非空位置名称", file=sys.stderr)
            return 2
        if name and any((args.product_id, args.product_search, args.product_price, args.product_stores,
                         args.promotion_title, args.product_link, args.product_title)):
            print("位置与团购不可同时挂载，请二选一", file=sys.stderr)
            return 2
        if name and getattr(args, "backend", "opencli") != "opencli":
            print("当前后端不支持挂位置，请使用 --backend opencli", file=sys.stderr)
            return 2
        # opencli 后端：复用已登录 Chrome，不启动独立浏览器
        if getattr(args, "backend", "opencli") == "opencli":
            if args.schedule:
                print("opencli 后端暂不支持定时发布，请改用 --backend patchright", file=sys.stderr)
                return 2
            try:
                product = None
                if args.product_id:
                    if not all([args.product_search, args.product_price, args.product_stores, args.promotion_title]):
                        print("挂团购需要同时提供 --product-search --product-price --product-stores --promotion-title", file=sys.stderr)
                        return 2
                    product = {
                        "id": args.product_id,
                        "title": "",  # 运行时从搜索结果读取
                        "search": args.product_search,
                        "price": args.product_price,
                        "stores": args.product_stores,
                        "promotion_title": args.promotion_title,
                    }
                result = publish_douyin_video(
                    video_file=args.file,
                    title=args.title,
                    description=args.desc,
                    tags=parse_tags(args.tags),
                    thumbnail=args.thumbnail,
                    thumbnailPortrait=args.thumbnail_portrait, thumbnailLandscape=args.thumbnail_landscape,
                    product=product,
                    location={"name": name} if name else None,
                    aiGenerated=True if ai else None,
                    prepareOnly=args.prepare_only, resume=args.resume, receipt=args.receipt,
                    **({"session": args.session} if args.session else {}),
                )
            except OpenCliError as exc:
                print(f"Douyin publish failed: {exc}", file=sys.stderr)
                return 1
            if result.get("prepared_only"):
                print("Prepared and verified only No publish click")
                print(result.get("fields"))
                return 0
            if result.get("stage") == "clicked":
                print("抖音已点击发布，未查询发布结果。若页面要求验证，请在原页完成。")
            else:
                print(f"Douyin video upload submitted: {args.file}")
            if result.get("aweme_id"):
                print(f"Douyin aweme_id: {result['aweme_id']}")
                print(f"Douyin video url: {result['url']}")
            if result.get("product"):
                p = result["product"]
                print(f"Douyin group-buy: {p.get('title')} | ID {p.get('product_id')} | ¥{p.get('price')} | {p.get('stores')}家店")
            if result.get("location"):
                l = result["location"]
                print(f"Douyin location: {l.get('name')} | {l.get('address')}")
            elif result.get("warning"):
                print(f"Douyin warning: {result['warning']}", file=sys.stderr)
            return 0

        if args.prepare_only or args.resume:
            print("--prepare-only/--resume requires --backend opencli", file=sys.stderr)
            return 2
        request = DouyinVideoUploadRequest(
            account_name=args.account,
            video_file=args.file,
            title=args.title,
            description=args.desc,
            tags=parse_tags(args.tags),
            publish_date=args.schedule or 0,
            thumbnail_file=args.thumbnail,
            thumbnail_landscape_file=args.thumbnail_landscape,
            thumbnail_portrait_file=args.thumbnail_portrait,
            product_link=args.product_link,
            product_title=args.product_title,
            declaration=args.declaration,
            publish_strategy=publish_strategy,
            debug=args.debug,
            headless=args.headless,
            collection_name=args.collection,
        )
        _account_file, _aweme_id = await upload_video(request)
        print(f"Douyin video upload submitted: {request.video_file}")
        if _aweme_id:
            print(f"Douyin aweme_id: {_aweme_id}")
            print(f"Douyin video url: https://www.douyin.com/video/{_aweme_id}")
        return 0

    if args.action == "upload-note":
        # 如果指定了 --notef，读取文件内容作为 note
        note_content = args.note
        if args.notef:
            note_file = Path(args.notef)
            if not note_file.exists():
                print(f"错误：文件不存在: {note_file}", file=sys.stderr)
                return 1
            note_content = note_file.read_text(encoding="utf-8")

        request = DouyinNoteUploadRequest(
            account_name=args.account,
            image_files=parse_image_files(args.images),
            title=args.title,
            note=note_content,
            tags=parse_tags(args.tags),
            publish_date=args.schedule or 0,
            publish_strategy=publish_strategy,
            debug=args.debug,
            headless=args.headless,
            bgm=args.bgm or "",
        )
        await upload_note(request)
        print(f"Douyin note upload submitted: {len(request.image_files)} images")
        return 0

    raise RuntimeError(f"Unsupported Douyin action: {args.action}")
