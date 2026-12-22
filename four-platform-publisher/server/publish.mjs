import {applyManual,manualSnapshot,manualLabels,nativeSnapshot} from './manual.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {execFile,spawn,spawnSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {promisify} from 'node:util';
import {setTimeout as wait} from 'node:timers/promises';
import {PLATFORM_RULES} from './scan.mjs';
import {validTencentId} from '../runtime/uploader/opencli_backend/tencent_records.mjs';
import {findOpencliRoot} from '../runtime/uploader/opencli_backend/opencli_loader.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const script=path.join(root,'publish.sh');
const runtime=path.join(root,'runtime');
const jobs=path.join(os.homedir(),'.local/share/social-publish/jobs');
const instance=randomUUID();
export const PLATFORM_ORDER=Object.keys(PLATFORM_RULES);
export const PLATFORM_LABEL=Object.fromEntries(PLATFORM_ORDER.map(p=>[p,PLATFORM_RULES[p].name]));
const env={...process.env,PATH:[path.dirname(process.execPath),path.join(os.homedir(),'.local/bin'),process.env.PATH].join(':'),SAU_DIR:runtime,
  PYTHONPATH:runtime,PYTHONDONTWRITEBYTECODE:'1',PYTHONUNBUFFERED:'1'};
let python;
export function checkEnv(){
  const problems=[];
  try{env.SAU_OPENCLI_ROOT=findOpencliRoot();}catch{problems.push('未找到 OpenCLI，请检查 vendor/opencli');}
  if(!fs.existsSync(script)||!fs.existsSync(path.join(runtime,'publish_all.py'))) problems.push('缺少发布程序，请重新构建 App');
  if(!python){
    const choices=[env.SAU_VENV,path.join(root,'venv'),path.join(os.homedir(),'.local/share/social-publish/venv'),path.join(runtime,'.venv')];
    for(const v of choices.filter(Boolean)){
      const bin=path.join(v,'bin/python');
      if(!fs.existsSync(bin))continue;
      const r=spawnSync(bin,['-c','from sau_cli import build_parser; build_parser()'],{cwd:runtime,env,timeout:10000});
      if(r.status===0){python=bin;env.SAU_VENV=v;break;}
    }
  }
  if(!python)problems.push('Python 依赖不可用，请执行 runtime/setup.sh');
  return {ok:!problems.length,problems,python,runtime};
}
export async function digest(file){
  const hash=createHash('sha256');
  for await(const chunk of fs.createReadStream(file))hash.update(chunk);
  return hash.digest('hex');
}
export function reviewStatus(dir,key,item){
  if(item.ai_required)return {};
  if(!['uncertain','confirmation_required'].includes(item.state)||item.prepare!==false||
      !['original_choice','original_terms'].includes(item.confirmation_kind)||item.confirmation_required!==true||
      !['confirmation_required','original'].includes(item.stage)||item.object_id||item.url||item.access_blocked||
      item.identity_required||item.candidate_work_ids?.length||item.original_confirmed)return {};
  const stopped=item.stage==='original'&&item.state==='confirmation_required';
  const paused={canReview:true,title:item.title,detail:(item.detail||'上次停在原创确认。')+
    (stopped?' 程序没有点击「发表」。原编辑页还在时，请在原页处理，勿重复上传。':' 请先核对原页和作品，勿重复上传。')};
  if(item.last_failed_receipt)paused.detail=item.detail+'。请重新核对作品。';
  try{
    const review=JSON.parse(fs.readFileSync(path.join(dir,'tencent-review'),'utf8'));
    const age=Date.now()/1000-review.reviewed;
    if(review.clear!==true||review.receipt!==item.receipt||path.dirname(item.receipt)!==dir||
       review.sha256!==key||!review.account||!/^[a-f0-9]{32}$/.test(review.token)||!(age>=0&&age<86400)||
       createHash('sha256').update(fs.readFileSync(item.receipt)).digest('hex')!==review.checksum)return paused;
    return {...paused,retryToken:review.token,account:review.account,
      detail:'已核对「'+review.account+'」的 '+review.total+' 条作品，未发现相似稿。原页已关闭且未发表时，可单独继续，程序会重新上传并再次查重。'};
  }catch{return paused;}
}

