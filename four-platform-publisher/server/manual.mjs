// Manual completion is an additional user assertion, never a new platform receipt.
import fs from 'node:fs';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';

export const manualLabels={listed:'已提交并列出，审核未知',reviewing:'审核中',accepted:'已受理',published:'已发布'};
const instance=randomUUID();
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
function checkedFile(file){
  const stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.nlink!==1||fs.realpathSync(file)!==file||stat.size>4*1024*1024)
    throw Error('原回执异常，未登记');
  return fs.readFileSync(file);
}

export function manualSnapshot(dir,p,item){
  const file=item.receipt;
  if(path.dirname(file)!==dir||!path.basename(file).startsWith(p+'-')||!file.endsWith('.json'))throw Error('原回执位置不匹配');
  const bytes=checkedFile(file),receipt=hash(bytes),raw=JSON.parse(bytes);
  if(typeof raw?.ok!=='boolean'||raw.upload_attempted===false||item.upload_attempted===false||
     (item.state==='access_blocked'&&raw.upload_attempted!==true)||
     (item.receipt_sha256&&item.receipt_sha256!==receipt))throw Error('找不到对应的原稿证据');
  const summary=hash(checkedFile(path.join(dir,'summary.json')));
  const token=hash(JSON.stringify([instance,path.basename(dir),p,summary,receipt,item.fingerprint,item.state]));
  return {summary,receipt,token};
}

export function applyManual(dir,p,item,prior,conflict){
  const file=path.join(dir,'confirmed-'+p);
  const bad={state:'uncertain',protected:true,detail:'本人确认记录与原回执无法对应，已禁止清空和重新上传。'};
  try{fs.lstatSync(file);}
  catch(e){
    if(e.code!=='ENOENT')return bad;
    if(!conflict&&item?.state===prior?.state&&['prepared','confirmation_required','uncertain','clicked','access_blocked'].includes(item?.state)){
      try{prior.manualToken=manualSnapshot(dir,p,item).token;}catch{/* A missing source cannot authorize a new record. */}
    }
    return prior;
  }
  try{
    const text=checkedFile(file).toString().trim();
    const legacy=prior?.state==='received'?prior:{state:'manual'};
    if(!text.startsWith('{')&&!text.includes('social-publish/manual-1'))return legacy;
    const data=JSON.parse(text);
    if(data?.schema!=='social-publish/manual-1')return text.includes('social-publish/manual-1')?bad:legacy;
    if(data.kind==='native')return nativeResult(dir,p,item,data);
    // A later run on another platform may change the summary but must
    // never release this platform's guard or rewrite its source evidence.
    if(data.platform!==p||data.video_sha256!==path.basename(dir)||data.source!=='user'||data.state!=='manual'||
       typeof data.status!=='string'||!Object.hasOwn(manualLabels,data.status)||!Number.isSafeInteger(data.recorded_at)||
       !item||data.prior_state!==item.state||data.receipt!==path.basename(item.receipt)||data.fingerprint!==item.fingerprint||
       data.receipt_sha256!==manualSnapshot(dir,p,item).receipt)return bad;
    const reported=data.reported;
    if(reported!==undefined&&(data.status!=='published'||!Number.isSafeInteger(reported?.duration_seconds)||
       reported.duration_seconds<=0||typeof reported.published_at!=='string'||
       !/^\d{4}-\d\d-\d\dT\d\d:\d\d[+-]\d\d:\d\d$/.test(reported.published_at)||
       !Number.isFinite(Date.parse(reported.published_at))))return bad;
    return {state:'manual',...(reported?{reportedAt:reported.published_at,durationSeconds:reported.duration_seconds}:{}),protected:true,source:'user',title:item.title,manualStatus:data.status,
      recordedAt:data.recorded_at,priorState:data.prior_state,priorStage:item.stage,
      detail:'本人在平台确认，已锁定防重。保留原工具回执，未自动查询平台。'};
  }catch{return bad;}
}

// Native submissions have their own provenance. They may have no tool receipt,
// or a pre-upload interruption. Never fabricate an automated submission.
export function nativeSnapshot(dir,p,item){
  const file=path.join(dir,'summary.json');
  const summary=hash(fs.existsSync(file)?checkedFile(file):Buffer.alloc(0));
  let receipt='';
  if(item){
    if(!['not_submitted','confirmation_required','access_blocked'].includes(item.state)||
        item.upload_attempted!==false||!item.fingerprint||path.dirname(item.receipt)!==dir||
        !path.basename(item.receipt).startsWith(p+'-')||!item.receipt.endsWith('.json'))throw Error('请按原回执登记');
    const bytes=checkedFile(item.receipt),raw=JSON.parse(bytes);
    receipt=hash(bytes);
    if(receipt!==item.receipt_sha256||raw.upload_attempted!==false||raw.submitted!==false||
       raw.ok!==false||raw.accepted||raw.clicked)throw Error('请核对原回执');
  }else if(fs.existsSync(dir)&&fs.readdirSync(dir).some(f=>f.startsWith(p+'-')&&f.endsWith('.json'))){
    throw Error('有未登记的原回执');
  }
  return {summary,receipt,token:hash(JSON.stringify([instance,'native',path.basename(dir),p,summary,receipt]))};
}

function nativeResult(dir,p,item,data){
  const {receipt}=nativeSnapshot(dir,p,item);
  if(data.platform!==p||data.video_sha256!==path.basename(dir)||data.state!=='manual'||
      !['user','operator'].includes(data.source)||(data.source==='operator'&&data.verified_by!=='Computer Use')||
      !Object.hasOwn(manualLabels,data.status)||typeof data.status!=='string'||!Number.isSafeInteger(data.recorded_at)||
      typeof data.title!=='string'||!data.title.trim()||!/^[a-f0-9]{64}$/.test(data.summary_sha256)||
      data.prior_state!==item?.state||data.fingerprint!==item?.fingerprint||
      data.receipt!==(item?path.basename(item.receipt):undefined)||data.receipt_sha256!==(receipt||undefined))
    throw Error('人工核实记录不匹配');
  const bvid=p==='bilibili'&&/^BV[a-zA-Z0-9]{10}$/.test(data.bvid)?data.bvid:undefined;
  return {state:'manual',protected:true,source:data.source,kind:'native',title:data.title,manualStatus:data.status,
    recordedAt:data.recorded_at,priorState:item?.state,priorStage:item?.stage,priorDetail:item?.detail,
    priorUploadAttempted:item?.upload_attempted,priorAiAttempted:item?.ai_attempted,
    listedAt:data.listed_at,id:bvid,url:bvid?'https://www.bilibili.com/video/'+bvid+'/':undefined,
    detail:data.note||'在平台单独提交，已登记并锁定防重。'};
}
