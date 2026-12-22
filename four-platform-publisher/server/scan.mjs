/**
 * 素材识别：从文件夹里找出视频、各尺寸封面、文案
 *
 * 关键需求：
 *   - 文案里的「标题」「话题」这两个词要屏蔽掉
 *   - 封面按尺寸自动分配给不同平台
 */

import fs from 'node:fs';
import path from 'node:path';

import {discover,readLocal,uniqueTop} from './package-files.mjs';

/** 读图片尺寸 */
export function imageSize(buf) {
  if (buf.length >= 24 && buf.toString('hex', 0, 8) === '89504e470d0a1a0a' && buf.toString('ascii',12,16)==='IHDR') {
    return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
  }
  if(buf[0]!==0xff||buf[1]!==0xd8)return null;
  for (let p = 2; p + 4 <= buf.length && buf[p] === 0xff;) {
    if (buf[p + 1] === 0xff) { p++; continue; }
    const marker = buf[p + 1];
    const size = buf.readUInt16BE(p + 2);
    if (size < 2 || p + 2 + size > buf.length || marker === 0xda || marker === 0xd9) break;
    if (size>=7 && [0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
      return [buf.readUInt16BE(p + 7), buf.readUInt16BE(p + 5)];
    }
    p += 2 + size;
  }
  return null;
}

// 显式字段优先。Markdown 中的平台标题仅用于分段。
const sections = {douyin:/抖音|douyin/i,kuaishou:/快手|kuaishou/i,tencent:/视频号|微信视频|weixin/i,bilibili:/[BＢ]\s*站|哔哩哔哩|bilibili/i};
const field = /^(?:【(标题|话题|正文|简介|标签)】|\[(标题|话题|正文|简介|标签)\]|(标题|话题|正文|简介|标签)(?=[:：]|$))\s*[:：]?\s*/;
const duplicated = /^(?:【|\[)?(?:可复制正文|可直接复制(?:的)?正文|一键复制正文|复制版正文)(?:】|\])?\s*[:：]?\s*$/;
const instruction = /^(?:【|\[)?(?:发布时|投稿时|发布前|发布说明|发布须知|发布操作|平台声明|声明选项|另勾选|(?:添加)?(?:创作|自主|作者|AI生成)声明[:：]|不粘贴进正文)/i;
function linesOf(raw) {
  return String(raw||'').replace(/^\uFEFF/,'').split(/\r?\n/).map(s=>s.trim().replace(/^[-+*]\s+/, '').replace(/\*\*([^*]+)\*\*/g,'$1'));
}
export function stripLabelWords(raw) {
  return linesOf(raw).map(s=>s.replace(/^#{1,6}\s+/,'').replace(field,'')).filter(Boolean).join('\n');
}
function sectionsOf(raw) {
  const groups=[{name:'通用',lines:[]}];
  let skip=false;
  for(const line of linesOf(raw)){
    if(!line || /^([-*_])\1{2,}$/.test(line))continue;
    const heading=line.match(/^#{1,6}\s+(.+)$/)?.[1] ||
      line.match(/^【((?:微信)?视频号|抖音|快手|[BＢ]\s*站|哔哩哔哩|通用|全平台)】$/i)?.[1];
    const text=heading||line;
    if(instruction.test(text)){skip=true;continue;}
    if(duplicated.test(text)){
      // 有结构化字段时忽略下面的复制版。仅有复制版的旧稿可保留正文。
      skip=groups.at(-1).lines.some(s=>field.test(s));
      continue;
    }
    if(heading && !field.test(heading) &&
       (/通用|全平台|小红书/i.test(heading)||Object.values(sections).some(re=>re.test(heading)))){
      groups.push({name:heading,lines:[]});skip=false;continue;
    }
    if(skip || heading&&/发布文案|发布记录|发布清单|海报文案|README/i.test(heading))continue;
    groups.at(-1).lines.push(text);
  }
  return groups.filter(g=>g.lines.length);
}
function groupFor(groups,platform) {
  return groups.find(g=>sections[platform]?.test(g.name)) ||
    groups.find(g=>/通用|全平台/.test(g.name)&&(groups.length===1||g.lines.some(s=>field.test(s))));
}
function parseGroup(group) {
  const lines=group?.lines||[], tags=new Set(), body=[];
  let title='', pending='',structuredBody=false;
  for (const line of lines) {
    const m=line.match(field);
    const label=m ? m[1]||m[2]||m[3] : pending;
    let value=line.replace(field,'').trim();
    pending='';
    if (!value) { pending=label; continue; }
    if (/^(话题|标签)$/.test(label)) {
      for (const tag of value.split(/[\s#＃,，、]+/).filter(Boolean)) tags.add(tag);
      continue;
    }
    value=value.replace(/[#＃]([\p{L}\p{N}_]+)/gu,(_,t)=>{tags.add(t);return '';}).trim();
    if (label==='标题') { title ||= value; continue; }
    if (value) {
      if(label==='正文'||label==='简介')structuredBody=true;
      body.push(value);
    }
  }
  if (!title && !structuredBody) title=body.shift()||'';
  else if (title && body[0]===lines[0] && lines.slice(1).some(s=>/^标题[:：]/.test(s))) body.shift();
  return {title,desc:body.join('\n'),tags:[...tags],cleaned:stripLabelWords(lines.join('\n')),source:group?.name};
}
export function parseCopy(raw,platform='douyin') {
  const groups=sectionsOf(raw);
  const group=groupFor(groups,platform);
  // 兼容旧的同稿多栏目导出。目录扫描不允许跨平台回退。
  const repeated=groups.length>1&&groups.every(g=>g.lines.join('\n')===groups[0].lines.join('\n'));
  return parseGroup(group||(repeated?groups[0]:null));
}
function cleanTitle(origin) {
  return String(origin||'').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
}
export function formatShortTitle(origin,{max=15}={}) {
  return [...cleanTitle(origin)].slice(0,max).join('').trim();
}
export const PLATFORM_RULES = Object.fromEntries([
  ['douyin','抖音',1000],['kuaishou','快手',500],['tencent','视频号',1000],['bilibili','B站',2000]
].map(([p,name,descMax])=>[p,{name,descMax,titleMax:15,titleMin:p==='tencent'?6:1,tagsMax:5,
  cover:{ratio:p==='bilibili'?4/3:3/4,label:p==='bilibili'?'4:3 横版':'3:4 竖版',optional:['douyin','kuaishou'].includes(p)}
}]));
export function adaptCopyForPlatform(base,p) {
  const r=PLATFORM_RULES[p], tags=base.tags.slice(0,r.tagsMax), issues=[];
  // Keep the complete original in the source panel. Preserve episode suffixes.
  const full=(p==='bilibili'?base.title:cleanTitle(base.title)).trim();
  const episode=full.match(/(?:EP\s*\d+|第\s*\d+\s*集)$/iu)?.[0]||'';
  const tail=episode&&episode.length<r.titleMax-6?' '+episode:'';
  const budget=r.titleMax-tail.length;
  let head=[...full].slice(0,budget).join('').trimEnd();
  if(tail&&[...full].length>r.titleMax){
    // Keep a complete clause before the episode number when the next one would be cut.
    for(const delimiter of base.title.matchAll(/[，,。？！!?；;｜|]/gu)){
      const clause=base.title.slice(0,delimiter.index);
      const prefix=(p==='bilibili'?clause:cleanTitle(clause)).trim();
      if([...prefix].length>budget)break;
      if([...prefix].length>=6)head=prefix;
    }
  }
  const title=[...full].length<=r.titleMax?full:head+tail;
  if(title!==base.title)issues.push(r.name+'标题已整理为 15 字以内，原文可在「核对原稿」查看');
  if ([...title].length<r.titleMin) issues.push(r.name+'标题至少'+r.titleMin+'字');
  if (base.tags.length>r.tagsMax) issues.push('工具最多支持'+r.tagsMax+'个话题，未选用 '+base.tags.slice(r.tagsMax).join('、'));
  if (base.desc.length>r.descMax) issues.push(r.name+'正文超长，请精简');
  return {title,desc:base.desc,tags,issues,source:base.source};
}
const recommended=name=>/建议发布|推荐发布|推荐上传|首选发布|发布首选|建议上传/.test(name);
const compatible=(x,a,b)=>Math.abs(x.w*b-x.h*a)<=4 && (a>b?x.w>x.h:x.w<x.h);
export function assignCovers(images,warnings=[]) {
  const all=[];
  for(const file of images){
    try {
      const [w,h]=imageSize(readLocal(file,1024*1024,true))||[];
      if(w&&h&&w*h<=100_000_000&&(compatible({w,h},3,4)||compatible({w,h},4,3))){
        all.push({file,name:path.basename(file),w,h,ratio:w/h});continue;
      }
    } catch {}
    warnings.push('已跳过无法识别或比例不符的图片 '+path.basename(file));
  }
  function pick(a,b){
    const rows=all.filter(x=>compatible(x,a,b));
    const chosen=uniqueTop(rows,x=>recommended(x.name)?2:/封面|海报|cover/i.test(x.name)?1:0);
    if(rows.length&&!chosen)warnings.push('有多张 '+a+':'+b+' 封面，请手动选择');
    return chosen;
  }
  const portrait=pick(3,4),landscape=pick(4,3);
  return {douyin:portrait,kuaishou:portrait,tencent:portrait,bilibili:landscape,landscape,all};
}

function adapted(base,p){
  return {...adaptCopyForPlatform(base,p),originalTitle:base.title,originalTags:base.tags};
}
function readCopy(file,raw) {
  const name=path.basename(file);
  const platforms=Object.keys(sections);
  const dedicated=platforms.filter(p=>sections[p].test(name));
  const groups=sectionsOf(raw);
  const byPlatform={};
  for(const p of dedicated.length?dedicated:platforms){
    const group=groupFor(groups,p);
    if(!group)continue;
    const base=parseGroup(group);
    if(!base.title&&!base.tags.length&&!base.desc)continue;
    if(dedicated.length===1 && base.source==='通用')base.source=PLATFORM_RULES[p].name;
    byPlatform[p]=adapted(base,p);
  }
  return {file,name,manualOnly:/原版|初版|原稿|候选|草案/.test(name),
    platforms:Object.keys(byPlatform),byPlatform};
}
function pickCopy(copies,p,warnings){
  const choices=copies.filter(c=>!c.manualOnly && c.platforms.includes(p));
  const result=uniqueTop(choices,c=>sections[p].test(c.name)?3:
    sections[p].test(c.byPlatform[p].source)?2:/通用|全平台/.test(c.name)?1:0);
  if(!result)warnings.push(PLATFORM_RULES[p].name+(choices.length?'有多份文案，请手动选择':'缺少对应文案，请手动选择或填写'));
  return result;
}
function contentFlags(text){
  const compact=text.normalize('NFKC').replace(/\s+/g,'');
  const aiGenerated=/(?:本片|本视频|该片|该视频|本作品|内容|视频|画面|影像)(?:是|为|由|使用|采用|系|属于|包含|含有|含|均由|全部由|部分由)?(?:AI|人工智能)生成|(?<!不|未)含有?AI生成内容|(?:主动选择|需勾选|勾选)AI生成声明|(?:^|[，。！？:])AI生成(?:的)?(?:情景|剧情|虚构|短剧)/i.test(compact);
  const fictional=/剧情设定|情景(?:演示|短剧)|虚构(?:剧情|情节|情景)|(?:不是|并非|非)真实(?:客户)?案例/.test(compact);
  const financialFiction=/金额(?:和|及|与|、)单据(?:皆|均|都)?(?:是|为|属|属于)剧情设定/.test(compact);
  return {aiGenerated,fictional,financialFiction};
}
function copyAndFlags(texts,guides,warnings){
  const copies=[];
  const flags={aiGenerated:false,fictional:false,financialFiction:false};
  let rawCopy='',total=0;
  for(const file of [...guides,...texts]){
    let raw;
    try{
      const bytes=readLocal(file,128*1024);
      if(bytes.includes(0))throw Error('文案含有无效字符');
      total+=bytes.length;
      raw=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    }catch{
      warnings.push('说明或文案不可读，请手动核对 AI 声明及文案 '+path.basename(file));continue;
    }
    if(total>2*1024*1024)throw Error('文案文件过多，请选择单条视频的资料包');
    const evidence=contentFlags(raw);
    flags.aiGenerated ||= evidence.aiGenerated;
    flags.fictional ||= evidence.fictional;
    flags.financialFiction ||= evidence.financialFiction;
    if(guides.includes(file))continue;
    const copy=readCopy(file,raw);
    if(!copy.platforms.length){
      warnings.push('未识别到可用文案 '+copy.name);continue;
    }
    copies.push(copy);
    if(copies.length===1)rawCopy=raw;
  }
  return {copies,rawCopy:copies.length===1?rawCopy:'',...flags};
}

export function scanFolder(input,{video:requested}={}) {
  const {dir,root,isPackage,videos,images,texts,guides,warnings}=discover(input);
  if(requested&&!videos.includes(requested))throw Error('原片不在此目录的可选成片中');
  const video=requested||uniqueTop(videos,f=>Number(recommended(path.basename(f))));
  if(!videos.length)warnings.push('未找到可发布成片，请选择包含视频的目录');
  else if(!video)warnings.push('有多个视频且没有唯一推荐，请手动选择成片');
  else if(videos.length>1&&!requested)warnings.push('已选唯一推荐发布的成片，请核对视频预览');
  const covers=assignCovers(images,warnings);
  if(!covers.all.length)warnings.push('未找到适用的封面图');
  const {copies,rawCopy,aiGenerated,fictional,financialFiction}=copyAndFlags(texts,guides,warnings);
  const platforms={};
  for(const [p,rule] of Object.entries(PLATFORM_RULES)){
    const copy=pickCopy(copies,p,warnings);
    const fields=copy?.byPlatform[p]||adapted(parseGroup(null),p);
    const cover=covers[p];
    platforms[p]={...fields,copyFile:copy?.file||null,copyName:copy?.name||null,
      landscape:p==='douyin'?covers.landscape?.file||null:null,
      cover:cover?.file||null,coverName:cover?.name||null,coverRatio:cover?+cover.ratio.toFixed(3):null};
    if(!rule.cover.optional&&!cover)warnings.push(rule.name+'缺 '+rule.cover.label+(p==='bilibili'?' 封面，可仅填表后在原页选视频帧':' 封面（必需）'));
    if(copy)for(const issue of fields.issues)if(!warnings.includes(issue))warnings.push(issue);
  }
  const single=copies.length===1&&!copies[0].manualOnly?copies[0]:null;
  const count=Object.values(platforms).filter(p=>p.copyFile).length;
  return {
    dir,root,isPackage,aiGenerated,fictional,financialFiction,video,videos,
    videoName:video?path.basename(video):null,videoSize:video?fs.lstatSync(video).size:0,
    copies,copyFile:single?.file||null,copyName:single?.name||(copies.length?'已匹配 '+count+' 个平台文案':null),
    rawCopy:single?rawCopy:'',base:single?parseCopy(rawCopy,single.platforms[0]):parseGroup(null),platforms,covers:covers.all,warnings,
    counts:{videos:videos.length,images:covers.all.length,texts:copies.length}
  };
}