// A repair records only what was verified in the open editor. It must
// never unlock an interrupted post, imply acceptance, or alter its receipt.
export function editorNote(dir,key,item){
  if(item.state!=='uncertain'||item.prepare!==false||item.aweme_id)return;
  try{
    const note=JSON.parse(fs.readFileSync(path.join(dir,'douyin-editor-repair.json'),'utf8'));
    if(note.video_sha256!==key || !note.fingerprint || note.fingerprint!==item.fingerprint ||
       note.original_receipt!==item.receipt || note.mode!=='editor_only' || note.publish_clicked!==false ||
       note.video_reuploaded!==false || !note.portrait_verified || !note.landscape_verified ||
       note.location?.verified!==true || !note.location.name)return;
    return '原任务中断。已在原页核对双封面与位置「'+note.location.name+'」，补填时未点击发布，请以原页面为准，勿重复上传。';
  }catch{return;}
}

// Keep these checks aligned with publish_all.classify / inspect_job and
// uploader.opencli_backend. Anything ambiguous must stay locked in the UI.
const ledgerStates=new Set(['in_progress','received','clicked','prepared','candidate','uncertain',
  'not_submitted','confirmation_required','access_blocked']);
const aiLabels={
  douyin:['内容由AI生成'],kuaishou:['内容为AI生成','内容由AI生成'],
  tencent:['含AI生成内容','含有AI生成内容'],bilibili:['含AI生成内容','含有AI生成内容']
};
function verifiedAi(p,item){
  return item.ai_declared===true && aiLabels[p].includes(item.ai_label) &&
    item.err!=='ai_declaration_unverified' && !(p==='tencent' &&
      ['original_checked','original_required','original_confirmed','original_terms_checked','original_source'].some(k=>item[k]));
}
// A cached status is not a receipt. Match the evidence produced by the
// current bridge; preserve legacy locks and never relabel old manual records.
function consistentResult(dir,p,item){
  if(!staged(p,item)||!['received','prepared','not_submitted'].includes(item.state))return true;
  try{
    const file=item.receipt,id=idFields[p];
    if(item.receipt_version!==2||path.dirname(file)!==dir||!path.basename(file).startsWith(p+'-')||
       !fs.lstatSync(file).isFile()||fs.realpathSync(file)!==file)return false;
    const bytes=fs.readFileSync(file);
    if(createHash('sha256').update(bytes).digest('hex')!==item.receipt_sha256)return false;
    const data=JSON.parse(bytes);
    if(['receipt_version','stage','accepted','upload_attempted','ai_attempted',id,'platform_status','url','err'].some(k=>(item[k]??null)!==(data[k]??null)))return false;
    if(item.state==='not_submitted')return beforeUpload(p,data);
    const ready=item.state==='prepared';
    if(data.ok!==true||data.err||data.identity_required||data.access_blocked||data.confirmation_required||
       data.candidate_work_ids?.length||data.candidate_bvid||item.prepare!==ready||
       data.upload_attempted!==true||('uploaded' in data&&data.uploaded!==true)||
       ['accepted','clicked','ai_attempted','prepared_only'].some(k=>k in data&&typeof data[k]!=='boolean'))return false;
    if(data.ai_required||item.ai_required){
      if(!item.ai_required||!verifiedAi(p,data.fields||{})||data.ai_attempted===false||item.ai_label!==data.fields.ai_label)return false;
    }
    if(p==='tencent'&&item.original_required&&data.fields?.original_checked!==true)return false;
    if(p==='tencent'&&item.auto_original&&!(data.fields?.original_source==='preselected'||
       data.fields?.original_source==='dialog'&&data.fields.original_terms_checked===true&&data.fields.original_confirmed===true))return false;
    if(p==='bilibili'){
      const f=data.fields||{};
      if(['cover_pending','requested_category','category_verified'].some(k=>k in f||k in item)){
        if(f.cover_pending!==false||item.cover_pending!==false||f.cover?.verified!==true||
           f.cover.ratio!=='4:3'||!/^[0-9a-f]{64}$/.test(f.cover.sha256))return false;
        if(f.requested_category!=null||item.requested_category!=null){
          if(typeof f.requested_category!=='string'||!f.requested_category.trim()||f.requested_tid!=null||
             f.category_verified!==true||f.actual_category!==f.requested_category||item.category_verified!==true||
             item.actual_category!==f.actual_category||item.requested_category!==f.requested_category)return false;
        }else if(!Number.isSafeInteger(f.requested_tid)||f.requested_tid<1||f.tid_verified!==true||
                 item.tid_verified!==true||String(f.actual_tid)!==String(f.requested_tid))return false;
      }
    }
    if(ready)return data.stage==='ready'&&data.prepared_only===true&&data.submitted===false&&
      data.fields&&typeof data.fields==='object'&&!Array.isArray(data.fields)&&Object.keys(data.fields).length>0&&
      !['clicked','accepted','published','verified_in_list','submission_response','object_id','work_id','bvid','url'].some(k=>data[k]);
    if(data.stage!=='received'||data.accepted!==true||data.submitted!==true||data.clicked===false||data.prepared_only)return false;
    const proof=data.submission_response;
    if(p==='kuaishou')return proof?.method==='POST'&&/^\/(?:[\w.-]+\/)*video\/pc\/(?:isolation\/)?submit$/.test(proof.path)&&
      Number.isInteger(proof.status)&&proof.status>=200&&proof.status<300&&proof.result===1;
    if(p==='bilibili')return data.verified_in_list===true&&typeof data.bvid==='string'&&/^BV[a-zA-Z0-9]{10}$/.test(data.bvid)&&
      proof?.success===true&&proof.bvid===data.bvid&&proof.kind==='success_notice_and_new_bvid';
    return p==='tencent'&&data.verified_in_list===true&&validTencentId(data[id])&&
      (proof==null||(typeof proof==='object'&&!Array.isArray(proof)&&proof.success!==false&&(!(id in proof)||proof[id]===data[id])));
  }catch{return false;}
}

