// Standalone, isolated Chromium test. No real user profile, service, media or site.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mock} from 'node:test';
import {attachLocation} from '../runtime/uploader/opencli_backend/douyin_location.mjs';
const {chromium}=createRequire(import.meta.url)(process.env.MC_PLAYWRIGHT||'playwright');
const browser=await chromium.launch({headless:true,args:['--disable-background-networking']});
const name='模拟广场（南门店）',first='模拟商场',requests=[];
try {
  const ctx=await browser.newContext({offline:true,serviceWorkers:'block'});
  await ctx.route('**/*',r=>{requests.push(r.request().url());return r.abort();});
  const tab=await ctx.newPage();
  // Advance adapter pauses only. Playwright's own clocks are unaffected.
  const later=globalThis.setTimeout;
  mock.method(globalThis,'setTimeout',(fn,ms,...args)=>
    new Error().stack.split('\n').slice(1,6).some(line=>line.includes('douyin_location.mjs:')) &&
    [250,500,800,1500,2000,3000].includes(ms) ? setImmediate(fn,...args) : later(fn,ms,...args));
  const build=kind=>tab.evaluate(({kind,name,first})=>{
    if (location.href!=='about:blank')throw Error('Expected an offline blank editor');
    const audit=window.audit={queries:[],clicks:[],renders:0};
    document.body.innerHTML=`
      <input id="title" placeholder="作品标题" value="无关标题" aria-controls="unrelated">
      <div id="unrelated" role="listbox"><div role="option">${name}<div>无关列表</div></div></div>
      <div>添加标签</div><div class="semi-select" id="kind">选择类型</div>
      <div class="semi-select" id="location">输入地理位置</div>
      <div role="option" id="select-location" hidden>位置</div>
      <div id="popup" class="semi-popover" hidden><div>国内</div><div id="results" role="listbox"></div></div>
      <button>发布</button>`;
    const get=id=>document.getElementById(id);
    const box=get('location'),choices=get('results'),popup=get('popup');
    document.querySelector('button').onclick=()=>audit.clicks.push('unexpected-publish');
    get('unrelated').onclick=()=>audit.clicks.push('unexpected-other-dropdown');
    get('title').oninput=()=>audit.clicks.push('unexpected-title-change');
    get('kind').onclick=()=>{get('select-location').hidden=false;};
    get('select-location').onclick=()=>{get('kind').textContent='位置';get('select-location').hidden=true;};
    const domestic=popup.firstElementChild;
    if(kind==='city'){
      domestic.textContent='杭州 无锡';domestic.className='active';
      box.classList.add('semi-select-open','semi-select-filterable');
    }
    domestic.onclick=()=>domestic.className='active';
    box.onclick=()=>{
      if(!popup.hidden)return;
      popup.hidden=false;box.setAttribute('aria-expanded','true');
      const input=document.createElement('input');input.placeholder='输入地理位置';
      if(kind==='custom')popup.prepend(input);
      else if(kind==='detached'||kind==='city')box.append(input);
      else {input.setAttribute('aria-controls','results');box.append(input);}
      input.oninput=()=>{
        if(domestic.className!=='active')audit.clicks.push('unexpected-local-query');
        audit.queries.push(input.value);window.render();
      };
    };
    const row=(title,address='',disabled=false)=>{
      const el=document.createElement('div');
      if(kind!=='custom')el.setAttribute('role','option');
      if(disabled)el.setAttribute('aria-disabled','true');
      el.innerHTML='<div>'+title+'</div>'+(address?'<div>'+address+'</div>':'');
      if(kind==='city'){
        el.className='semi-select-option';
        el.firstElementChild.className='name-abc';
        el.lastElementChild.className='address-def';
        el.insertAdjacentHTML('beforeend','<span class="distance-xyz">28km</span>');
      }
      el.onclick=()=>{
        audit.clicks.push([title,address,audit.renders]);
        box.innerText=title;box.setAttribute('aria-expanded','false');popup.hidden=true;
      };
      choices.append(el);
    };
    window.render=()=>{
      choices.replaceChildren();
      const n=++audit.renders;
      if(kind==='empty'){row('暂无相关位置');return;}
      if(kind==='unstable'){row('变化中的候选'+n,'街道');return;}
      if(kind==='changing'&&n===1){row(first,'旧地址');return;}
      if(kind==='loading'&&n===1)choices.innerHTML='<div aria-busy="true">加载中</div>';
      row(name,'不可用',true);
      row(first,kind==='fallback'?'':'模拟地址一');
      if(kind==='fallback')row(name+'停车场','第二路');
      else {row(name,'模拟地址二');row(name,'模拟地址三');}
    };
  },{kind,name,first});
  const failures=[];
  for(const kind of ['semantic','custom','changing','loading','fallback','empty','unstable','same-title','detached','city']){
    try {
      await build(kind);
      if(kind==='same-title')await tab.evaluate(value=>document.getElementById('title').value=value,name);
      let once=0,observations=0;
      const evaluate=async(fn,arg)=>{
        const result=await tab.evaluate(fn,arg);
        if(fn.name==='locationCandidate' && (++observations===1 && ['changing','loading'].includes(kind)||kind==='unstable'))
          await tab.evaluate(()=>Promise.resolve().then(window.render));
        return result;
      };
      const evaluateOnce=async expr=>{
        once++;
        assert.equal(typeof expr,'string');
        const result=await tab.evaluate(expr);
        if(!result?.clicked && kind==='unstable')await tab.evaluate(()=>Promise.resolve().then(window.render));
        return result;
      };
      const run=()=>attachLocation({evaluate,evaluateOnce},{name:'  '+name+'  ',firstResult:true,address:'模拟地址三'},kind==='city'?{order:'first'}:{});
      if(['empty','unstable'].includes(kind))await assert.rejects(run,/未找到|候选|变化/);
      else {
        const result=await run();
        assert.equal(result.verified,true);
        assert.equal(result.match,['city','fallback'].includes(kind)?'first_result':'exact');
        assert.equal(result.name,['city','fallback'].includes(kind)?first:name);
        assert.equal(result.address,kind==='city'?'模拟地址一':kind==='fallback'?'':'模拟地址二');
        assert.equal(once,kind==='changing'?2:1);
      }
      const {queries,clicks}=await tab.evaluate(()=>window.audit);
      assert.deepEqual(queries,[name]);
      assert.deepEqual(clicks,['empty','unstable'].includes(kind)?[]:kind==='city'?[[first,'模拟地址一',1]]:kind==='fallback'?[[first,'',1]]:
        [[name,'模拟地址二',['changing','loading'].includes(kind)?2:1]]);
      assert.equal(tab.url(),'about:blank');
      console.log('PASS location',kind);
    }catch(e){
      failures.push({kind,message:e.message,audit:await tab.evaluate(()=>window.audit)});
    }
  }
  assert.deepEqual(requests,[]);
  assert.deepEqual(failures,[]);
} finally {mock.restoreAll();await browser.close();}
