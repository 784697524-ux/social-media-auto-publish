// No OpenCLI session, real tab, account, upload, or external request.
// MC_PLAYWRIGHT enables additional checks in a temporary offline headless shell.
import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {createRequire} from 'node:module';
import {SideBridge} from '../runtime/uploader/opencli_backend/adjacent_tab.mjs';
import {displayedAccount,readCheckedAccount,checkLogins,loginPages} from '../runtime/uploader/opencli_backend/check_bridge.mjs';

const url=loginPages.douyin[0];
const tab={id:43,windowId:5,url};
function read(rows,href=url){
  const document={
    defaultView:{innerWidth:1280,innerHeight:800,
      getComputedStyle:el=>({opacity:el.opacity??'1',display:'inline',visibility:el.visibility||'visible'})},
    querySelector(){return null;},
    querySelectorAll(selector){
      if(!selector.includes('header .user-name'))return [];
      return rows.map(({text,hidden,ancestor,visibility,parent,top=0})=>({
        innerText:text,visibility,ownerDocument:this,parentElement:parent,
        getBoundingClientRect:()=>({top,height:hidden?0:25,width:100}),
        closest:filter=>ancestor && filter.split(',').includes(ancestor)?{}:null,
      }));
    },
  };
  return runInNewContext('('+displayedAccount+')({platform:"douyin",url})',{document,location:{href},url});
}

test('同一昵称可在多个区域出现，不猜测多个不同账号，也不读取跳转后的页面',()=>{
  const name='模拟店铺';
  assert.equal(read([{text:' '+name},{text:name}]),name);
  assert.equal(read([{text:name},{text:'模拟账号二'}]),null);
  assert.equal(read([{text:name}],url+'?different'),null);
  assert.equal(read([]),null);
});

test('登录菜单、隐藏控件、文案、预览及掩码不是账号证据',()=>{
  for(const item of [
    {text:'账号',hidden:true},{text:'账号',visibility:'hidden'},{text:'账号',top:1200},
    {text:'账号',parent:{opacity:'0'}},{text:'账号',parent:{visibility:'hidden'}},
    ...['[role=menu]','[role=dialog]','[role=listbox]','.preview','.input-editor','.comment'].map(ancestor=>({text:'其他账号',ancestor})),
    ...['','切换账号','退出登录','登录','https://example.invalid','模拟\n多行','账＊＊号','×'.repeat(65)].map(text=>({text})),
  ])assert.equal(read([item]),null,JSON.stringify(item));
});

test('只从同一窗口和同一平台的已验证标签页提取账号',async()=>{
  let current=tab,reads=0;
  const bridge={tab,chrome:async(method,id)=>{
    assert.equal(method,'tabs.get');
    assert.equal(id,tab.id);
    return current;
  },page:{evaluate:async(fn,input)=>{
    reads++;
    assert.equal(fn,displayedAccount);
    assert.deepEqual(input,{platform:'douyin',url});
    return '模拟店铺';
  }}};
  assert.equal(await readCheckedAccount(bridge,'douyin',url),'模拟店铺');
  assert.equal(await readCheckedAccount(bridge,'douyin',null),null);
  assert.equal(await readCheckedAccount(bridge,'bilibili',url),null);
  for (const changes of [{id:44},{windowId:6},{pendingUrl:url+'?changed'},{url:url+'#moved'}]){
    current={...tab,...changes};
    assert.equal(await readCheckedAccount(bridge,'douyin',url),null);
  }
  current={...tab,url:url+'/other'};
  assert.equal(await readCheckedAccount(bridge,'douyin',current.url),null);
  assert.equal(reads,1);
});

test('登录有效但账号缺失或读取异常时登录仍有效，旧昵称清空',async t=>{
  const fixture=t.mock.method(SideBridge.prototype,'connect',async function(_config,start,{anchor,login}){
    assert.equal(login,true);
    assert.equal(start,url);
    this.tab={...tab,pinned:true};
    this.chrome=async(method,id)=>{
      assert.equal(method,'tabs.get'); // a pinned tab must never be closed
      assert.equal(id,tab.id);
      return this.tab;
    };
    this.page={evaluate:async fn=>{
      if(fn===displayedAccount){
        anchor.reads++;
        if(anchor.fail)throw Error('模拟资料区域失效');
        return null;
      }
      return {url,text:'上传视频',ready:true,upload:true};
    }};
  });
  t.mock.method(SideBridge.prototype,'close',async()=>{});
  await Promise.all([false,true].map(async fail=>{
    const anchor={fail,reads:0},accounts={douyin:'上次的账号'};
    assert.deepEqual(await checkLogins(['douyin'],anchor,accounts),{douyin:'valid'});
    assert.equal(anchor.reads,1);
    assert.equal(accounts.douyin,null);
  }));
  assert.equal(fixture.mock.callCount(),2);
});

if(process.env.MC_PLAYWRIGHT)test('隔离断网 DOM 识别四平台昵称、Wujie、iframe，排除隐藏资料与正文',async()=>{
  const {chromium}=createRequire(import.meta.url)(process.env.MC_PLAYWRIGHT);
  const browser=await chromium.launch({headless:true,args:['--disable-background-networking']});
  try{
    const ctx=await browser.newContext({offline:true,serviceWorkers:'block'}),requests=[];
    await ctx.route('**/*',route=>{requests.push(route.request().url());return route.abort();});
    const page=await ctx.newPage();
    const account=platform=>page.evaluate(displayedAccount,{platform,url:'about:blank'});
    for(const [platform,html] of [
      ['douyin','<div class="creator-header"><span class="nickname">沿街店铺</span></div>'],
      ['kuaishou','<div class="header-user"><span class="user-name">沿街店铺</span></div>'],
      ['bilibili','<div class="user-info"><span class="uname">沿街店铺</span></div>'],
      ['tencent','<div class="finder-nickname">沿街店铺</div>'],
    ]){
      await page.evaluate(({platform,html})=>{
        if(document.URL!=='about:blank')throw Error('Expected only a blank page');
        document.body.innerHTML='<div role="menu"><div data-current-account>其他人</div></div>'+
          '<div class="preview"><div data-current-account>预览</div></div>'+
          '<div contenteditable="true"><div data-current-account>草稿文案</div></div>';
        const node=document.body.appendChild(document.createElement(platform==='tencent'?'wujie-app':'div'));
        const scope=platform==='tencent'?node.attachShadow({mode:'open'}):node;
        scope.innerHTML=html;
      },{platform,html});
      assert.equal(await account(platform),'沿街店铺',platform);
    }
    await page.evaluate(()=>document.querySelector('wujie-app').setAttribute('aria-hidden','true'));
    assert.equal(await account('tencent'),null);
    await page.evaluate(()=>{
      document.body.innerHTML='<iframe></iframe>';
      document.querySelector('iframe').contentDocument.body.innerHTML='<header><span class="user-name">内嵌账号</span></header>';
    });
    assert.equal(await account('tencent'),'内嵌账号');
    await page.evaluate(()=>document.querySelector('iframe').style.visibility='hidden');
    assert.equal(await account('tencent'),null);
    await page.evaluate(()=>{
      document.querySelector('iframe').style.visibility='visible';
      document.querySelector('iframe').parentElement.className='preview';
    });
    assert.equal(await account('tencent'),null);
    await page.evaluate(()=>document.body.className='');
    await page.evaluate(()=>document.body.innerHTML='<header style="opacity:0"><span class="user-name">不可见昵称</span></header>');
    assert.equal(await account('douyin'),null);
    assert.deepEqual(requests,[]);
  }finally{await browser.close();}
});