// A summary may omit ok and submitted. The raw receipt must say false for
// both, and neither record may include evidence of an upload or a submission.
const idFields={kuaishou:'work_id',bilibili:'bvid',tencent:'object_id'};
const staged=(p,d)=>Object.hasOwn(idFields,p)&&['receipt_version','receipt_sha256','accepted','upload_attempted','ai_attempted'].some(k=>Object.hasOwn(d,k));
function beforeUpload(p,data){
  if(data.ok!==false||data.submitted!==false||data.fields!=null||data.accepted||
    ['clicked','published','url','aweme_id','object_id','bvid','work_id','submission_response',
      'verified_in_list','uploaded','prepared_only','confirmation_required','identity_required','access_blocked'].some(k=>data[k]))return false;
  if(staged(p,data)){
    if(data.receipt_version!==2||data.upload_attempted!==false||
       ('ai_attempted' in data&&data.ai_attempted!==false)||data.candidate_bvid||data.candidate_work_ids?.length||
       typeof data.err!=='string'||!data.err)return false;
    if(p==='tencent')return ['connect','editor','upload'].includes(data.stage)&&data.err==='not_submitted';
    if(!['connect','open','file_control','file_transfer','file_verify','dedup'].includes(data.stage))return false;
  }
  return !['clicked','received','receipt','upload','fields','processing','cover','verify','original','ready',
      'verify_fields','dedup_before_submit','original_verify','submit','ai_declaration'].includes(data.stage) &&
    !(p==='douyin' && data.err==='cover_unverified') &&
    !['ai_declaration_unverified','original_unconfirmed','site_access_denied','submit_not_confirmed',
      'submission_uncertain','duplicate_candidate','existing_work_requires_review','existing_submission_requires_review',
      'composer_timeout','upload_failed','upload_timeout','publish_failed','publish_click_failed',
      'publish_button_unavailable','publish_not_confirmed','exception','not_submitted'].includes(data.err);
}
function recheckCandidate(dir,item){
  // Only a listing check that provably ended before upload can be run again.
  try{
    const file=item.receipt;
    if(item.state!=='candidate'||path.dirname(file)!==dir||!/^tencent-[a-f0-9]{32}\.json$/.test(path.basename(file))||
       !fs.lstatSync(file).isFile()||fs.realpathSync(file)!==file)return false;
    const raw=fs.readFileSync(file), data=JSON.parse(raw);
    return createHash('sha256').update(raw).digest('hex')===item.receipt_sha256 &&
      data.ok===false && data.submitted===false && data.title===item.title &&
      [data,item].every(v=>v.receipt_version===2&&v.err==='duplicate_candidate'&&v.stage==='dedup'&&
        v.upload_attempted===false&&v.ai_attempted===false&&
        !['accepted','clicked','submitted','published','object_id','fields','uploaded','url','submission_response','verified_in_list','prepared_only','previous_receipt'].some(k=>v[k]));
  }catch{return false;}
}
function canRestart(dir,p,item){
  const file=item.receipt;
  if(typeof file!=='string'||path.dirname(file)!==dir||!path.basename(file).startsWith(p+'-')||
     !beforeUpload(p,{ok:false,submitted:false,...item}))return false;
  try{
    if(!fs.lstatSync(file).isFile()||fs.realpathSync(file)!==file)return false;
    return beforeUpload(p,JSON.parse(fs.readFileSync(file,'utf8')));
  }catch{return false;}
}

