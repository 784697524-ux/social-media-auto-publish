// 只允许平铺目录或一层有明确用途的资料包。说明文档永远不提供路径。
import fs from 'node:fs';
import path from 'node:path';

const excluded = /备份|副本|备选|备用|旧版|旧稿|废稿|草稿|预览|样片|测试版|未完成|未加字|勿发|不要发布|不可发布|禁止发布|不建议|不推荐|模型.*原片|原始素材|生成原片|分镜|参考图|后期字图|插帧|可编辑|源文件|提示词|剧本|脚本|制作记录|已发布|工作记录|画面素材|backup|preview|storyboard|draft|\.bak\b/i;
const guide = /^(?:00[\s_.、-]*)?(?:先看这里|先读我|发布说明|使用说明|资料包说明|说明|README)(?:[\s_.、-].*)?\.(?:txt|md)$/i;
const copyHint = /文案|标题|话题|简介|发布稿|正文|通用|全平台|抖音|快手|视频号|微信视频|[BＢ]\s*站|哔哩哔哩|douyin|kuaishou|bilibili|weixin|copywriting|captions?/i;
const roles = {
  videos:/^01(?!\d).*成片/,
  covers:/^02(?!\d).*封面/,
  copies:/^03(?!\d).*(?:文案|标题|话题|发布稿)/
};

function selectedDirectory(input) {
  const absolute=path.resolve(input);
  // 拒绝符号链接入口，包含路径中间的组件。macOS 的临时目录本身是系统别名。
  for(let p=absolute;p!==path.dirname(p);p=path.dirname(p)){
    if(process.platform==='darwin' && ['/var','/tmp'].includes(p))continue;
    const stat=fs.lstatSync(p);
    if(stat.isSymbolicLink())throw Error('请直接选择实际文件夹，不能使用符号链接');
    if(!stat.isDirectory())throw Error('请选择素材文件夹');
  }
  const dir=fs.realpathSync(absolute);
  if(/备份|剧本分镜|分镜单张|后期字图|\bbackup\b/i.test(path.basename(dir)))
    throw Error('此目录用于备份或制作，请选择资料包根目录或 01 成片文件夹');
  return dir;
}

function children(dir) {
  if(!fs.lstatSync(dir).isDirectory() || fs.realpathSync(dir)!==dir)throw Error('目录已改变，请重新选择');
  return fs.readdirSync(dir,{withFileTypes:true})
    .filter(e=>!e.name.startsWith('.')&&!e.isSymbolicLink()&&!excluded.test(e.name));
}
function layout(entries) {
  return Object.fromEntries(Object.entries(roles).map(([role,pattern])=>
    [role,entries.filter(e=>e.isDirectory()&&pattern.test(e.name))]));
}
function candidates(entries,dir,test) {
  return entries.filter(e=>e.isFile()&&test(e.name)).map(e=>path.join(dir,e.name)).sort();
}

export function discover(input) {
  const dir=selectedDirectory(input);
  const warnings=[];
  let root=dir,entries=children(dir),groups=layout(entries);
  if(roles.videos.test(path.basename(dir))){
    const parent=path.dirname(dir);
    // 只读上一级目录名，且需成片目录唯一并有明确编号的同级目录。绝不再向上查找。
    const siblings=children(parent), g=layout(siblings);
    if(g.videos.length===1 && g.videos[0].name===path.basename(dir) &&
       (g.covers.length || g.copies.length || siblings.some(e=>e.isFile()&&guide.test(e.name)&&/^00/.test(e.name)))){
      root=parent;entries=siblings;groups=g;
    }
    if(g.videos.length>1)warnings.push('同级存在多个成片目录，未自动引用其他文件夹的素材');
  }
  // 如果 01 缺失或是链接，避免把资料包根部的散落视频误判成发布版本。
  const isPackage=groups.videos.length>0 || (groups.covers.length>0 && groups.copies.length>0 &&
    entries.some(e=>e.isFile()&&/^00/.test(e.name)&&guide.test(e.name)));
  const list=(role,label,test)=>{
    if(!isPackage)return candidates(entries,dir,test);
    if(groups[role].length!==1){
      warnings.push(groups[role].length?'有多个'+label+'目录，无法唯一识别':'缺少'+label+'目录');
      return [];
    }
    const folder=path.join(root,groups[role][0].name);
    return candidates(children(folder),folder,test);
  };
  const videos=list('videos','01 成片',name=>/\.(mp4|mov|m4v)$/i.test(name))
    .filter(file=>{
      const stat=fs.lstatSync(file);
      if(stat.isFile()&&stat.size)return true;
      warnings.push('已排除空视频或无效文件 '+path.basename(file));return false;
    });
  const images=list('covers','02 封面',name=>/\.(png|jpe?g)$/i.test(name));
  const texts=list('copies','03 文案',name=>/\.(txt|md)$/i.test(name)&&copyHint.test(name)
    && !/记录|说明|核对|README|清单|日志|report|须知|拍摄计划|先看|操作指南|小红书专用/i.test(name));
  const guides=candidates(entries,root,name=>guide.test(name));
  // 不截取候选集合，否则可能将多个候选误认作唯一命中。
  if(videos.length>500||images.length>500||texts.length+guides.length>64)
    throw Error('候选素材过多，请只选择单条视频的资料包或对应的成片文件夹');
  return {dir,root,isPackage,videos,images,texts,guides,warnings};
}

// 读取有界长度的本地文件。解析图片仅读文件头，过长的文案不采用截断版本。
export function readLocal(file,limit,header=false) {
  if(fs.realpathSync(file)!==file)throw Error('文件路径已变更');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try{
    const stat=fs.fstatSync(fd);
    if(!stat.isFile()||(!header&&stat.size>limit))throw Error('文件不可用或过大');
    const buf=Buffer.alloc(Math.min(stat.size,limit));
    const size=fs.readSync(fd,buf,0,buf.length,0);
    if(!header&&size!==stat.size)throw Error('文件内容已变更');
    return buf.subarray(0,size);
  }finally{fs.closeSync(fd);}
}

export function uniqueTop(items,score) {
  let best=null,high=-Infinity;
  for(const item of items){
    const current=score(item);
    if(current>high){best=item;high=current;}
    else if(current===high)best=null;
  }
  return best;
}
