// Offline only. Capture requests from the real form without a publisher process.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
const {chromium}=createRequire(import.meta.url)(process.env.MC_PLAYWRIGHT||'playwright');
const base=process.env.MC_TEST_ASSETS||fileURLToPath(new URL('../web',import.meta.url));
const files=new Map([['/','index.html','text/html'],['/app.js','app.js','text/javascript'],['/style.css','style.css','text/css']]
  .map(([url,file,type])=>[url,{body:readFileSync(resolve(base,file)),contentType:type+'; charset=utf-8'}]));
const version=files.get('/').body.toString().match(/<small>([^<]+)<\/small>/)[1];
const origin='https://location-ui.invalid';
const labels={douyin:'抖音',kuaishou:'快手',tencent:'视频号',bilibili:'B站'};
const order=Object.keys(labels);
const rules=Object.fromEntries(order.map(p=>[p,{titleMin:p==='tencent'?6:1,titleMax:p==='douyin'?30:15,descMax:1000}]));
const dir='/模拟素材/第04集',videoName='离线测试.mp4',video=dir+'/'+videoName;
const info={dir,video,videoName,videos:[video],videoSize:1024,sha256:'b'.repeat(64),scan:'offline',covers:[],
  warnings:[],platforms:Object.fromEntries(order.map(p=>[p,{title:'相机没响 桌底怎么响了',desc:'离线测试',tags:['童装']}]))};