// inspect_job rejects the entire job when a JSON file has no registered
// owner. Keep earlier receipts visible while preventing an unrelated retry.
function ledgerConflict(dir,channels){
  for(const [p,item] of Object.entries(channels)){
    if(!PLATFORM_ORDER.includes(p)||!ledgerStates.has(item?.state)||!item.fingerprint||
       typeof item.receipt!=='string'||path.dirname(item.receipt)!==dir){
      return {reason:'原片任务的回执信息不完整，请核对本地记录，暂不能重投或清空。',resetBlocked:true};
    }
  }
  if(!fs.existsSync(dir))return;
  const owners=new Set(fs.readdirSync(dir).filter(f=>f.endsWith('.json')&&f!=='summary.json')
    .map(f=>f.split('-')[0]).filter(p=>!Object.hasOwn(channels,p)));
  if(!owners.size)return;
  if([...owners].some(p=>!PLATFORM_ORDER.includes(p))){
    return {reason:'发现无法确认平台的孤立回执，四个平台已暂停，请核对本地记录，勿清空或重投。',resetBlocked:true};
  }
  const labels=[...owners].map(p=>PLATFORM_LABEL[p]).join('、');
  return {reason:'发现'+labels+'未登记的本地回执，四个平台已暂停，请核对原稿，勿重复上传。'};
}

