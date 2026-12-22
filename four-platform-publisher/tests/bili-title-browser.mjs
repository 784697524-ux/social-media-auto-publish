// Standalone offline fixtures. No URL navigation, user profile, OpenCLI session,
// media file, form submission or external request.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {buildEvaluateExpression} from '../vendor/opencli/dist/src/browser/utils.js';
import {fillBilibili,validateFields,verifyBilibiliTitle} from '../runtime/uploader/opencli_backend/media_fields.mjs';
import {submitBiliOnce} from '../runtime/uploader/opencli_backend/bilibili_bridge.mjs';
import {AI_BLOCKED} from '../runtime/uploader/opencli_backend/ai_declaration.mjs';

const original='同一张发票，为什么差点付两次？30秒看懂AI怎么拦单';
const args=title=>({title,tags:[]});
const eighty='单'.repeat(80);
const emoji80='🎬'.repeat(80);
const validate=title=>validateFields(args(title),'bilibili');
for(const title of ['字','？',original.slice(0,15),'字'.repeat(15),'A + B ：“测试”！']){
  assert.doesNotThrow(()=>validate(title));
}
for(const title of [null,9,'','　 ','\u200b','a\nb','a\rb','a\tb','a\0b','a\u0085b','a\u2028b','a\u2029b',
  'a\u202eb','a\u2067b','a\u061cb','a\u200fb','a\ud800b',eighty+'字',emoji80+'字']){
  assert.throws(()=>validate(title),/B站标题/);
  await assert.rejects(fillBilibili({},args(title)),/B站标题/);
  assert.throws(()=>submitBiliOnce({},args(title)),/B站标题/);
}
for(const long of [original,eighty,emoji80,'字'.repeat(16)])assert.throws(()=>validate(long),/15字/);
for(const p of [undefined,'douyin','tencent','kuaishou']){
  assert.throws(()=>validateFields(args(original),p),/标点/);
  assert.throws(()=>validateFields({...args('合法标题'),tags:['一','二','三','四','五','六']},p),/话题/);
}
assert.doesNotThrow(()=>validateFields({...args('稿件标题'),tags:['一','二','三','四','五']},'bilibili'));
assert.throws(()=>validateFields({...args('稿件标题'),tags:['一','二','三','四','五','六']},'bilibili'),/话题/);
assert.throws(()=>validateFields({...args('稿件标题'),desc:'#六',tags:['一','二','三','四','五']},'bilibili'),/话题/);
assert.throws(()=>validateFields({...args('稿件标题'),tags:['一','二','三','四','四']},'bilibili'),/话题/);
console.log('PASS B站原题、中文标点、1/80/81 码点、控制符、平台隔离');

