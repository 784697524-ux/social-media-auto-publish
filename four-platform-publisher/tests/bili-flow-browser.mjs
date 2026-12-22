import {replayReceipt} from './receipt-replay.mjs';
// Real Bilibili bridge, fake editor, no user browser, session or platform.
// MC_PLAYWRIGHT may point to a local install. No page navigation or network.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {buildEvaluateExpression} from '../vendor/opencli/dist/src/browser/utils.js';
import {runBilibili} from '../runtime/uploader/opencli_backend/bilibili_bridge.mjs';

const {chromium}=createRequire(import.meta.url)(process.env.MC_PLAYWRIGHT||'playwright');
const browser=await chromium.launch({headless:true,args:['--disable-background-networking']});
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bili-offline-'));
const title='同一张发票为何差点付两次';
const desc='AI 生成情景短剧。\n金额和单据为剧情设定，非真实案例。';
const bvid='BV1xx411c7mD';
const args={file:path.join(dir,'offline.mp4'),thumbnail:path.join(dir,'cover.png'),
  title,desc,tags:['企业AI转型','财务风控'],tid:249,aiGenerated:true,creationDeclaration:'含AI生成内容'};
const log=[],wait=async()=>{};
try{
  const ctx=await browser.newContext({offline:true,serviceWorkers:'block'});
  await ctx.route('**/*',r=>{log.push(r.request().url());return r.abort();});
  const tab=await ctx.newPage();
  await tab.exposeFunction('digestFixture',bytes=>[...createHash('sha256').update(Buffer.from(bytes)).digest()]);
  fs.writeFileSync(args.file,Buffer.alloc(65538,5));
  const png=await tab.evaluate(()=>{
    const c=document.createElement('canvas');
    c.width=640;c.height=480;
    return c.toDataURL().split(',')[1];
  });
  fs.writeFileSync(args.thumbnail,Buffer.from(png,'base64'));
  const evaluate=(fn,...values)=>tab.evaluate(code=>{
    if(document.URL!=='about:blank')throw Error('Only the offline blank tab is allowed');
    const crypto={subtle:{digest:async(_,buf)=>Uint8Array.from(await window.digestFixture(Array.from(new Uint8Array(buf)))).buffer}};
    return Function('location','fetch','crypto','return ('+code+')')(window.editorUrl,window.readFixture,crypto);
  },buildEvaluateExpression(fn,values));
  const page={evaluate,evaluateOnce:evaluate,click:selector=>tab.click(selector,{timeout:1300}),pressKey:k=>tab.keyboard.press(k)};
  const events=()=>tab.evaluate(()=>window.seen);
  async function setup(kind){
    await tab.evaluate(({kind,title,bvid,desc,tags})=>{
      delete window.__mcBili;
      document.body.innerHTML=`
        <input type=file accept="image/jpeg,image/png" id=unrelated>
        <div class=upload-wrp><div class=bcc-upload-wrapper>
          <input type=file hidden accept="video/mp4, .MP4" id=video>上传视频</div>
          <div id=progress role=status></div>
        </div>
        <div id=form hidden>
          <div class=title-wrap><input placeholder="请输入稿件标题" maxlength=80></div>
          <div id=quill><div contenteditable=true class=ql-editor>旧简介</div></div>
          <div id=tag-container><input placeholder="按Enter确认"></div>
          <div class=cover><button class=cover-img>添加封面</button></div>
          <div class=cover-editor-panel hidden>
            <div class=cover-editor-panel-select><div class=cover-upload>选择封面
              <input hidden type=file accept="image/jpeg,image/png" id=picture></div></div>
            <canvas hidden width=640 height=480></canvas>
            <button id=ratio>4:3</button><button>3:4</button>
            <button id=finish>完成</button>
          </div>
          <button id=decoy>完成</button>
          <input name=tid type=hidden value=249>
          <div class=statement-content><div class=bcc-select>
            <div class=bcc-select-input-wrap>请选择</div>
            <div class=bcc-option hidden><span>含AI生成内容</span></div>
          </div></div>
          <button id=post>立即投稿</button>
        </div>`;
      const $=s=>document.querySelector(s);
      window.editorUrl=new URL('https://member.bilibili.com/platform/upload/video/frame');
      const seen=window.seen={actions:[],reads:0};
      $('#unrelated').onchange=()=>seen.actions.push('wrong-input');
      $('#decoy').onclick=()=>seen.actions.push('wrong-finish');
      const tag=(name)=>{
        const box=document.createElement('div');
        box.className='label-item-v2-container';
        box.innerHTML='<p class=label-item-v2-content></p><button class=close>删除</button>';
        box.querySelector('p').innerText=name;
        box.querySelector('button').onclick=()=>box.remove();
        $('#tag-container').append(box);
      };
      const tagInput=$('#tag-container input');
      tagInput.onkeydown=e=>{if(e.key==='Enter'){tag(tagInput.value);tagInput.value='';}};
      if(kind==='prepare')tag('旧标签');
      else tags.forEach(tag);
      $('#quill').__quill={setText:s=>{$('.ql-editor').innerText=s;},getText:()=>$('.ql-editor').innerText+'\n'};
      if(kind==='textarea')$('#quill').outerHTML='<textarea placeholder="请输入简介"></textarea>';
      $('#video').onchange=e=>{
        seen.actions.push('upload');
        seen.bytes=e.target.files[0].size;
        if(kind==='failed'){$('#progress').innerText='上传失败';return;}
        if(kind==='stalled')return;
        $('#progress').innerText='上传完成';
        $('#form').hidden=false;
        $('.title-wrap input').value='原文件名';
      };
      $('.cover-img').onclick=()=>{$('.cover-editor-panel').hidden=false;};
      $('#picture').onchange=e=>{
        seen.actions.push('cover');
        seen.cover=e.target.files[0].name;
        $('canvas').hidden=false;
      };
      $('#ratio').onclick=e=>{e.target.classList.add('active');seen.actions.push('4:3');};
      $('#finish').onclick=()=>{
        $('.cover-editor-panel').hidden=true;
        if(kind!=='stale-cover')$('.cover-img').style.backgroundImage='linear-gradient(red,green)';
        seen.actions.push('finish');
      };
      $('.bcc-select-input-wrap').onclick=()=>{$('.bcc-option').hidden=false;};
      $('.bcc-option').onclick=()=>{
        $('.bcc-option').hidden=true;
        if(kind==='hidden-input')$('.bcc-select-input-wrap').innerHTML='<input type="hidden" value="old"><span>含AI生成内容</span>';
        else $('.bcc-select-input-wrap').innerText=$('.bcc-option span').innerText;
        seen.actions.push('declaration');
      };
      if(kind==='no-ai')$('.bcc-option span').innerText='内容无需标注';
      if(kind==='plain')$('.bcc-option span').innerText='含虚构演绎内容';
      if(kind==='draft')$('#form').hidden=false,$('.title-wrap input').value='别人的旧稿';
      if(kind==='history')document.body.insertAdjacentHTML('beforeend','<h2>投稿成功！</h2>');
      if(kind==='body-draft')$('#form').hidden=false;
      if(kind==='double')$('#video').after($('#video').cloneNode());
      if(kind==='no-tid')$('input[name=tid]').remove();
      if(kind==='wrong-tid')$('input[name=tid]').value='88';
      // Simulate unrelated historical drafts. No editor may resume or clear one.
      document.body.insertAdjacentHTML('beforeend','<aside class="draft-list">26 个未提交视频'+
        Array.from({length:26},(_,i)=>'<button>旧稿 '+i+'</button>').join('')+'</aside>');
      $('.draft-list').onclick=()=>seen.actions.push('draft-action');
      if(kind==='draft-modal')document.body.insertAdjacentHTML('beforeend','<div role=dialog>恢复草稿</div>');
      const type=html=>$('#post').insertAdjacentHTML('beforebegin','<div class=type-content>分区'+html+'</div>');
      if(kind.startsWith('category-')){
        const choice=kind==='category-preselected'?'人工智能':'其他分区';
        type('<div class=bcc-select><div class=bcc-select-input-wrap role=combobox aria-expanded=false aria-controls=portal>'+
            '<span class=selected-label>'+choice+'</span></div></div>');
        // A menu in a body portal, including a disabled copy and unrelated recommendations.
        document.body.insertAdjacentHTML('beforeend','<div role=listbox hidden id=portal><div role=option>其他分区</div>'+
          '<div role=option hidden>人工智能</div><div role=option id=target>人工智能</div></div>'+
          '<div class=recommend><div role=option>人工智能</div></div>');
        const field=$('.type-content [role=combobox]');
        field.onclick=()=>{
          seen.actions.push('expand');
          field.setAttribute('aria-expanded','true');
          $('#portal').hidden=false;
        };
        $('#portal').onclick=e=>{
          if(e.target.id!=='target'){seen.actions.push('wrong-category');return;}
          seen.actions.push('selected');
          if(kind==='category-open')return;
          field.setAttribute('aria-expanded','false');
          $('#portal').hidden=true;
          if(kind==='category-fake')return;
          field.innerHTML='<span class=selected-label>人工智能</span>';
          if(kind==='category-reset')queueMicrotask(()=>{field.innerText='其他分区';});
          if(kind==='category-rewrite-ai')$('.statement-content .bcc-select-input-wrap').innerText='内容无需标注';
        };
        if(kind==='category-unknown')$('#target').innerText='人工智能应用';
        if(kind==='category-duplicated')$('#target').after($('#target').cloneNode(true));
        if(kind==='category-disabled')$('#target').setAttribute('aria-disabled','true');
        if(kind==='category-unlinked')field.removeAttribute('aria-controls');
        if(kind==='category-many')$('.type-content').after($('.type-content').cloneNode(true));
        if(kind==='category-placeholder')field.innerHTML='<span class=placeholder>人工智能</span>',$('#target').remove();
        if(kind==='category-search')field.innerHTML='<input value="人工智能">';
      }
      if(kind==='native-category'){
        $('#post').insertAdjacentHTML('beforebegin','<select name=tid><option value="32">其他</option>'+
          '<option value="999">人工智能</option></select>');
        $('select[name=tid]').onchange=()=>seen.actions.push('selected');
      }
      // A spy, not a form. Even the synthetic submit button only records a
      // click and sets up DOM + list evidence for the next read.
      $('#post').click=()=>{
        seen.actions.push('post');
        if(kind==='lost')throw Error('click acknowledgement lost');
        $('#form').hidden=true;
        if(kind==='heat')document.body.insertAdjacentHTML('beforeend','<button>立即加热</button>');
        else if(kind==='confirmation')document.body.insertAdjacentHTML('beforeend','<div role=dialog>请添加创作声明</div>');
        else {
          const ref=kind==='wrong-id'?'BV111411c7mD':bvid;
          document.body.insertAdjacentHTML('beforeend','<div class=success>稿件投递成功！ <a href="https://www.bilibili.com/video/'+ref+'">查看稿件</a></div>');
        }
      };
      window.readFixture=async(url,opts)=>{
        if(!url.startsWith('/x/web/archives?')||opts.method||opts.credentials!=='same-origin')throw Error('Unexpected offline read');
        seen.reads++;
        if(seen.reads===2){
          if(kind==='category-late')$('.type-content .selected-label').innerText='其他分区';
          if(kind==='changed-video')$('#video').dispatchEvent(new Event('change',{bubbles:true}));
          if(kind==='changed-cover')$('.cover-img').style.backgroundImage='none';
          if(kind==='changed-desc')$('.ql-editor').innerText=desc+'偷偷改写';
          if(kind==='changed-tags')$('.label-item-v2-content').innerText='不同话题';
          if(kind==='changed-title')$('.title-wrap input').value='不同标题';
          if(kind==='changed-ai')$('.bcc-select-input-wrap').innerText='请选择';
          if(kind==='disabled')$('#post').disabled=true;
        }
        const newPost=(name=title,id=bvid)=>({Archive:{title:name,bvid:id,state_desc:kind==='reject'?'审核未通过':'审核中'}});
        let posts=[];
        if(seen.actions.includes('post')){
          if(kind!=='missing')posts=[newPost()];
          if(kind==='multiple')posts.push(newPost(title,'BV111411c7mD'));
          if(kind==='bad-id')posts=[newPost(title,'wrong')];
        }else if(kind==='duplicate'||kind==='late'&&seen.reads===2)posts=[newPost()];
        else if(kind==='reused')posts=[newPost('旧稿标题')];
        return {ok:true,json:async()=>({code:kind==='denied'?-1:0,data:{arc_audits:posts}})};
      };
    },{kind,title,bvid,desc,tags:kind==='prepare'?[]:args.tags});
  }
  async function run(kind,patch={},bridge=page){
    await setup(kind);
    const r=await runBilibili(bridge,{...args,...patch},wait);
    const audit=await events();
    assert.equal(audit.actions.includes('wrong-finish'),false);
    assert.equal(audit.actions.includes('wrong-input'),false);
    assert.equal(audit.actions.includes('wrong-category'),false);
    assert.equal(audit.actions.includes('draft-action'),false);
    assert.equal(await tab.locator('.draft-list button').count(),26);
    assert.ok(audit.actions.filter(s=>s==='post').length<=1);
    assert.equal(r.published,undefined);
    return {r,audit};
  }
  {
    const {r,audit}=await run('prepare',{prepareOnly:true});
    assert.equal(r.ok,true,JSON.stringify(r));
    assert.equal(r.stage,'ready');
    assert.equal(r.prepared_only,true);
    await replayReceipt('bilibili',r,'prepared',png);
    assert.equal(r.submitted,false);
    assert.equal(r.fields.title,title);
    assert.deepEqual(r.fields.tags,args.tags);
    assert.equal(r.fields.body_verified,true);
    assert.equal(r.fields.cover.verified,true);
    assert.equal(r.fields.ai_declared,true);
    assert.equal(r.fields.tid_verified,true);
    assert.deepEqual(audit.actions,['upload','cover','4:3','finish','declaration']);
    assert.equal(audit.bytes,65538);
    assert.equal(audit.cover,'cover.png');
    assert.deepEqual(await tab.evaluate(()=>Object.keys(window).filter(k=>k.startsWith('__mcBiliFile_'))),[]);
    const resumed=await runBilibili(page,{...args,resume:true},wait);
    assert.equal(resumed.accepted,true,JSON.stringify(resumed));
    assert.deepEqual((await events()).actions,[...audit.actions,'post']);
    const twice=await runBilibili(page,{...args,resume:true},wait);
    assert.equal(twice.ok,false);
    assert.deepEqual((await events()).actions,[...audit.actions,'post']);
  }
  console.log('PASS B站多块传递、上传、标题与简介、话题替换、4:3、AI、准备后原页继续、仅一次提交');
  for(const kind of ['ok','textarea','plain','hidden-input']){
    const {r,audit}=await run(kind,kind==='plain'?{aiGenerated:false,creationDeclaration:'含虚构演绎内容'}:{});
    assert.equal(r.ok,true,kind+JSON.stringify(r));
    assert.equal(r.submitted,true);
    assert.equal(r.accepted,true);
    if(kind==='ok')await replayReceipt('bilibili',r,'received',png);
    assert.equal(r.stage,'received');
    assert.equal(r.bvid,bvid);
    assert.equal(r.verified_in_list,true);
    assert.equal(r.platform_status,'审核中');
    assert.equal(r.submission_response.bvid,bvid);
    assert.equal(r.ai_attempted,kind!=='plain');
    assert.equal(audit.reads,3);
  }
  console.log('PASS B站两类简介、非 AI 声明、明确成功提示与新增同名 BV 联合核验，审核中只记受理');
  const named={categoryName:'人工智能',tid:undefined};
  const manual={...named,prepareOnly:true,thumbnail:''};
  {
    const five=['企业AI转型','财务风控','AI落地','发票','人工智能'];
    const {r,audit}=await run('category-menu',{...manual,tags:five});
    assert.equal(r.ok,false,JSON.stringify(r));
    assert.equal(r.stage,'cover');
    assert.equal(r.err,'cover_requires_manual');
    assert.equal(r.confirmation_required,true);
    assert.equal(r.submitted,false);
    assert.equal(r.accepted,undefined);
    assert.equal(r.prepared_only,undefined);
    assert.match(r.detail,/横向视频帧/);
    assert.equal(r.fields.cover,undefined);
    assert.equal(r.fields.cover_pending,true);
    assert.equal(r.fields.ai_declared,true);
    assert.equal(r.fields.ai_label,'含AI生成内容');
    assert.deepEqual(r.fields.tags,five);
    assert.equal(r.fields.body_verified,true);
    assert.equal(r.fields.requested_category,'人工智能');
    assert.equal(r.fields.actual_category,'人工智能');
    assert.equal(r.fields.category_verified,true);
    assert.deepEqual(audit.actions,['upload','declaration','expand','selected']);
    assert.equal(await tab.evaluate(()=>Boolean(window.__mcBili.prepared)),false);
    await replayReceipt('bilibili',r,'confirmation_required');
    const retry=await runBilibili(page,{...args,...named,resume:true},wait);
    assert.equal(retry.ok,false);
    assert.deepEqual((await events()).actions,audit.actions);
  }
  console.log('PASS 无横图填表保留原页人工选帧，AI 与 5 标签回读，不点投稿、不恢复或清空 26 条旧稿');
  for(const kind of ['category-preselected','category-menu','native-category']){
    const {r,audit}=await run(kind,named);
    assert.equal(r.stage,'received',JSON.stringify(r));
    assert.equal(r.fields.category_verified,true);
    assert.equal(r.fields.actual_category,named.categoryName);
    assert.equal(r.fields.requested_category,named.categoryName);
    assert.equal(r.fields.cover_pending,false);
    assert.equal(audit.actions.filter(x=>x==='selected').length,kind==='category-preselected'?0:1);
    if(kind==='category-menu')await replayReceipt('bilibili',r,'received',png);
  }
  console.log('PASS 预选、分离下拉菜单和原生分区选择均按名称核对，不使用隐藏分区号推断');
  for(const kind of ['category-unknown','category-duplicated','category-many','category-disabled','category-unlinked',
      'category-search','category-placeholder','category-fake','category-reset','category-open','category-late',
      'category-rewrite-ai','numeric-only']){
    const {r,audit}=await run(kind,{...named,prepareOnly:kind==='numeric-only'});
    assert.equal(r.ok,false,kind+JSON.stringify(r));
    assert.equal(r.err,kind==='category-rewrite-ai'?'ai_declaration_unverified':'category_unverified',kind+JSON.stringify(r));
    assert.equal(r.submitted,false);
    assert.equal(r.confirmation_required,true);
    if(kind!=='category-rewrite-ai')assert.equal(r.fields.category_verified,false);
    if(kind==='numeric-only')await replayReceipt('bilibili',r,'confirmation_required',png);
    assert.ok(!audit.actions.includes('post'));
    assert.ok(audit.actions.filter(v=>v==='selected').length<=1);
  }
  const both=await run('numeric-only',manual);
  assert.equal(both.r.err,'cover_requires_manual');
  assert.match(both.r.detail,/分区/);
  assert.match(both.r.detail,/横向视频帧/);
  assert.deepEqual(both.audit.actions,['upload','declaration']);
  console.log('PASS 菜单归属不明、名称冲突、输入搜索、占位值、无回显、分区与 AI 被重置均停止');
  for(const patch of [{thumbnail:''},{tid:undefined},{categoryName:'人工智能'},{...named,categoryName:'249'},
      {tags:['一','二','三','四','五','六']}]){
    const {r,audit}=await run('bad-input',patch);
    assert.equal(r.stage,'file_verify');
    assert.equal(r.upload_attempted,false);
    assert.deepEqual(audit.actions,[]);
  }
  for(const kind of ['double','draft','draft-modal','body-draft','history','denied','duplicate']){
    const {r,audit}=await run(kind);
    assert.equal(r.ok,false,kind);
    assert.equal(r.upload_attempted,false,kind);
    if(['draft','draft-modal','body-draft','history'].includes(kind))assert.equal(r.err,'existing_submission_requires_review');
    assert.equal(r.submitted,false,kind);
    assert.deepEqual(audit.actions,[],kind);
  }
  const corrupt={...page,evaluateOnce:expr=>evaluate(expr.includes('digest(')?expr.replace(/"sha256":"[a-f0-9]+"/,'"sha256":"corrupt"'):expr)};
  const {r:tamper,audit:counts}=await run('tampered',{},corrupt);
  assert.equal(tamper.stage,'file_transfer',JSON.stringify(tamper));
  assert.deepEqual(counts.actions,[]);
  assert.equal(tamper.upload_attempted,false);
  const stale=await run('empty',{resume:true});
  assert.equal(stale.r.err,'resume_unverified');
  assert.deepEqual(stale.audit.actions,[]);
  const wrongCover=path.join(dir,'portrait.png');
  const image=fs.readFileSync(args.thumbnail);
  image.writeUInt32BE(360,16);
  fs.writeFileSync(wrongCover,image);
  const rejected=await run('wrong-shape',{thumbnail:wrongCover});
  assert.equal(rejected.r.stage,'file_verify');
  assert.deepEqual(rejected.audit.actions,[]);
  assert.deepEqual((await run('wrong-shape-prepare',{...manual,thumbnail:wrongCover})).audit.actions,[]);
  console.log('PASS 草稿、错误图片比例、传输损坏、同名稿、列表不可用、歧义输入和错误恢复均不触发文件事件');
  for(const kind of ['failed','stalled','stale-cover','no-ai','late','changed-video','changed-cover','changed-desc','changed-tags','changed-title','changed-ai','disabled','no-tid','wrong-tid']){
    const {r,audit}=await run(kind);
    assert.equal(r.ok,false,kind+JSON.stringify(r));
    assert.equal(r.upload_attempted,true,kind);
    assert.equal(r.submitted,false,kind);
    assert.ok(!audit.actions.includes('post'),kind);
    if(['changed-ai','no-ai'].includes(kind))assert.equal(r.err,'ai_declaration_unverified',kind);
    if(kind==='late')assert.equal(r.err,'existing_work_requires_review');
    if(kind.endsWith('-tid'))assert.equal(r.err,'category_unverified');
    if(kind==='stale-cover')assert.equal(r.stage,'cover');
    if(['failed','stalled'].includes(kind))assert.equal(r.stage,'upload');
  }
  console.log('PASS 上传失败或超时、封面未生效、声明缺失、分区未知或不符、临提交字段变化和新增重名稿均未投稿');
  for(const kind of ['heat','confirmation','missing','multiple','bad-id','wrong-id','reused','reject','lost']){
    const {r,audit}=await run(kind);
    assert.equal(r.ok,false,kind);
    assert.equal(r.submitted,null,kind+JSON.stringify(r));
    assert.equal(r.accepted,undefined,kind);
    assert.equal(r.err,'submission_uncertain',kind);
    assert.equal(audit.actions.filter(a=>a==='post').length,1);
  }
  assert.deepEqual(log,[]);
  console.log('PASS 仅加热提示、二次确认、BV 缺失/冲突、拒稿、点击失联均待核实，不重试。外网请求 0');
}finally{
  await browser.close();
  fs.rmSync(dir,{recursive:true,force:true});
}