export function receipts(key){
  if(typeof key!=='string'||!/^[a-f0-9]{64}$/.test(key))throw Error('原片编号无效');
  const dir=path.join(jobs,key),file=path.join(dir,'summary.json');
  let channels={},conflict;
  try{
    if(fs.existsSync(file)){
      const data=JSON.parse(fs.readFileSync(file,'utf8'));
      if(data?.video_sha256!==key||!data.channels||Array.isArray(data.channels)||
         typeof data.channels!=='object'||data.schema!=='social-publish/1')throw Error('回执不匹配');
      channels=data.channels;
    }
    conflict=ledgerConflict(dir,channels);
  }catch{
    conflict={reason:'本地回执无法读取或与原片不匹配，四个平台已暂停，请先核对记录。',resetBlocked:true};
  }
  const results={};
  for(const p of PLATFORM_ORDER){
    const item=channels[p];
    if(item){
      const {state,detail,err,stage,url,identity_required,candidate_bvid}=item;
      const note=item.confirmation_kind==='original_choice' && item.stage==='confirmation_required'?'已停在原创选择弹窗，请在原标签页选择。勿重复投稿。':detail;
      const original=!item.ai_required && item.original_checked===true && item.original_required===true;
      const aiDeclared=verifiedAi(p,item);
      results[p]={state,original,originalSource:item.original_source,originalEntry:item.original_entry,detail:note,err,stage,url,identity_required,candidate_bvid,id:item.object_id||item.bvid||item.work_id||item.aweme_id,
        title:item.title,coverPending:item.cover_pending===true,requestedCategory:item.requested_category,
        actualCategory:item.actual_category,categoryVerified:item.category_verified===true,uploadAttempted:item.upload_attempted,aiAttempted:item.ai_attempted,aiRequired:item.ai_required===true,aiDeclared,aiLabel:aiDeclared?item.ai_label:undefined,
        aiStep:item.ai_step,aiReason:item.ai_reason,aiTrace:item.ai_trace,
        platformStatus:item.platform_status,mode:item.prepare===true?'prepare':item.prepare===false?'publish':null};
      if(!ledgerStates.has(state)||!consistentResult(dir,p,item)||(state==='not_submitted'&&!canRestart(dir,p,item)) ||
        (item.ai_required&&['prepared','clicked','received'].includes(state)&&!aiDeclared)){
        results[p]={state:'uncertain',title:item.title,aiRequired:item.ai_required===true,aiDeclared:false,original:false};
        results[p].detail='回执不能确认稿件或声明状态，请核对原页面，勿重复上传。';
      }
    }
    if(p==='douyin'&&item)results[p].detail=editorNote(dir,key,item)||results[p].detail;
    if(p==='tencent'&&item&&!conflict&&results[p]?.state===item.state)Object.assign(results[p],reviewStatus(dir,key,item));
    if(p==='tencent'&&!conflict&&item&&recheckCandidate(dir,item)){
      results[p].state='not_submitted';
      results[p].detail='上次在上传前发现相似作品。执行时会重新查重，同稿仍会停止。';
    }
    const overlay=applyManual(dir,p,item,results[p],conflict);
    if(overlay)results[p]=overlay;
    if(conflict){
      const result=results[p]??={state:'uncertain'};
      if(result.state==='not_submitted')result.state='uncertain';
      result.globalConflict=true;
      if(conflict.resetBlocked)result.resetBlocked=true;
      result.detail=[result.detail,conflict.reason].filter(Boolean).join(' ');
    }
  }
  return results;
}

// Bind a confirmation to one video, one task and the receipts displayed when
// opening the dialog. Never accept file paths or process IDs from the browser.
export function resetSnapshot(key,task) {
  if(typeof key!=='string'||!/^[a-f0-9]{64}$/.test(key))throw Error('原片编号无效');
  const dir=path.join(jobs,key),file=path.join(dir,'summary.json');
  const summary=createHash('sha256').update(fs.existsSync(file)?fs.readFileSync(file):'').digest('hex');
  const manual=PLATFORM_ORDER.filter(p=>fs.existsSync(path.join(dir,'confirmed-'+p)));
  const token=createHash('sha256').update(JSON.stringify([instance,key,task?.id,task?.running,summary,manual])).digest('hex');
  return {summary,token};
}

export function nativeTokens(key,results=receipts(key)){
  if(!/^[0-9a-f]{64}$/.test(key)||Object.values(results).some(r=>r.globalConflict))return {};
  const dir=path.join(jobs,key),file=path.join(dir,'summary.json'),out={};
  try{
    const channels=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')).channels:{};
    for(const p of PLATFORM_ORDER){
      if(results[p]?.protected||results[p]?.manualToken||results[p]?.state==='manual'||results[p]?.state==='uncertain')continue;
      try{out[p]=nativeSnapshot(dir,p,channels[p]).token;}catch{/* no clean evidence */}
    }
  }catch{return {};}
  return out;
}

