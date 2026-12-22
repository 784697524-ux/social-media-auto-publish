// Standalone offline test. Use an isolated, network-disabled Chrome profile.
// No user tabs, platform URLs, account sessions or real uploads.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {declareOriginal} from '../runtime/uploader/opencli_backend/tencent_original.mjs';
import {readOriginalState} from '../runtime/uploader/opencli_backend/tencent_checks.mjs';
import {submitOnce,runTencent} from '../runtime/uploader/opencli_backend/tencent_bridge.mjs';
const {chromium}=createRequire(import.meta.url)(process.env.MC_PLAYWRIGHT||'playwright');
const browser=await chromium.launch({headless:true});
try{
  const ctx=await browser.newContext({offline:true,serviceWorkers:'block'});
  await ctx.route('**/*',r=>r.abort());
  const tab=await ctx.newPage();
  const args={title:'本地模拟原创测试',autoOriginal:true,requireOriginal:true};
  const evaluateOnce=expr=>tab.evaluate(code=>{
    if(document.URL!=='about:blank')throw Error('必须在离线空白页运行');
    const loc={href:'about:blank',origin:'https://channels.weixin.qq.com',pathname:'/platform/post/create'};
    return Function('location','return '+code)(loc);
  },expr);
  const page={evaluateOnce,evaluate:(fn,params)=>evaluateOnce('('+fn.toString()+')('+JSON.stringify(params)+')')};
  const clicks=()=>tab.evaluate(()=>window.audit);
  const prepare=kind=>tab.evaluate(kind=>{
    document.body.innerHTML='<wujie-app></wujie-app>';
    const r=document.querySelector('wujie-app').attachShadow({mode:'open'});
    window.audit=[];
    r.innerHTML='<input placeholder="短标题" value="本地模拟原创测试">'+
      '<div class="form-item">声明原创<div class="declare-original-checkbox"><label><input type="checkbox">声明后，作品将展示原创标记，有机会获得广告收入。</label></div></div>'+
      '<button>发表</button>';
    const main=r.querySelector('[type=checkbox]');
    // Replace the final button with a spy, never dispatch an actual publish event.
    r.querySelector('button').click=()=>window.audit.push('submit-spy');
    if(kind==='preselected')main.checked=true;
    if(kind==='changed')r.querySelector('input').value='其他稿件';
    const open=()=>{
      const d=document.createElement('div');
      d.className='weui-desktop-dialog';
      d.innerHTML='<div>原创权益</div><label class="ant-checkbox-wrapper"><span class="ant-checkbox"><input type="checkbox" value="" class="ant-checkbox-input"></span>我已阅读并同意《原创声明须知》和《使用条款》。如滥用声明，平台将驳回并予以相关处置。</label>'+
        '<button>取消</button><button class="weui-desktop-btn weui-desktop-btn_primary weui-desktop-btn_disabled">声明原创</button>';
      r.appendChild(d);
      const input=d.querySelector('input'),confirm=d.querySelectorAll('button')[1];
      if(kind==='unknown')d.querySelector('div').textContent='授权开通其他服务';
      if(kind==='double')d.appendChild(input.cloneNode());
      if(kind==='disabled')input.disabled=true;
      const render=()=>{
        input.parentNode.classList.add('ant-checkbox-checked');
        input.closest('label').classList.add('ant-checkbox-wrapper-checked');
        if(kind!=='grey')confirm.classList.remove('weui-desktop-btn_disabled');
      };
      if(kind==='agreed'){input.checked=true;render();}
      for(const type of ['click','input','change'])input.addEventListener(type,()=>window.audit.push(type));
      input.onchange=()=>setTimeout(render,12);
      confirm.onclick=()=>{
        window.audit.push('confirm');
        if(kind!=='stuck')d.remove();
        if(kind==='reverted')main.checked=false;
      };
    };
    main.onchange=()=>{
      window.audit.push('select');
      if(kind!=='missing')setTimeout(open,12);
    };
  },kind);
  let count=0;
  for(const kind of ['success','agreed','preselected','unknown','double','disabled','grey','stuck','reverted','missing','changed']){
    await prepare(kind);
    const res=await declareOriginal(page,args,()=>{},()=>tab.waitForTimeout(5));
    if(['success','agreed','preselected'].includes(kind)){
      assert.equal(res.ok,true,kind+JSON.stringify(res));
      assert.equal((await page.evaluate(readOriginalState)).checked,true);
      if(kind!=='preselected')assert.ok(res.original_terms_checked&&res.original_confirmed);
      const expected=kind==='preselected'?[]:kind==='agreed'?['select','confirm']:['select','click','input','change','confirm'];
      assert.deepEqual(await clicks(),expected);
      assert.equal(await submitOnce(page,args),true);
      assert.deepEqual(await clicks(),[...expected,'submit-spy']);
      await tab.evaluate(()=>document.querySelector('wujie-app').shadowRoot.querySelector('[type=checkbox]').checked=false);
      assert.equal(await submitOnce(page,args),false);
      assert.deepEqual(await clicks(),[...expected,'submit-spy']);
    }else{
      assert.equal(res.ok,false,kind);
      const events=await clicks();
      assert.ok(!events.includes('submit-spy'));
      if(!['stuck','reverted'].includes(kind))assert.ok(!events.includes('confirm'),kind);
      if(['unknown','double','disabled','missing','changed'].includes(kind))assert.ok(!events.includes('click'),kind);
    }
    console.log('PASS',kind);count++;
  }
  await prepare('success');
  for(const other of [{prepareOnly:true},{autoOriginal:false},{directIfOffered:true},{requireOriginal:false}]){
    await assert.rejects(declareOriginal(page,{...args,...other}));count++;
  }
  assert.deepEqual(await clicks(),[]);
  // Exercise runTencent with synthetic listing responses and a DOM-only
  // editor. Navigation, file transfer and the final click are test doubles.
  for(const kind of ['success','unknown','prepare']){
    await prepare(kind);
    await tab.evaluate(()=>{
      const root=document.querySelector('wujie-app').shadowRoot;
      const status=document.createElement('div');
      status.className='media-status-content';
      status.textContent='视频上传完成';
      root.appendChild(status);
      const input=document.createElement('div');input.className='input-editor';
      input.style.cssText='height:30px;width:220px';root.append(input);
    });
    let scans=0;
    const phases=[];
    const mock={
      newTab:async()=> 'offline',selectTab:async()=>{},goto:async()=>{},
      evaluate:async(fn,...params)=>{
        const src=fn.toString();
        if(src.includes('post_list?')){
          scans++;
          const list=(await clicks()).includes('submit-spy')?[{objectId:'offline-proof',title:args.title}]:[];
          return {data:{totalCount:list.length,list,continueFlag:false}};
        }
        if(src.includes('document.readyState')||src.includes("return !!root.querySelector('input[type=file]')")||
           src.includes('window.__sauVideoParts')||src.includes('document.visibilityState'))return true;
        return page.evaluate(fn,...params);
      },
      evaluateOnce:async src=>{
        if(typeof src==='string' && (src.includes('window.__sauVideoParts')||src.includes('当前表单已有文案')))return true;
        return evaluateOnce(src);
      }
    };
    const actual=await runTencent(mock,{...args,desc:'',tags:[],file:decodeURIComponent(new URL(import.meta.url).pathname),
      ...(kind==='prepare'?{prepareOnly:true,autoOriginal:false,requireOriginal:false}:{})},[],{step:s=>phases.push(s)});
    if(kind==='success'){
      assert.equal(actual.stage,'received',JSON.stringify(actual));
      assert.equal(actual.object_id,'offline-proof');
      assert.ok(actual.fields.original_checked && actual.fields.original_terms_checked && actual.fields.original_confirmed);
      assert.deepEqual(await clicks(),['select','click','input','change','confirm','submit-spy']);
      assert.ok(scans>=3 && phases.indexOf('dedup_before_submit')<phases.indexOf('original'));
    }else if(kind==='unknown'){
      assert.equal(actual.submitted,false);assert.equal(actual.err,'original_unconfirmed');
      assert.deepEqual(await clicks(),['select']);
    }else{
      assert.equal(actual.prepared_only,true,JSON.stringify(actual));
      assert.deepEqual(await clicks(),[]);
    }
    console.log('PASS full runner',kind);count++;
  }
  console.log('Offline browser checks:',count);
}finally{await browser.close();}
