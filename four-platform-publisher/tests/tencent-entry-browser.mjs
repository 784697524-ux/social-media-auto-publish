// Standalone offline test. MC_PLAYWRIGHT points at a local Playwright package.
// Only blank, temporary tabs. No user profile, platform connection, video or receipts.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mock} from 'node:test';
import fs from 'node:fs';
import {originalControl,declareOriginal} from '../runtime/uploader/opencli_backend/tencent_original.mjs';
import {submitOnce,runTencent} from '../runtime/uploader/opencli_backend/tencent_bridge.mjs';

const {chromium}=createRequire(import.meta.url)(process.env.MC_PLAYWRIGHT||'playwright');
const browser=await chromium.launch({headless:true,args:['--disable-background-networking']});
const title='第三集模拟视频号';
const strict={title,autoOriginal:true,requireOriginal:true};
const file='offline-tencent-entry-sentinel.mp4';
const requests=[];
try {
  const ctx=await browser.newContext({offline:true,serviceWorkers:'block'});
  await ctx.route('**/*',route=>{requests.push(route.request().url());return route.abort();});
  const read=fs.readFileSync;
  mock.method(fs,'readFileSync',(path,...args)=>path===file?Buffer.from('offline sentinel'):read(path,...args));
  const setup=async(kind,{runner=false}={})=>{
    const tab=await ctx.newPage();
    await tab.evaluate(({title,kind,runner})=>{
      if(document.URL!=='about:blank')throw Error('Only the offline blank tab is allowed');
      document.body.innerHTML='<wujie-app></wujie-app>';
      const root=document.querySelector('wujie-app').attachShadow({mode:'open'});
      const audit=window.audit={clicks:[],reads:0};
      // These values are only arguments to serialized DOM functions. The real
      // location never changes, and the only possible list response is synthetic.
      window.editorLocation={href:'about:blank',origin:'https://channels.weixin.qq.com',
        pathname:runner?'/platform/post/list':'/platform/post/create'};
      window.offlineList=async(url,options)=>{
        if(!url.startsWith('/cgi-bin/mmfinderassistant-bin/post/post_list?')||
           options.method!=='POST'||JSON.parse(options.body).currentPage!==1)throw Error('unexpected request');
        audit.reads++;
        const list=audit.clicks.includes('primary')?[{objectId:'mock-03',desc:{shortTitle:[{shortTitle:title}]}}]:[];
        return {ok:true,json:async()=>({data:{totalCount:list.length,list,continueFlag:false}})};
      };
      root.innerHTML=`
        <input hidden type="file" accept="video/*">
        <div class="form-item"><input placeholder="短标题"></div>
        <div class="form-item"><div class="input-editor" contenteditable="true" style="width:300px;height:40px"></div></div>
        <label hidden><input type="checkbox">同步</label>
        <label style="display:none"><input type="checkbox" checked>评论设置</label>
        <div hidden><input type="checkbox" aria-label="定时"></div>
        <button id="publish">发表</button>`;
      root.querySelector('input[type=file]').onchange=()=>{
        const status=document.createElement('div');
        status.className='media-status-content';
        status.textContent='视频上传完成';
        root.appendChild(status);
      };
      if(!runner)root.querySelector('input[placeholder]').value=title;
      const row='<div class="form-item">声明原创<div class="declare-original-checkbox"><label><input type="checkbox">声明后作品展示原创标记</label></div></div>';
      const extra={
        absent:'',
        ambiguous:'<div class="form-item">声明原创<span role="switch" aria-label="声明原创">未开启</span></div>',
        disabled:row.replace('type="checkbox"','type="checkbox" disabled'),
        duplicate:row+row,
        mixed:row,
        unrelated:'<div class="weui-desktop-dialog" role="dialog"><label><input type="checkbox">同意其他服务协议</label><button>同意</button></div>',
      };
      if(!Object.hasOwn(extra,kind))throw Error('unknown fixture');
      const container=document.createElement('div');container.innerHTML=extra[kind];root.appendChild(container);
      if(kind==='mixed')container.querySelector('input').indeterminate=true;
      if(kind==='absent' && root.querySelectorAll('input[type=checkbox]').length!==3)throw Error('fixture mismatch');
      root.addEventListener('click',e=>audit.clicks.push('unexpected-'+e.target.tagName),true);
      // Spy only. No publish event or navigation even in the successful scenario.
      root.querySelector('#publish').click=()=>audit.clicks.push('primary');
    },{kind,title,runner});
    const evaluateOnce=expr=>tab.evaluate(source=>{
      if(document.URL!=='about:blank')throw Error('non-local editor');
      return Function('location','fetch','return '+source)(window.editorLocation,window.offlineList);
    },typeof expr==='function'?'('+expr.toString()+')()':expr);
    const page={
      evaluateOnce,
      evaluate:async(fn,...params)=>{
        // Foreground is irrelevant for a fake editor and must never invoke OS helpers.
        if(fn.toString().includes('document.visibilityState'))return true;
        return evaluateOnce('('+fn.toString()+')(...'+JSON.stringify(params)+')');
      },
      goto:async url=>{
        assert.equal(new URL(url).pathname,'/platform/post/create');
        await tab.evaluate(()=>{window.editorLocation.pathname='/platform/post/create';});
      },
    };
    return {page,tab,audit:()=>tab.evaluate(()=>window.audit)};
  };
  for(const kind of ['absent','ambiguous','disabled','duplicate','mixed','unrelated']){
    const {page,tab,audit}=await setup(kind);
    const expected=kind==='absent'?'absent':'blocked';
    for(const action of ['inspect','select','agree','confirm']){
      const result=await page.evaluate(originalControl,{title,action});
      assert.equal(result.state,expected,kind+' '+action+' '+JSON.stringify(result));
    }
    const proof=await declareOriginal(page,strict,()=>{},async()=>{});
    assert.equal(proof.ok,false);
    assert.equal(!!proof.missing,kind==='absent',JSON.stringify(proof));
    assert.equal(await submitOnce(page,strict),false);
    if(kind!=='absent')assert.equal(await submitOnce(page,{title,directIfOffered:true}),false);
    assert.deepEqual((await audit()).clicks,[]);
    assert.equal(tab.url(),'about:blank');
    await tab.close();
    console.log('PASS original entry',kind,expected);
  }

  // Independent, isolated editors share no state. Real runner delays can overlap.
  await Promise.all([
    ['strict',strict],['ordinary',{directIfOffered:true}],['prepare',{prepareOnly:true}],
    ['conflicting',{...strict,directIfOffered:true}],
  ].map(async([mode,options])=>{
    const {page,tab,audit}=await setup('absent',{runner:true});
    const phases=[];
    const result=await runTencent(page,{file,title,desc:'',tags:[],...options},[],{step:s=>phases.push(s)});
    const {clicks,reads}=await audit();
    const details=JSON.stringify({mode,result,phases,clicks,reads});
    assert.equal(tab.url(),'about:blank');
    assert.deepEqual(clicks,mode==='ordinary'?['primary']:[],details);
    assert.equal(result.submitted,mode==='ordinary',details);
    if(mode==='strict'){
      assert.equal(result.err,'original_unconfirmed',details);
      assert.equal(result.confirmation_required,true);
      assert.equal(result.fields.original_checked,false);
      assert.equal(result.fields.original_entry,'absent');
      assert.equal(result.fields.original_required,true);
      assert.ok(phases.includes('original')&&!phases.includes('submit'));
      assert.equal(reads,2);
    }else if(mode==='ordinary'){
      assert.equal(result.stage,'received',details);
      assert.equal(result.verified_in_list,true);
      assert.equal(result.object_id,'mock-03');
      assert.equal(phases.filter(p=>p==='submit').length,1);
      assert.ok(!phases.includes('original')&&reads>=3);
    }else if(mode==='prepare'){
      assert.equal(result.prepared_only,true,details);
      assert.equal(result.fields.title,title);
      assert.ok(!phases.includes('submit'));
      assert.equal(reads,1);
    }else{
      assert.equal(result.ok,false);
      assert.equal(reads,0);
    }
    await tab.close();
    console.log('PASS runTencent missing entry',mode);
  }));
  assert.deepEqual(requests,[]);
  console.log('PASS 10 offline checks, zero network requests');
} finally {
  mock.restoreAll();
  await browser.close();
}