export async function confirmManual(key,p,status,token,nativeTitle=null) {
  const native=nativeTitle!==null;
  if(native&&(typeof nativeTitle!=='string'||!nativeTitle.trim()||nativeTitle.length>200))throw Error('请填写核对过的作品名称');
  if(!python)throw Error('本机 Python 环境不可用');
  if(!PLATFORM_ORDER.includes(p)||typeof status!=='string'||!Object.hasOwn(manualLabels,status)||
      typeof token!=='string'||!token||(native?nativeTokens(key)[p]:receipts(key)[p]?.manualToken)!==token)
    throw Error('确认内容或任务已变化，未登记，请重新核对');
  const dir=path.join(jobs,key),file=path.join(dir,'summary.json');
  const item=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')).channels[p]:undefined;
  const snapshot=native?nativeSnapshot(dir,p,item):manualSnapshot(dir,p,item);
  if(snapshot.token!==token)throw Error('回执已变化，请重新核对');
  const code=`import json,sys
from publish_all import confirm_manual,confirm_native
try:
    call=confirm_native if sys.argv[6] else confirm_manual
    args=dict(title=sys.argv[6]) if sys.argv[6] else {}
    print(json.dumps(call(sys.argv[1],sys.argv[2],sys.argv[3],
          expected_summary=sys.argv[4],expected_receipt=sys.argv[5],**args)))
except (ValueError,RuntimeError,OSError) as e:
    print(json.dumps({"error":str(e)}))`;
  const {stdout}=await promisify(execFile)(python,['-B','-c',code,key,p,status,snapshot.summary,snapshot.receipt,nativeTitle||''],
    {env,cwd:runtime,timeout:12000});
  const result=JSON.parse(stdout);
  if(result.error)throw Error(result.error);
  const saved=receipts(key)[p];
  if(saved?.manualStatus!==status||!saved.protected)throw Error('无法核对本地确认记录，勿重新上传');
  return saved;
}

export async function archiveJob(key,platforms,summary) {
  if(!python)throw Error('本机 Python 环境不可用，未清空记录');
  const code=`import json,sys
from publish_all import reset_job
try:
    print(json.dumps(reset_job(sys.argv[1],json.loads(sys.argv[2]),expected_summary=sys.argv[3])))
except (ValueError,RuntimeError,OSError) as e:
    print(json.dumps({"error":str(e)}))`;
  const {stdout}=await promisify(execFile)(python,['-B','-c',code,key,JSON.stringify(platforms),summary],
    {env,cwd:runtime});
  const result=JSON.parse(stdout);
  if(result.error)throw Error(result.error);
  return result;
}

