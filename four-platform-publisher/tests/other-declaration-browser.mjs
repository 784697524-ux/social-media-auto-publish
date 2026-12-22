// Blank offline editor replicas. No OpenCLI, user Chrome or live site.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {buildEvaluateExpression} from '../vendor/opencli/dist/src/browser/utils.js';
import {ensureAi, verifyAi, guardedAiSubmit, AI_BLOCKED} from '../runtime/uploader/opencli_backend/ai_declaration.mjs';

const {chromium}=createRequire(import.meta.url)(process.env.MC_PLAYWRIGHT||'playwright');
const browser=await chromium.launch({headless:true,args:['--disable-background-networking']});
const args={title:'声明离线测试标题',aiGenerated:true};
const requests=[];
try{
  const context=await browser.newContext({offline:true,serviceWorkers:'block'});
  await context.route('**/*',route=>{requests.push(route.request().url());return route.abort();});
  const tab=await context.newPage();
  const evaluate=(fn,...values)=>tab.evaluate(expr=>{
    assertOffline();
    function assertOffline(){if(document.URL!=='about:blank')throw Error('Only blank fixtures permitted');}
    return Function('location','return ('+expr+')')(window.place);
  },buildEvaluateExpression(fn,values));
  const page={evaluate,evaluateOnce:evaluate};
  // Deterministically advance one render per polling tick.
  const tick=()=>tab.evaluate(()=>window.changes.shift()?.());
  const setup=(platform,kind)=>tab.evaluate(({platform,kind,title})=>{
    document.body.replaceChildren();
    const wx=platform==='tencent';
    window.place={origin:wx?'https://channels.weixin.qq.com':'https://member.bilibili.com',pathname:'/platform/post/create'};
    const changes=window.changes=[];
    const events=window.audit=[];
    const root=window.editor=wx?document.body.appendChild(document.createElement('wujie-app')).attachShadow({mode:'open'}):document.body;
    const ai='含有AI生成内容';
    root.innerHTML='<input placeholder="短标题"><div contenteditable>'+ai+'</div>'+
      '<label><input id="original" type="checkbox">声明原创</label>'+
      '<div class="preview"><span>视频标注</span><span>'+ai+'</span></div>'+
      (wx?'<div class="form-item"><label>视频<span>标注</span><i></i>：</label><div class="weui-desktop-dropdown">'+
           '<button class="weui-desktop-dropdown__switch" id="ctrl">选择视频标注</button></div></div>':
          '<div class="statement-content"><div class="bcc-select">'+
           '<div class="bcc-select-input-wrap" id="ctrl">请选择声明</div></div></div>');
    root.querySelector('[placeholder]').value=title;
    const field=root.querySelector('#ctrl');
    field.setAttribute('role','combobox');
    field.setAttribute('aria-expanded','false');
    field.setAttribute('aria-controls','declarations');
    if(kind==='original')root.querySelector('#original').checked=true;
    if(kind==='duplicate-control')field.after(field.cloneNode(true));
    if(kind==='placeholder')field.innerHTML='<span class="placeholder">'+ai+'</span>';
    if(kind==='hidden-value')field.innerHTML='<input type="hidden" value="'+ai+'">请选择声明';
    if(kind==='preselected')field.innerHTML='<input type="hidden" value="other"><span>'+ai+'</span>';
    if(kind==='search')field.innerHTML='<input type="search" value="'+ai+'">';
    if(kind==='other-choice')field.textContent='不含AI生成内容';
    if(kind==='contradiction')field.innerHTML='<input readonly value="'+ai+'">其他声明';
    const unrelated=document.createElement('div');
    unrelated.setAttribute('role','listbox');
    unrelated.innerHTML='<div role="option">'+ai+'</div>';
    unrelated.onclick=()=>events.push('wrong-popup');
    document.body.append(unrelated);
    field.onclick=()=>{
      events.push('open');
      field.setAttribute('aria-expanded','true');
      if(kind==='unlinked')return;
      changes.push(()=>{});
      changes.push(()=>{
        const list=document.createElement('div');
        list.id='declarations';
        list.setAttribute('role','listbox');
        list.innerHTML='<div role="option" hidden>'+ai+'</div>'+
          '<div role="option">不含AI生成内容</div><div role="option" id="ai"><span>含有 AI 生成内容</span><i></i></div>';
        const option=list.querySelector('#ai');
        if(kind==='disabled')option.setAttribute('aria-disabled','true');
        if(kind==='multiple')option.after(option.cloneNode(true));
        if(kind==='other-option')option.textContent='AI辅助制作';
        document.body.append(list);
        if(kind==='duplicate-id')document.body.append(list.cloneNode(true));
        list.onclick=e=>{
          if(!option.contains(e.target)){events.push('wrong-value');return;}
          events.push('choose');
          changes.push(()=>{
            const next=field.cloneNode(false);
            next.innerHTML=kind==='stale'?'请选择声明':kind==='readonly'?'<input readonly value="'+ai+'">':'<span>'+ai+'</span><i></i>';
            next.setAttribute('aria-expanded','false');
            field.replaceWith(next);
            if(kind!=='still-open')list.remove();
          });
        };
      });
    };
  },{platform,kind,title:args.title});
  const audit=()=>tab.evaluate(()=>window.audit);
  for(const platform of ['tencent','bilibili']){
    const guard=()=>guardedAiSubmit(page,platform,args,'window.audit.push("would-submit")');
    for(const kind of ['portal','readonly','preselected']){
      await setup(platform,kind);
      const fields={};
      assert.equal(await ensureAi(page,platform,args,fields,tick),null,platform+' '+kind);
      assert.equal(fields.ai_label,'含有AI生成内容');
      assert.equal(await verifyAi(page,platform,args,fields),null);
      assert.deepEqual(await audit(),kind==='preselected'?[]:['open','choose']);
      assert.equal(typeof await guard(),'number');
      await tab.evaluate(()=>{window.editor.querySelector('#ctrl').innerHTML='<input type=hidden value="含有AI生成内容">请选择声明';});
      assert.equal((await verifyAi(page,platform,args,fields)).err,AI_BLOCKED);
      assert.equal(await guard(),AI_BLOCKED);
      assert.equal((await audit()).filter(a=>a==='would-submit').length,1);
    }
    console.log('PASS',platform,'nested label, explicit portal, rerender, readonly and preselected value, last-moment reset');
    for(const kind of ['stale','still-open','disabled','other-option','multiple','duplicate-id','unlinked','hidden-value',
                       'original','placeholder','search','contradiction','other-choice','duplicate-control']){
      await setup(platform,kind);
      if(kind==='hidden-value')assert.equal(await guard(),AI_BLOCKED);
      if(kind==='hidden-value')await tab.evaluate(()=>{window.editor.querySelector('#ctrl').onclick=null;});
      const result=await ensureAi(page,platform,args,{},tick);
      const events=await audit(),message=platform+' '+kind+' '+JSON.stringify({events,result});
      assert.equal(result?.err,AI_BLOCKED,message);
      assert.equal(result.submitted,false,message);
      assert.equal(await guard(),AI_BLOCKED,message);
      assert.deepEqual(events,['stale','still-open'].includes(kind)?['open','choose']:
        ['disabled','other-option','multiple','duplicate-id','unlinked'].includes(kind)?['open']:[],message);
    }
    console.log('PASS',platform,'14 ambiguous, missing or unsafe controls stopped, no replay or wrong-list selection');
  }
  assert.deepEqual(requests,[]);
  console.log('PASS 34 offline declaration scenarios, zero external requests');
}finally{await browser.close();}
