// Local event log only. Do not persist login state, raw errors, browser output,
// absolute source paths, or signed URLs. A log failure cannot change a post result.
import {validTencentId} from './tencent_records.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {performance} from 'node:perf_hooks';

const name = value => value ? path.basename(String(value)).slice(0,180) : undefined;
const code = value => typeof value==='string' && /^[a-z_]{1,64}$/.test(value) ? value : undefined;
const bool = value => typeof value==='boolean' ? value : undefined;

export function createChannelLog(args, {directory=path.join(os.homedir(),'.local','share','social-publish','logs','tencent'),source='social-publish',simulation=false}={}){
  const start=performance.now(), created=new Date();
  const pad=n=>String(n).padStart(2,'0');
  const prefix=String(created.getFullYear())+pad(created.getMonth()+1)+pad(created.getDate())+'-'+pad(created.getHours())+pad(created.getMinutes())+pad(created.getSeconds());
  const file=path.join(directory,prefix+'-'+randomUUID()+'.json');
  const data={
    schema:'channels-local/1', source, simulation, started_at:created.toISOString(),
    input:{video:name(args.file),ai_generated:args.aiGenerated===true,title:args.shortTitle||args.title,tags:args.tags,
      description_length:Array.from(args.desc||'').length,
      portrait:name(args.thumbnailPortrait||args.thumbnail||args.cover),
      landscape:name(args.thumbnailLandscape),original_required:args.requireOriginal===true,auto_original:args.autoOriginal===true,
      direct_if_offered:args.directIfOffered===true,prepare_only:args.prepareOnly===true},
    status:'running',submitted:null,steps:[]
  };
  let failed=false;
  const save=()=>{
    if(failed)return;
    const tmp=file+'.'+randomUUID()+'.tmp';
    try{
      fs.mkdirSync(directory,{recursive:true,mode:0o700});
      fs.writeFileSync(tmp,JSON.stringify(data,null,2)+'\n',{flag:'wx',mode:0o600});
      fs.renameSync(tmp,file);
    }catch{
      failed=true;
      try{fs.unlinkSync(tmp)}catch{}
      console.error('[视频号] 本次日志无法写入，保留原回执。');
    }
  };
  const elapsed=()=>Math.round(performance.now()-start);
  function step(stage){
    const ms=elapsed(),last=data.steps.at(-1);
    if(last)last.duration_ms=ms-last.start_ms;
    data.steps.push({stage:code(stage)||'unknown',start_ms:ms});
    save();
  }
  function finish(r={}){
    const f=r.fields||{};
    const ok=r.ok===true && !r.err && !r.access_blocked && !r.confirmation_required &&
      f.upload_verified===true && f.fields_verified===true &&
      (!data.input.original_required||f.original_checked===true) &&
      (!data.input.ai_generated || (f.ai_declared===true && ['含AI生成内容','含有AI生成内容'].includes(f.ai_label) &&
        !f.original_checked && !f.original_required && !f.original_source && !f.original_terms_checked && !f.original_confirmed));
    const verified=ok && !data.input.prepare_only && r.submitted===true && r.accepted===true && r.verified_in_list===true &&
      r.stage==='received' && !r.prepared_only &&
      validTencentId(r.object_id);
    const unsubmitted=r.submitted===false && !r.object_id && !r.accepted && !r.published && !r.verified_in_list;
    const ready=ok && unsubmitted && data.input.prepare_only && r.prepared_only===true && r.stage==='ready';
    data.status=verified?'received':ready?'ready':!unsubmitted?'uncertain':
      r.access_blocked?'access_blocked':r.confirmation_required?'confirmation_required':
      r.err==='duplicate_candidate'?'candidate':'not_submitted';
    data.submitted=verified?true:unsubmitted?false:null;
    data.accepted=verified;
    data.upload_attempted=bool(r.upload_attempted);
    data.ai_attempted=bool(r.ai_attempted);
    if(Array.isArray(r.dedup_checks)){
      const count=n=>Number.isSafeInteger(n)&&n>=0?n:undefined;
      data.dedup_checks=r.dedup_checks.slice(0,2).map(c=>({
        stage:code(c.stage),outcome:code(c.outcome),pages:count(c.pages),
        checked:count(c.checked),excluded:count(c.excluded)
      }));
    }
    if(r.ai_step)data.ai_step=code(r.ai_step);
    if(Array.isArray(r.ai_trace))data.ai_trace=r.ai_trace.slice(0,16).map(code).filter(Boolean);
    data.upload_assigned=bool(f.upload_assigned);
    data.upload_verified=bool(f.upload_verified);
    data.fields_verified=bool(f.fields_verified);
    data.verified_in_list=verified;
    data.end_stage=code(r.stage);
    data.error=code(r.err);
    data.access_blocked=bool(r.access_blocked);
    data.confirmation_kind=code(r.confirmation_kind);
    data.ai_declared=bool(f.ai_declared);
    if(f.ai_declared===true && ['含AI生成内容','含有AI生成内容'].includes(f.ai_label))data.ai_label=f.ai_label;
    data.original_checked=bool(f.original_checked);
    data.original_entry=code(f.original_entry);
    data.original_source=code(f.original_source);
    data.original_terms_checked=bool(f.original_terms_checked);
    data.original_confirmed=bool(f.original_confirmed);
    data.covers=(Array.isArray(f.covers)?f.covers:[]).map(c=>({
      ratio:c.ratio,verified:bool(c.preview_verified),
      preview_ratio:c.preview_height?Number((c.preview_width/c.preview_height).toFixed(4)):undefined
    }));
    if(verified)data.object_id=r.object_id.split(/[?#]/)[0];
    const ms=elapsed(),last=data.steps.at(-1);
    if(last)last.duration_ms=ms-last.start_ms;
    data.duration_ms=ms;
    data.finished_at=new Date().toISOString();
    save();
    return failed?undefined:file;
  }
  step('init');
  return {step,finish,file};
}
