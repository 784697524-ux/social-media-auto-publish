// Blank offline DOMs only. No site navigation, Chrome channel, user profile,
// network data, media, OpenCLI connection, local account, or real submission.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {buildEvaluateExpression} from '../vendor/opencli/dist/src/browser/utils.js';
import {ensureAi, verifyAi, guardedAiSubmit, AI_BLOCKED} from '../runtime/uploader/opencli_backend/ai_declaration.mjs';
import {runDouyin} from '../runtime/uploader/opencli_backend/douyin_bridge.mjs';
import {submitOnce,runTencent,confirmPublish} from '../runtime/uploader/opencli_backend/tencent_bridge.mjs';

const {chromium}=createRequire(import.meta.url)(process.env.MC_PLAYWRIGHT||'playwright');
const browser=await chromium.launch({headless:true,args:['--disable-background-networking']});
const wait=async()=>{};
const args={title:'模拟标题一个', aiGenerated:true,tags:[]};
const hosts={
  douyin:'creator.douyin.com',kuaishou:'cp.kuaishou.com',
  tencent:'channels.weixin.qq.com',bilibili:'member.bilibili.com',
};
const captions={douyin:'内容由AI生成',kuaishou:'内容为AI生成',tencent:'含AI生成内容',bilibili:'含有AI生成内容'};
const requests=[];
try {
  const ctx=await browser.newContext({offline:true,serviceWorkers:'block'});
  await ctx.route('**/*',r=>{requests.push(r.request().url());return r.abort();});
  const tab=await ctx.newPage();
  const evaluate=(fn,...values)=>tab.evaluate(code=>{
    if(document.URL!=='about:blank')throw Error('Offline blank page required');
    return Function('location','return ('+code+')')(window.fakeLocation);
  },buildEvaluateExpression(fn,values));
  const page={evaluate,evaluateOnce:evaluate};
  const setup=(platform,kind,caption=captions[platform])=>tab.evaluate(({platform,kind,caption,title,host})=>{
    document.body.replaceChildren();
    window.fakeLocation={origin:'https://'+host,pathname:'/platform/post/create'};
    const audit=window.audit={actions:[],submitted:0};
    const root=window.testRoot=platform==='tencent'
      ? document.body.appendChild(document.createElement('wujie-app')).attachShadow({mode:'open'})
      : document.body;
    root.innerHTML='<div class="form-item"><input placeholder="短标题" value="'+title+'"></div>'+
      '<div class="form-item"><div class="input-editor" contenteditable="true"><span>'+caption+'</span></div></div>'+
      '<input placeholder="作品标题" value="'+title+'">'+
      '<label><input id="original" type="checkbox">声明原创</label>'+
      '<div class="preview"><span>自主声明</span><span>'+caption+'</span></div>'+
      '<button id="never">发表</button>';
    const get=id=>root.querySelector('#'+id);
    get('never').click=()=>audit.submitted++;
    get('original').checked=kind==='original';
    get('original').onchange=()=>audit.actions.push('original');
    if(kind==='missing')return;
    const row=document.createElement('div');
    row.className='form-item';
    root.append(row);
    let list;
    const option=(html)=>html+(kind==='duplicate'?html:'');
    if(platform==='douyin'){
      row.innerHTML='<span>自主声明</span><span id="field">请选择自主声明</span>';
      list=document.createElement('div');
      list.className='semi-modal-content';list.hidden=true;
      list.innerHTML='<strong>请选择声明类型（单选）</strong>'+
        option('<label class="semi-radio"><input type="radio" name="declaration"><span class="semi-radio-addon">'+caption+'</span></label>')+
        '<label class="semi-radio"><input type="radio" name="declaration"><span class="semi-radio-addon">内容为转载信息</span></label>'+
        '<button id="confirm">确定</button>';
      root.append(list);
      list.onchange=()=>audit.actions.push('select');
      get('confirm').onclick=()=>{
        audit.actions.push('confirm');
        if(kind!=='stale')get('field').innerText=caption;
        list.hidden=true;
      };
    }else if(platform==='kuaishou'){
      row.innerHTML='<label>作者声明</label><div class="ant-select"><div class="ant-select-selector" id="field"><input aria-expanded="false" aria-controls="owned"><span class="ant-select-selection-item">请选择</span></div></div>';
      list=document.createElement('div');
      list.className='ant-select-dropdown';list.hidden=true;
      list.innerHTML='<div role="listbox" id="owned" hidden></div>'+option('<div class="ant-select-item-option"><span class="ant-select-item-option-content">'+caption+'</span></div>');
      root.append(list);
      root.insertAdjacentHTML('beforeend','<div role="listbox"><div role="option" id="unrelated">'+caption+'</div></div>');
      get('unrelated').onclick=()=>audit.actions.push('wrong-menu');
    }else if(platform==='tencent'){
      row.innerHTML='<span>视频标注</span><span id="field">选择视频标注</span>';
      list=document.createElement('div');list.setAttribute('role','listbox');list.hidden=true;
      list.innerHTML=option('<div role="option">'+caption+'</div>');
      root.append(list);
    }else{
      row.innerHTML='<div class="statement-content"><div class="bcc-select"><div class="bcc-select-input-wrap" id="field">请选择声明</div><div id="list" hidden>'+
        option('<div class="bcc-option"><span>'+caption+'</span></div>')+'</div></div></div>';
      list=get('list');
    }
    const field=get('field');
    const open=()=>{
      audit.actions.push('open');
      list.hidden=false;
      field.querySelector('input')?.setAttribute('aria-expanded','true');
    };
    if(platform==='kuaishou')field.onmousedown=open;
    else field.onclick=open;
    if(platform!=='douyin')list.onclick=()=>{
      audit.actions.push('select');
      if(kind!=='stale')(field.querySelector('.ant-select-selection-item')||field).innerText=caption;
      field.querySelector('input')?.setAttribute('aria-expanded','false');
      list.hidden=true;
    };
  },{platform,kind,caption,title:args.title,host:hosts[platform]});
  const events=()=>tab.evaluate(()=>window.audit);
  const guard=platform=>guardedAiSubmit(page,platform,args,'++window.audit.submitted');
  for(const platform of Object.keys(hosts)){
    const expected=platform==='douyin'?['open','select','confirm']:['open','select'];
    for(const kind of ['normal','original','missing','duplicate','stale','wrong-label']){
      await setup(platform,kind,kind==='wrong-label'?'不含AI生成内容':captions[platform]);
      const fields={title:args.title};
      const issue=await ensureAi(page,platform,{...args,prepareOnly:true},fields,wait);
      if(kind==='normal'){
        assert.equal(issue,null,platform+JSON.stringify(issue));
        assert.equal(fields.ai_label,captions[platform]);
        assert.equal(fields.ai_declared,true);
        assert.equal(await ensureAi(page,platform,args,fields,wait),null);
        assert.deepEqual(await events(),{actions:expected,submitted:0});
        assert.equal(await guard(platform),1);
        await tab.evaluate(()=>{window.testRoot.querySelector('#field').innerText='请选择标注';});
        assert.equal(await guard(platform),AI_BLOCKED);
        assert.equal((await verifyAi(page,platform,args,fields)).err,AI_BLOCKED);
        assert.equal((await events()).submitted,1);
      }else{
        assert.equal(issue?.err,AI_BLOCKED,platform+kind);
        assert.equal(issue.submitted,false);
        assert.equal(issue.confirmation_required,true);
        assert.equal(issue.fields.ai_declared,false);
        assert.equal(await guard(platform),AI_BLOCKED);
        assert.deepEqual(await events(),{actions:['missing','original'].includes(kind)?[]:kind==='stale'?expected:['open'],submitted:0});
      }
      console.log('PASS',platform,kind);
    }
  }
  await setup('tencent','normal');
  const ok=await ensureAi(page,'tencent',args,{},wait);
  assert.equal(ok,null);
  await tab.evaluate(()=>{window.testRoot.querySelector('#original').checked=true;});
  assert.equal(await submitOnce(page,args),AI_BLOCKED);
  assert.equal((await events()).submitted,0);
  const conflict=await runTencent({},{...args,autoOriginal:true,requireOriginal:true},[]);
  assert.equal(conflict.err,AI_BLOCKED);
  assert.throws(()=>submitOnce(page,{...args,prepareOnly:true}),/仅填表/);
  console.log('PASS tencent original changed, conflicting parameters, prepare guard');
  await setup('bilibili','normal','含AI生成内容');
  assert.equal((await ensureAi(page,'bilibili',{...args,creationDeclaration:'内容无需标注'},{},wait)).err,AI_BLOCKED);
  assert.equal(await ensureAi(page,'bilibili',{...args,creationDeclaration:'含AI生成内容'},{},wait),null);
  console.log('PASS bilibili conflict and label alias');
  for(const prepareOnly of [true,false]){
    await setup('douyin','missing');
    const result=await runDouyin(page,{...args,prepareOnly,resume:true},wait,{
      foreground:wait,fillDouyin:()=>({title:args.title}),setDouyinCovers:()=>[],verifyDouyinText:wait,
    });
    assert.equal(result.err,AI_BLOCKED);
    assert.equal(result.submitted,false);
    assert.equal((await events()).submitted,0);
    console.log('PASS douyin missing AI entry',prepareOnly?'prepare':'publish');
  }
  await setup('douyin','normal');
  let writes=0;
  const lost={evaluate, evaluateOnce:async expr=>{writes++;await evaluate(expr);throw Error('lost');}};
  assert.equal((await ensureAi(lost,'douyin',args,{},wait)).err,AI_BLOCKED);
  assert.equal(writes,1);
  assert.deepEqual((await events()).actions,['open']);
  console.log('PASS no replay after lost response');
  await setup('tencent','normal');
  await tab.evaluate(()=>{
    const menu=document.createElement('div');
    menu.innerHTML='<div role="option">含AI生成内容</div>';
    menu.setAttribute('role','listbox');
    menu.onclick=()=>window.audit.actions.push('wrong-menu');
    window.testRoot.append(menu);
  });
  assert.equal((await ensureAi(page,'tencent',args,{},wait)).err,AI_BLOCKED);
  assert.deepEqual((await events()).actions,[]);
  console.log('PASS disconnected menu distractor');
  for (const terms of [false,true]){
    await setup('tencent','normal');
    await tab.evaluate(terms=>{
      const dialog=document.createElement('div');
      dialog.className='weui-desktop-dialog';
      dialog.innerHTML='声明原创的视频有机会获得广告分成'+(terms?'原创声明须知':'')+
        '<button>声明原创</button><button>直接发表</button>';
      for(const b of dialog.querySelectorAll('button'))b.onclick=()=>window.audit.actions.push(b.textContent);
      window.testRoot.append(dialog);
    },terms);
    assert.equal(await evaluate(confirmPublish,true),terms?'original_terms':'confirmed');
    assert.deepEqual((await events()).actions,terms?[]:['直接发表']);
    console.log('PASS tencent',terms?'stops at agreement':'optional-original prompt');
  }
  assert.deepEqual(requests,[]);
} finally {await browser.close();}