const shop='papa童装（江阴八佰伴店）';
const errors=[],calls=[],confirmations=[];
let results={};
const browser=await chromium.launch({headless:true,args:['--disable-background-networking']});
try {
  const ctx=await browser.newContext({offline:true,serviceWorkers:'block'});
  await ctx.route('**/*',route=>{
    const req=route.request(),{origin:host,pathname}=new URL(req.url());
    const reply=data=>route.fulfill({json:{ok:true,...data}});
    if(host===origin){
      if(files.has(pathname))return route.fulfill(files.get(pathname));
      if(pathname==='/favicon.ico')return route.fulfill({status:204});
      if(pathname==='/api/video'||pathname==='/api/cover')return route.fulfill({status:204});
      if(pathname==='/api/env')return reply({env:{ok:true},rules,order,labels});
      if(pathname==='/api/scan')return reply({info});
      if(pathname==='/api/status')return reply({version,results,busy:false});
      if(pathname==='/api/run'){calls.push(req.postDataJSON());return reply({});}
    }
    errors.push(req.url());
    return route.abort();
  });
  const page=await ctx.newPage();
  page.setDefaultTimeout(4000);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('dialog',d=>{confirmations.push(d.message());return d.accept();});
  await page.goto(origin+'/?dir='+encodeURIComponent(dir));
  await page.selectOption('#mount','location');
  assert.equal(await page.locator('#locationAddress,[data-extra=firstResult]').count(),0);
  assert.doesNotMatch(await page.innerText('#editor'),/位置地址|不指定地址/);
  assert.match(await page.innerText('#editor'),/第一条/);
  await page.fill('#location','  ');
  assert.ok(await page.isDisabled('#onePrep'));
  assert.match(await page.innerText('#needs'),/位置名称/);
  assert.equal(calls.length,0);
  await page.fill('#location',shop);
  await page.fill('#tags','#春装#童装 #江阴 #亲子 #新年 #多余');
  assert.ok(await page.isDisabled('#onePub'));
  await page.fill('#tags','#春装#童装 #江阴 #亲子 #新年');
  await page.locator('#tags').blur();
  assert.equal(await page.inputValue('#tags'),'#春装 #童装 #江阴 #亲子 #新年');
  await page.click('[data-tab=bilibili]');
  assert.ok(await page.isDisabled('#onePrep'));
  await page.selectOption('#declaration','内容无需标注');
  await page.fill('#categoryName','人工智能');
  await page.click('[data-tab=tencent]');
  await page.click('[data-tab=douyin]');
  assert.equal(await page.inputValue('#location'),shop);
  if(process.env.MC_TEST_SCREENSHOT)await page.locator('#editor .fields').screenshot({path:process.env.MC_TEST_SCREENSHOT});
  assert.equal(await page.locator('#batch button').count(),1);
  assert.equal(await page.innerText('#execute'),'执行');
  assert.equal(await page.locator('.operation input[type=radio]').count(),3);
  const execute=async mode=>{
    const response=page.waitForResponse(r=>r.url()===origin+'/api/run');
    await page.click('#execute');
    await response;
    await page.waitForFunction(()=>!document.getElementById('onePrep').disabled);
    const data=calls.at(-1);
    assert.equal(data.mode,mode);
    assert.deepEqual(data.targets.douyin.tags,['春装','童装','江阴','亲子','新年']);
    assert.deepEqual(data.targets.douyin.extra,{mount:'location',location:shop});
    assert.equal(confirmations.length,0);
    return data;
  };
  for(const [id,mode] of [['onePrep','prepare'],['onePub','publish']]){
    const before=calls.length;
    await page.check('#'+id);
    assert.equal(calls.length,before);
    assert.equal(confirmations.length,0);
    assert.deepEqual(Object.keys((await execute(mode)).targets),['douyin']);
  }
  for (const p of order){
    await page.click('[data-tab='+p+']');
    await page.check('#onePrep');
  }
  assert.equal(calls.length,2);
  assert.equal(Object.keys((await execute('prepare')).targets).length,4);
  await page.click('[data-tab=kuaishou]');
  await page.check('#onePub');
  await page.click('[data-tab=tencent]');
  await page.fill('#title','等待恢复的标题');
  await page.check('#reset');
  assert.equal(await page.inputValue('#title'),'等待恢复的标题');
  await page.click('[data-tab=douyin]');
  assert.ok(await page.isChecked('#onePrep'));
  assert.match(await page.innerText('#scope'),/抖音 · 仅填表.*快手 · 发布.*视频号 · 恢复识别内容.*B站 · 仅填表/);
  const mixed=await execute('mixed');
  assert.deepEqual(Object.fromEntries(Object.entries(mixed.targets).map(([p,t])=>[p,t.action])),
    {douyin:'prepare',kuaishou:'publish',bilibili:'prepare'});
  assert.equal(confirmations.length,0);
  await page.click('[data-tab=tencent]');
  assert.equal(await page.inputValue('#title'),info.platforms.tencent.title);
  for(const p of order)await page.uncheck('[data-select='+p+']');
  await page.click('[data-tab=douyin]');
  await page.check('#reset');
  await page.click('#execute');
  assert.equal(await page.inputValue('#mount'),'none');
  assert.equal(calls.length,4);
  assert.equal(confirmations.length,0);
  assert.ok(await page.isDisabled('#execute'));
  console.log('PASS per-platform actions, mixed execution, local-only restore');
  await page.selectOption('#mount','none');
  assert.equal(await page.locator('#location').count(),0);
  // Reopen a historical interrupted job. Only local copy controls can be used.
  const portrait=dir+'/02-竖图.jpg',wide=dir+'/03-横图.jpg';
  info.covers=[{file:portrait,w:900,h:1200},{file:wide,w:1200,h:900}];
  Object.assign(info.platforms.douyin,{cover:portrait,landscape:wide});
  results={douyin:{title:'回执里的原题',state:'confirmation_required',err:'not_submitted',
    detail:'请将当前发布页切至前台并保持可见，未执行输入'}};
  await ctx.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>(window.copied??=[]).push(text)}}));
  await page.reload();
  await page.waitForSelector('.copyLocal');
  assert.match(await page.innerText('#receipt'),/编辑页在后台/);
  for(const label of ['标题','正文和话题','竖封面路径','横封面路径'])
    await page.getByRole('button',{name:'复制'+label,exact:true}).click();
  assert.deepEqual(await page.evaluate(()=>window.copied),['回执里的原题','离线测试 #童装',portrait,wide]);
  assert.ok(await page.isDisabled('#onePrep')&&await page.isDisabled('#onePub'));
  assert.equal(calls.length,4);
  console.log('PASS legacy recovery clipboard, original receipt still locked');
  assert.deepEqual(errors,[]);
} finally {await browser.close();}