const {chromium}=createRequire(import.meta.url)(process.env.MC_PLAYWRIGHT||'playwright');
const browser=await chromium.launch({headless:true,args:['--disable-background-networking']});
try{
  const ctx=await browser.newContext({offline:true,serviceWorkers:'block'}),requests=[];
  await ctx.route('**/*',r=>{requests.push(r.request().url());return r.abort();});
  const tab=await ctx.newPage();
  const evaluate=(fn,...values)=>tab.evaluate(code=>{
    if(document.URL!=='about:blank')throw Error('仅允许运行离线测试');
    return Function('location','return ('+code+')')(new URL('https://member.bilibili.com/platform/upload/video/frame'));
  },buildEvaluateExpression(fn,values));
  const page={evaluate,evaluateOnce:evaluate};
  const reset=()=>tab.evaluate(()=>{
    document.body.innerHTML='<div class="title-wrap"><input placeholder="请输入稿件标题" value="默认标题"><span id="count"></span></div>'+
      '<div>简介 0/10</div><div class="statement-content"><div class="bcc-select">'+
      '<div class="bcc-select-input-wrap">含AI生成内容</div></div></div>'+
      '<div role="status">上传完成</div><div class="cover"><div class="cover-img" style="width:32px;height:24px;background-image:linear-gradient(red,green)"></div></div>'+
      '<select name="tid"><option value="5">人工智能</option></select><button type="button">立即投稿</button>';
    window.__mcBili={video:'fixture-video',cover:'fixture-cover',preview:getComputedStyle(document.querySelector('.cover-img')).backgroundImage};
    window.field=document.querySelector('input');
    window.events=[];
    field.oninput=()=>events.push(field.value);
    document.querySelector('button').onclick=()=>events.push('模拟点击');
  });
  const events=()=>tab.evaluate(()=>window.events);
  for(const title of [original,eighty,emoji80,'示例：" / \' ？🔥']){
    await reset();
    const filled=await fillBilibili(page,args(title));
    assert.equal(filled.title,title);
    assert.deepEqual(await events(),[title]);
    assert.equal(await tab.evaluate(()=>field.value),title);
    assert.throws(()=>submitBiliOnce(page,{...args(title),prepareOnly:true}),/仅填表/);
    assert.deepEqual(await events(),[title]);
  }
  console.log('PASS 完整原题写入回读和仅填表阻断');
  for(const change of [
    ()=>field.maxLength=15,
    ()=>field.placeholder='请输入稿件标题（最多 15 字）',
    ()=>document.getElementById('count').innerText='0 / 15',
    ()=>field.after(field.cloneNode()),
    ()=>field.readOnly=true,
    ()=>field.parentElement.style.opacity='0',
    ()=>field.hidden=true,
  ]){
    await reset();
    await tab.evaluate(change);
    await assert.rejects(fillBilibili(page,args(original)),/B站/);
    assert.deepEqual(await events(),[]);
  }
  await reset();
  await tab.evaluate(()=>field.maxLength=80);
  assert.equal((await fillBilibili(page,args(eighty))).title,eighty);
  await assert.rejects(fillBilibili(page,args(emoji80)),/UTF-16/);
  assert.deepEqual(await events(),[eighty]);
  console.log('PASS 网页标题框可见、唯一、上限优先且不自动截题');
  for(const change of [
    ()=>field.onchange=()=>field.value=field.value.slice(0,10),
    ()=>field.onchange=()=>queueMicrotask(()=>field.value='被网页改写'),
    ()=>field.onchange=()=>field.setAttribute('aria-invalid','true'),
    ()=>field.onchange=()=>document.getElementById('count').innerText='81/80',
  ]){
    await reset();
    await tab.evaluate(change);
    await assert.rejects(fillBilibili(page,args(original)),/B站/);
    assert.deepEqual(await events(),[original]);
  }
  console.log('PASS 同步截断、异步改写和页面校验失败均停止');
  for(const aiGenerated of [true,false]){
    const original="发票为什么差点付了两次？";
    const draft={...args(original),aiGenerated,file:'fixture.mp4',thumbnail:'fixture.png',categoryName:'人工智能',
      creationDeclaration:aiGenerated?'含AI生成内容':'含虚构演绎内容'};
    const evidence={video:'fixture-video',cover:'fixture-cover',label:draft.creationDeclaration,categoryName:'人工智能',desc:'',tags:[]};
    await reset();
    await tab.evaluate(label=>document.querySelector('.bcc-select-input-wrap').innerText=label,draft.creationDeclaration);
    await fillBilibili(page,draft);
    assert.throws(()=>submitBiliOnce(page,{...draft,file:''},evidence),/证据/);
    assert.throws(()=>submitBiliOnce(page,draft,undefined),/证据/);
    assert.throws(()=>submitBiliOnce(page,draft,{...evidence,cover:null}),/证据/);
    await tab.evaluate(()=>field.value='后续改写');
    await assert.rejects(verifyBilibiliTitle(page,original),/不一致/);
    assert.match((await submitBiliOnce(page,draft,evidence)).titleError,/不一致/);
    await tab.evaluate(title=>{field.value=title;field.maxLength=10;},original);
    assert.match((await submitBiliOnce(page,draft,evidence)).titleError,/限制/);
    assert.deepEqual(await events(),[original]);
    await tab.evaluate(()=>field.maxLength=80);
    if(aiGenerated){
      await tab.evaluate(()=>document.querySelector('.bcc-select-input-wrap').innerText='请选择');
      assert.equal(await submitBiliOnce(page,draft,evidence),AI_BLOCKED);
      assert.deepEqual(await events(),[original]);
      await tab.evaluate(()=>document.querySelector('.bcc-select-input-wrap').innerText='含AI生成内容');
    }
    assert.equal(await submitBiliOnce(page,draft,evidence),true);
    assert.ok((await submitBiliOnce(page,draft,evidence)).issue);
    assert.deepEqual(await events(),[original,'模拟点击']);
  }
  assert.deepEqual(requests,[]);
  console.log('PASS 稿件标题及 AI 标注最终复查，未发出网络请求');
} finally {await browser.close();}
