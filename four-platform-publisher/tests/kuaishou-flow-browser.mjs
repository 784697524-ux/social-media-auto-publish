import {replayReceipt} from './receipt-replay.mjs';
// Standalone Playwright shell, synthetic bytes and intercepted .invalid document only.
// No Chrome profile, platform visit, external service or platform response.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {buildEvaluateExpression} from '../vendor/opencli/dist/src/browser/utils.js';
import {runKuaishou} from '../runtime/uploader/opencli_backend/kuaishou_bridge.mjs';
import {bindNeighbor} from '../runtime/uploader/opencli_backend/adjacent_tab.mjs';

const wait=async()=>{};
const tab={id:33,windowId:7,active:true,url:'https://offline.invalid/'};
let n=0,bindCount=0;
const bind=async()=>{bindCount++;return {identity:{tabId:33}};};
const get=async()=>++n<132?{...tab,pendingUrl:tab.url}:tab;
const mock={session:'fixture',tabs:async()=>[{page:1}],setActivePage:()=>{}};
await assert.rejects(bindNeighbor(get,bind,mock,tab,{pause:wait}),/未能加载/);
assert.equal(bindCount,0);
n=0;
await bindNeighbor(get,bind,mock,tab,{attempts:300,pause:wait});
assert.equal(bindCount,1);
console.log('PASS 模拟慢导航，原等待超时，延长后只绑定一次');
const {chromium}=createRequire(import.meta.url)(process.env.MC_PLAYWRIGHT||'playwright');
const browser=await chromium.launch({headless:true,args:['--disable-background-networking']});
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ks-flow-'));
const file=path.join(dir,'离线 测试.mp4');
const thumbnail=path.join(dir,'封面.png');
const payload=Buffer.alloc(501001,23);
fs.writeFileSync(file,payload);
fs.writeFileSync(thumbnail,Buffer.from('opaque image fixture'));
const args={file,title:'老板先别点 这18万上周刚付过',desc:'测试短剧，金额为剧情设定。',tags:[],aiGenerated:true};
const forbidden=[];
let oldCalls=0;
try{
 const ctx=await browser.newContext({offline:true,serviceWorkers:'block'});
 const url='https://offline.invalid/';
 await ctx.route('**/*',route=>{
   if(route.request().url()===url)return route.fulfill({contentType:'text/html',body:'<!doctype html><body></body>'});
   forbidden.push(route.request().url());return route.abort();
 });
 const doc=await ctx.newPage();
 await doc.goto(url);
 const evaluate=(fn,...values)=>doc.evaluate(src=>{
    if(document.URL!=='https://offline.invalid/')throw Error('Offline page required');
    return Function('location','return ('+src+')')(window.testOrigin);
 },buildEvaluateExpression(fn,values));
 const page={
   evaluate:(fn,...v)=>String(fn).includes('document.visibilityState')?Promise.resolve(true):evaluate(fn,...v),evaluateOnce:evaluate,click:sel=>doc.locator(sel).click({timeout:1800}),
   insertText:text=>doc.keyboard.insertText(text),
   setFileInput:async()=>{oldCalls++;throw Error('{"code":-32000,"message":"Not allowed"}');}
 };
 async function setup(kind){
   await doc.evaluate(kind=>{
    const origin='https://cp.kuaishou.com';
    window.testOrigin={origin,href:origin+'/article/publish/video'};
    const log=window.audit={uploads:0,covers:0,clicks:0,ai:0};
    document.body.innerHTML='<input type=file accept="image/png"><input id="video" type=file accept="video/*,.mp4">';
    const video=document.getElementById('video');
    if(kind==='multiple')video.after(video.cloneNode());
    if(kind==='edit')window.testOrigin.href+='?draftId=prior';
    if(kind==='empty-draft')video.insertAdjacentHTML('beforebegin','<span>重新上传</span>');
    if(kind==='draft')video.insertAdjacentHTML('beforebegin','<div id="work-description-edit">保留旧稿</div>');
    if(kind==='occupied'){
      const dt=new DataTransfer();dt.items.add(new File(['original'],'old.mp4'));
      video.files=dt.files;
    }
    window.fetch=async()=>new Response(JSON.stringify({result:kind==='rejected'?2:1,data:{photoId:'test-id',secret:'ignore'}}),{status:200});
    video.onchange=()=>{
      log.uploads++;
      log.size=video.files[0].size;
      video.value='';video.remove();
      if(kind==='no-editor')return;
      document.body.insertAdjacentHTML('beforeend','<div id="work-description-edit" style="min-height:35px;white-space:pre-wrap" contenteditable="true"></div>'+
        '<div class="cover-full-editor">设置封面</div><div class="_default-cover_"><img></div>'+
        '<div class="ant-form-item"><label>作者声明</label><div class="ant-select"><div class="ant-select-selector"><input aria-expanded="false" aria-controls="ks-list"><span class="ant-select-selection-item">请选择</span></div></div></div>'+
        '<div hidden class="ant-select-dropdown"><div role="listbox" id="ks-list" hidden></div><div class="ant-select-item-option">内容为AI生成</div></div>'+
        '<button id="submit">发布</button>');
      const q=sel=>document.querySelector(sel);
      if(kind!=='unproven')document.body.insertAdjacentHTML('beforeend','<span>上传完成</span>');
      if(kind==='uploading'||kind==='failed')document.body.insertAdjacentHTML('beforeend','<span>'+(kind==='failed'?'视频上传失败':'正在上传视频 75%')+'</span>');
      if(kind==='identity')document.body.insertAdjacentHTML('beforeend','<iframe srcdoc=" " src="/pc/identity/qrcode"></iframe>');
      if(kind==='no-ai')q('.ant-form-item').remove();
      else{
        q('.ant-select-selector').onmousedown=()=>{
          q('.ant-select-dropdown').hidden=false;q('.ant-select input').setAttribute('aria-expanded','true');
        };
        q('.ant-select-item-option').onclick=()=>{
          log.ai++;
          if(kind!=='lost-selection')q('.ant-select-selection-item').innerText='内容为AI生成';
          q('.ant-select-dropdown').hidden=true;q('.ant-select input').setAttribute('aria-expanded','false');
          if(kind==='drift')q('#work-description-edit').innerText='错误标题';
        };
      }
      q('.cover-full-editor').onclick=()=>{
        const dlg=document.createElement('div');dlg.className='ant-modal';dlg.setAttribute('role','document');
        dlg.innerHTML='<div>封面截取</div><button>上传封面</button><button id="ratio">3:4</button><button id="confirm">确认</button>';
        document.body.append(dlg);
        dlg.querySelector('button').onclick=()=>{
          const input=document.createElement('input');input.type='file';input.accept='image/png';
          input.onchange=()=>{
            log.covers++;
            const canvas=document.createElement('canvas');canvas.width=kind==='wrong-cover'?600:300;canvas.height=400;
            dlg.append(canvas);
            q('#ratio').onclick=()=>log.ratio=true;
            q('#confirm').onclick=()=>{q('._default-cover_ img').src=canvas.toDataURL();dlg.remove();};
          };
          dlg.append(input);
        };
      };
      q('#submit').onclick=()=>{
        log.clicks++;
        const submit=()=>window.fetch('/rest/cp/video/pc/isolation/submit?redact=1',{method:'POST'});
        if(kind==='modal'){
          const dlg=document.createElement('div');dlg.className='ant-modal-confirm-centered';
          dlg.innerHTML='确定发布<button class="ant-btn-primary">确认发布</button>';
          dlg.querySelector('button').onclick=()=>{log.confirmed=true;submit();dlg.remove();};
          document.body.append(dlg);return;
        }
        if(kind==='noise'){
          window.fetch('/video/pc/submit',{method:'GET'});
          window.fetch('https://other.invalid/video/pc/submit',{method:'POST'});
          window.fetch('/rest/cp/video/pc/submit-extra',{method:'POST'});return;
        }
        if(kind==='no-ack')return;
        submit();
        if(kind==='duplicate')submit();
      };
    };
   },kind);
 }
 const audit=()=>doc.evaluate(()=>window.audit);
 if(process.env.MC_TEST_LEGACY){
   const legacy=await import(pathToFileURL(path.join(process.env.MC_TEST_LEGACY,'runtime/uploader/opencli_backend/kuaishou_bridge.mjs')));
   await setup('normal');
   const original=await legacy.runKuaishou(page,args,wait);
   assert.deepEqual(original,{ok:false,err:'exception',submitted:false,detail:'{"code":-32000,"message":"Not allowed"}',fields:undefined});
   assert.equal((await audit()).uploads,0);
   assert.equal(oldCalls,1);
   console.log('PASS 2.5.0 在模拟原生选择拒绝时复现相同回执，未触发 change。历史回执未记调用栈');
 }
 const before=oldCalls;
 const run=async(kind,patch={},io=page)=>{
   await setup(kind);
   const result=await runKuaishou(io,{...args,...patch},wait);
   const events=await audit();
   assert.equal(oldCalls,before);
   assert.equal(await doc.evaluate(()=>Object.keys(window).some(k=>k.startsWith('sau-ks-')||k==='__sauWitness')),false);
   assert.ok(events.clicks<=1);
   assert.ok(events.uploads<=1);
   console.log(kind,result.stage,result.err||'ok',events.uploads,events.clicks,result.detail||'');
   return {result,events};
 };
 for(const kind of ['multiple','draft','occupied','edit','empty-draft']){
   const {result,events}=await run(kind);
   assert.equal(result.upload_attempted,false);
   assert.equal(events.uploads,0);
   assert.equal(result.submitted,false);
   if(kind!=='multiple')assert.equal(result.confirmation_required,true);
 }
 const corrupt=await run('corrupt',{}, {...page,evaluate:(fn,v)=>evaluate(fn,v?.b64?{...v,b64:'AAAA'+v.b64.slice(4)}:v)});
 assert.equal(corrupt.result.stage,'file_verify');assert.equal(corrupt.events.uploads,0);
 const lost=await run('lost-change',{}, {...page,evaluateOnce:async code=>{
   const r=await evaluate(code);if(code.includes('state.dispatched=true'))throw Error('response lost');return r;
 }});
 assert.equal(lost.result.upload_attempted,true);assert.equal(lost.events.uploads,1);assert.equal(lost.events.clicks,0);
 for(const kind of ['failed','uploading','identity','no-editor','unproven','no-ai','lost-selection','drift']){
   const {result,events}=await run(kind);
   assert.equal(result.ok,false);
   assert.equal(result.upload_attempted,true);
   assert.equal(result.submitted,false);
   assert.equal(events.clicks,0);
   if(kind==='identity')assert.equal(result.identity_required,true);
   if(['no-ai','lost-selection'].includes(kind)){
     assert.equal(result.err,'ai_declaration_unverified');
     assert.equal(result.ai_step,kind==='no-ai'?'locate':'readback');
     assert.equal(result.ai_trace.at(-1),result.ai_step);
     assert.equal(events.ai,kind==='no-ai'?0:1);
     await replayReceipt('kuaishou',result,'confirmation_required');
   }
 }
 const wrong=await run('wrong-cover',{thumbnail});
 assert.equal(wrong.result.stage,'cover');assert.equal(wrong.events.clicks,0);assert.equal(wrong.result.ok,false);
 const {result:prepared,events}=await run('prepare',{prepareOnly:true,thumbnail,tags:['企业AI转型','AI落地','财务风控']});
 await replayReceipt('kuaishou',prepared,'prepared');
 await replayReceipt('kuaishou',lost.result,'confirmation_required');
 await replayReceipt('kuaishou',corrupt.result,'not_submitted');
 assert.equal(prepared.prepared_only,true);
 assert.equal(prepared.fields.cover.verified,true);
 assert.equal(prepared.fields.ai_declared,true);
 assert.deepEqual(events,{uploads:1,covers:1,clicks:0,ai:1,size:payload.length,ratio:true});
 for(const kind of ['noise','duplicate','no-ack','rejected']){
   const {result,events}=await run(kind);
   assert.equal(events.clicks,1);
   assert.equal(result.ok,false);
   assert.equal(result.submitted,null);
   if(kind==='no-ack')await replayReceipt('kuaishou',result,'uncertain');
   assert.equal(result.err,kind==='rejected'?'platform_rejected':'submission_uncertain');
 }
 for(const kind of ['normal','modal']){
   const {result,events}=await run(kind);
   if(kind==='normal')await replayReceipt('kuaishou',result,'received');
   assert.equal(result.accepted,true);
   assert.equal(result.work_id,'test-id');
   assert.equal(result.published,undefined);
   assert.equal(result.stage,'received');
   assert.equal(result.submission_response.method,'POST');
   assert.equal(JSON.stringify(result).includes('secret'),false);
   assert.equal(events.clicks,1);
   if(kind==='modal')assert.ok(events.confirmed);
 }
 assert.deepEqual(forbidden,[]);
 console.log('PASS 全部使用模拟事件和模拟响应，外部请求为零');
}finally{
 await browser.close();
 fs.rmSync(dir,{recursive:true,force:true});
}
