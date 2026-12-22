"""Update metadata of one exact existing work; never uploads another video."""
from pathlib import Path
import json
from sau_commands.arguments import existing_file_path, parse_tags, validate_copy

def register_update_parser(actions):
    parser=actions.add_parser('update-video', help='修改指定已发作品的标题话题和封面 不重新上传视频')
    parser.add_argument('--work-id',required=True)
    parser.add_argument('--title',required=True)
    parser.add_argument('--desc',default='')
    parser.add_argument('--tags',default='')
    parser.add_argument('--thumbnail',type=existing_file_path)
    parser.add_argument('--thumbnail-portrait',type=existing_file_path)
    parser.add_argument('--thumbnail-landscape',type=existing_file_path)
    parser.add_argument('--session')
    parser.add_argument('--prepare-only',action='store_true')
    parser.add_argument('--receipt',type=Path)

async def run_update(platform,args):
    from uploader.opencli_backend import _run_bridge, OpenCliError
    validate_copy(args.title,args.tags,description=args.desc)
    payload=dict(platform=platform,workId=args.work_id,title=args.title,desc=args.desc,tags=parse_tags(args.tags),prepareOnly=args.prepare_only)
    for cli,key in [('thumbnail','thumbnail'),('thumbnail_portrait','thumbnailPortrait'),('thumbnail_landscape','thumbnailLandscape'),('session','session'),('receipt','receipt')]:
        v=getattr(args,cli,None)
        if v is not None:payload[key]=str(v)
    try:
        result=_run_bridge('metadata',payload,timeout_s=600)
    except OpenCliError as exc:
        print(str(exc));return 1
    print(json.dumps(result,ensure_ascii=False,indent=2));return 0