// Only signal a process group created by launch() for this exact task.
// Python execs from publish.sh and its per-platform workers inherit this group.
export async function stopWorker(control) {
  control.cancelled=true;
  if(!control.child)return; // waiting for the browser anchor, no process yet
  const pid=control.child.pid;
  if(!Number.isSafeInteger(pid)||pid<=1)throw Error('未能识别当前任务，未清空');
  const signal=sig=>{
    try{process.kill(-pid,sig);return true;}
    catch(e){if(e.code==='ESRCH')return false;throw e;}
  };
  if(signal('SIGTERM')){
    for(let i=0;i<80&&signal(0);i++){
      if(i===40)signal('SIGKILL');
      await wait(50);
    }
    if(signal(0))throw Error('任务还未完全停止，已保留记录，请稍后再试');
  }
  await control.finished;
}
export function buildPayload(info,body){
  const {mode,targets}=body;
  if(!['dry','prepare','publish','mixed'].includes(mode)||!targets||!Object.keys(targets).length)throw Error('请选择操作和平台');
  if(!info.video||!info.sha256)throw Error('请先选择视频');
  const payload={video:info.video,sha256:info.sha256,mode,targets:{}};
  const prior=receipts(info.sha256);
  const ai=info.aiGenerated===true||body.aiGenerated===true||Object.values(targets).some(f=>
    f?.aiGenerated===true||f?.extra?.declaration==='含AI生成内容'||
    /(?:本(?:视频|片|作品)|内容)(?:为|由|系|是)?\s*AI\s*生成/i.test(f?.desc||''));
  if(ai&&body.retryToken)throw Error('AI 稿不能沿用原创任务的重试凭据，请核对原稿');
  for(const p of Object.keys(targets)){
    if(!PLATFORM_ORDER.includes(p))throw Error('未知平台');
    const rule=PLATFORM_RULES[p], form=targets[p];
    const fail=msg=>{throw Error(rule.name+' · '+msg);};
    const action=mode==='mixed'?form.action:mode;
    if((mode==='mixed'&&!['prepare','publish'].includes(action))||
       (Object.hasOwn(form,'action')&&form.action!==action))fail('平台操作缺失或冲突，请重新选择');
    if(mode!=='dry'&&prior[p]&&prior[p].state!=='not_submitted'){
      if(p!=='tencent'||!prior[p].retryToken||body.retryToken!==prior[p].retryToken||
         Object.keys(targets).length!==1)fail('该原片已有记录，请先单独核对，禁止重复提交');
      if(form.title!==prior[p].title)fail('请保留原稿标题');
      payload.retryToken=body.retryToken;
    }else if(body.retryToken)fail('原回执已变化，请刷新后核对');
    const {title,desc,tags,cover,landscape,extra={}}=form;
    if(form.copyFile&&!info.copies?.some(c=>c.file===form.copyFile&&c.platforms.includes(p)))fail('请选择本平台可用的文案');
    if(ai&&(extra.originalChoice&&extra.originalChoice!=='ask'||extra.autoOriginal||extra.requireOriginal||
      form.autoOriginal||form.requireOriginal||form.directIfOffered))fail('AI 生成稿不能启用原创声明');
    if(p==='bilibili'){
      if(typeof title!=='string'||!/[^\p{White_Space}\p{Cf}]/u.test(title)||[...title].length>rule.titleMax||/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(title))
        fail('标题需 1 至 15 字符，不能含换行或控制字符');
    }else if(typeof title!=='string'||!/^[\p{L}\p{N} ]+$/u.test(title)||[...title.trim()].length<rule.titleMin||[...title].length>rule.titleMax)fail('标题需'+rule.titleMin+'至'+rule.titleMax+'字，仅限文字、数字和空格');
    if(typeof desc!=='string'||desc.length>rule.descMax||/[#＃]\S/.test(desc))fail('请检查正文长度，话题填入单独的输入框');
    if(ai&&info.isPackage&&!desc.trim())fail('请补充 AI 生成内容说明或本平台正文');
    if(!Array.isArray(tags)||tags.length>rule.tagsMax||new Set(tags).size!==tags.length||tags.some(t=>typeof t!=='string'||!/^[\p{L}\p{N}]+$/u.test(t)))fail('话题最多'+rule.tagsMax+'个，不重复，仅限文字和数字');
    if(!rule.cover.optional&&!cover&&(p!=='bilibili'||action==='publish'))fail('请选择'+rule.cover.label+'封面');
    for(const [image,wide] of [[cover,p==='bilibili'],[landscape,true]])if(image){
      const c=info.covers.find(c=>c.file===image);
      if(!c)fail('封面已变更，请重新识别');
      if(c.w&&c.h&&Math.abs(wide?c.w*3-c.h*4:c.w*4-c.h*3)>4)fail(wide?'需要 4:3 横封面':'需要 3:4 竖封面');
    }
    const record={title:title.trim(),desc:desc.trim(),tags};
    if(mode==='mixed')record.action=action;
    if(ai)record.aiGenerated=true;
    if(p==='bilibili'){
      const categoryName=extra.categoryName?.trim?.()||'';
      if(extra.categoryName!=null&&(typeof extra.categoryName!=='string'||/[\p{Cc}\p{Cf}]/u.test(extra.categoryName)))fail('请核对分区名称');
      if(categoryName&&(!/\p{L}/u.test(categoryName)||[...categoryName].length>40||extra.tid!=null))fail('请填写唯一的分区名称');
      if(extra.tid!=null&&!/^[1-9]\d*$/.test(extra.tid))fail('请核对旧版分区号');
      if(action==='publish'&&!categoryName&&!extra.tid)fail('请填写分区名称，或仅填表后在原页核对分区');
      if(ai&&extra.declaration&&extra.declaration!=='含AI生成内容')fail('请核对 AI 生成声明');
      const declaration=ai?'含AI生成内容':extra.declaration;
      if(!declaration && mode!=='dry')fail('请先选择创作声明');
      Object.assign(record,{landscape:cover||null,...(categoryName?{categoryName}:extra.tid?{tid:extra.tid}:{}),declaration});
    }else record.portrait=cover;
    if(p==='tencent'){
      const choice=ai?'ask':extra.originalChoice??'ask';
      if(!['auto','ask','direct'].includes(choice))fail('请核对原创声明方式');
      record.autoOriginal=action!=='prepare' && choice==='auto';
      record.directIfOffered=action!=='prepare' && choice==='direct';
    }
    if(p==='douyin'){
      record.landscape=landscape;
      if(extra.mount==='location'||extra.location||extra.locationAddress||extra.firstResult){
        if(typeof extra.location!=='string'||!extra.location.trim())fail('请填写位置名称');
        if(extra.mount==='product'||extra.productId)fail('位置和团购不能同时挂载');
        record.location=extra.location.trim();
      }
      for(const k of ['productId','productPrice','productStores','productSearch','promotionTitle']){
        if(extra[k])record[k]=extra[k];
      }
    }
    payload.targets[p]=record;
  }
  return payload;
}

export function launch(payload,progress,anchor,control){
  const childEnv=anchor?{...env,SAU_OPENCLI_PROFILE:anchor.contextId,MC_PUBLISHER_TAB:JSON.stringify(anchor)}:env;
  return new Promise((resolve,reject)=>{
    const child=spawn('/bin/bash',[script,'all',payload.mode==='review'?'--desktop-review':'--desktop-json'],
      {env:childEnv,cwd:root,stdio:'pipe',detached:!!control});
    if(control)control.child=child;
    let out='',err='';
    child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
    child.stdout.on('data',s=>{out+=s;});
    child.stderr.on('data',s=>{
      err=(err+s).slice(-2500);
      for(const line of s.split('\n'))if(/^(抖音|视频号|B站|快手) · /.test(line))progress(line);
    });
    child.on('error',reject);
    child.stdin.on('error',()=>{});
    child.stdin.end(JSON.stringify(payload));
    child.on('close',code=>{
      try{
        const result=JSON.parse(out);
        if(payload.mode==='review'&&(code!==0||result.mode!=='review'))throw Error('视频号查重未完成');
        if(result.conflicts?.length)throw Error(result.detail);
        if(payload.mode==='dry'&&result.mode!=='offline')throw Error('离线校验无有效结果');
        if(payload.mode==='dry'&&Array.isArray(result.warnings))for(const warning of result.warnings)progress(warning);
        resolve({passed:code===0,mode:result.mode||payload.mode});
      }catch(e){
        reject(e instanceof SyntaxError?Error(err.trim().slice(-440)||'执行中断，请核实原回执'):e);
      }
    });
  });
}
export function parseLogin(s){
  const value=String(s).trim().split(/\r?\n/).at(-1);
  return ['valid','invalid'].includes(value)?value:'error';
}
