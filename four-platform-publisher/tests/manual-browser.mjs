// Real local app and Python ledger, new temporary HOME. No OpenCLI or site,
// localhost only. No publish/prepare endpoint even in the simulated test.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const hash=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'manual-review-')));
const folder=path.join(home,'素材'),video=path.join(folder,'测试成片.mp4');
fs.mkdirSync(folder);
fs.writeFileSync(video,'isolated mock');
fs.writeFileSync(path.join(folder,'发布文案.md'),'标题：离线演练请勿发送\n简介：仅测试人工确认');
const key=hash(video),job=path.join(home,'.local/share/social-publish/jobs',key);
const summary=path.join(job,'summary.json'),ks=path.join(job,'kuaishou-test.json');
fs.mkdirSync(job,{recursive:true});
const channels={};
for(const p of ['kuaishou','douyin']){
  const raw={ok:false,err:'ai_declaration_unverified',stage:'ai_declaration',ai_required:true,
    confirmation_required:true,submitted:false,fields:{ai_declared:false,title:'离线演练请勿发送'}};
  if(p==='kuaishou')Object.assign(raw,{upload_attempted:true,ai_attempted:true,receipt_version:2,
    ai_step:'readback',ai_reason:'列表未收起',ai_trace:['locate','open','choose','readback']});
  const receipt=path.join(job,p+'-test.json');fs.writeFileSync(receipt,JSON.stringify(raw));
  channels[p]={state:'confirmation_required',title:raw.fields.title,fingerprint:'offline-'+p,receipt,
    err:raw.err,stage:raw.stage,ai_required:true,confirmation_required:true,prepare:p==='kuaishou'};
  if(p==='kuaishou')Object.assign(channels[p],{receipt_version:2,receipt_sha256:hash(receipt),upload_attempted:true,
    ai_attempted:true,ai_step:raw.ai_step,ai_reason:raw.ai_reason,ai_trace:raw.ai_trace});
}
fs.writeFileSync(summary,JSON.stringify({schema:'social-publish/1',video_sha256:key,channels,received:0}));
const originals=[summary,video,ks,channels.douyin.receipt],start=originals.map(hash);
const originalHome=process.env.HOME;
const child=spawn(process.execPath,['server/index.mjs'],{cwd:root,env:{
    HOME:home,PATH:process.env.PATH,MC_STATE_DIR:home,MC_PORT:'0',PYTHONDONTWRITEBYTECODE:'1',
    SAU_VENV:process.env.SAU_VENV||path.join(root,'四平台发布.app/Contents/Resources/venv')}});
child.stderr.on('data',c=>process.stderr.write(c));
let browser;
try{
  for(let n=0;n<100&&!fs.existsSync(path.join(home,'.pid'));n++)await sleep(80);
  assert.equal(+fs.readFileSync(path.join(home,'.pid'),'utf8'),child.pid);
  const base='http://127.0.0.1:'+Number(fs.readFileSync(path.join(home,'.port'),'utf8'));
  const post=(route,data,origin=base)=>fetch(base+'/api/'+route,{method:'POST',redirect:'error',
    headers:{'X-Publisher':'2','Content-Type':'application/json',Origin:origin},body:JSON.stringify(data)});
  const status=async()=>await (await fetch(base+'/api/status?key='+key)).json();
  const {info}=await (await post('scan',{dir:folder})).json();
  const init=await status();
  assert.equal(init.results.kuaishou.aiStep,'readback');
  const body={scan:info.scan,platform:'kuaishou',manualToken:init.results.kuaishou.manualToken,status:'reviewing',acknowledged:true};
  assert.ok(body.manualToken);
  const send=patch=>post('confirm-manual',{...body,...patch});
  assert.equal((await post('confirm-manual',body,'https://offline.invalid')).status,403);
  for(const patch of [{acknowledged:false},{status:'unknown'},{manualToken:'old'},{platform:'douyin'},{scan:'unknown'}])
    assert.equal((await send(patch)).ok,false);
  for(const file of [video,summary,ks]){
    const saved=fs.readFileSync(file);fs.appendFileSync(file,' ');
    assert.equal((await send({})).ok,false);
    fs.writeFileSync(file,saved);
  }
  assert.equal(fs.existsSync(path.join(job,'confirmed-kuaishou')),false);
  console.log('PASS 非同源、未确认、未知值、跨平台、过期快照、替换原片或回执均拒绝登记');
  const {chromium}=createRequire(import.meta.url)(process.env.MC_PLAYWRIGHT||'playwright');
  browser=await chromium.launch({headless:true,args:['--disable-background-networking']});
  const ctx=await browser.newContext({serviceWorkers:'block',viewport:{width:1120,height:900}});
  const errors=[],writes=[];
  await ctx.route('**/*',async route=>{
    const req=route.request(),u=new URL(req.url());
    if(u.origin!==base||!['/','/app.js','/style.css','/favicon.ico','/api/env','/api/status','/api/scan','/api/video','/api/cover','/api/confirm-manual'].includes(u.pathname)){
      errors.push(u.pathname);return route.abort();
    }
    if(req.method()==='POST')writes.push(u.pathname);
    return route.continue();
  });
  const page=await ctx.newPage();
  page.setDefaultTimeout(5500);
  page.on('pageerror',e=>errors.push(e.message));
  const go=async()=>{
    await page.goto(base+'/?dir='+encodeURIComponent(folder));
    await page.locator('[data-tab=kuaishou]').click();
  };
  await go();
  assert.match(await page.locator('#receipt').innerText(),/回读选中值/);
  assert.ok(await page.locator('#onePub').isDisabled());
  await page.locator('#manualOpen').click();
  assert.ok(await page.locator('#manualSave').isDisabled());
  await page.locator('#manualCancel').click();
  await page.locator('#manualOpen').click();
  await page.locator('#manualStatus').selectOption('reviewing');
  assert.ok(await page.locator('#manualSave').isDisabled());
  await page.locator('#manualAck').check();
  if(process.env.MC_MANUAL_SCREENSHOT)await page.screenshot({path:process.env.MC_MANUAL_SCREENSHOT});
  const done=page.waitForResponse(r=>r.url()===base+'/api/confirm-manual');
  await page.locator('#manualSave').click();
  const response=await done;assert.equal(response.status(),200,await response.text());
  await page.waitForFunction(()=>document.querySelector('#receipt').innerText.includes('本人确认'));
  for(let i=0;i<2;i++){
    if(i)await go();
    const receipt=await page.locator('#receipt').innerText();
    assert.match(receipt,/已受理 · 审核中 · 本人确认/);
    assert.doesNotMatch(receipt,/未提交|已发布|AI 已核对/);
    for(const sel of ['#onePrep','#onePub','[data-select=kuaishou]'])assert.ok(await page.locator(sel).isDisabled());
    assert.ok(await page.locator('#manualOpen').isHidden());
  }
  await page.locator('#clearJobs').click();
  assert.ok(await page.locator('#clearAll').isHidden());
  assert.ok(await page.locator('#clearOne').isHidden());
  await page.locator('#clearCancel').click();
  assert.equal((await send({})).status,409);
  const after=await status();
  assert.equal(after.results.kuaishou.source,'user');assert.equal(after.results.kuaishou.manualStatus,'reviewing');
  assert.equal(after.results.douyin.state,'confirmation_required');
  for(const platforms of [['kuaishou'],['douyin','kuaishou','tencent','bilibili']])
    assert.equal((await post('reset',{scan:info.scan,platforms,resetToken:after.resetToken})).status,409);
  const dy={platform:'douyin',status:'published',manualToken:after.results.douyin.manualToken};
  const double=await Promise.all([send(dy),send(dy)]);
  assert.deepEqual(double.map(r=>r.status).sort(),[200,409]);
  assert.equal((await status()).results.douyin.manualStatus,'published');
  assert.equal(writes.filter(w=>w==='/api/confirm-manual').length,1);
  assert.deepEqual(errors,[]);
  console.log('PASS 界面只登记一次，原片重识别和跨平台并发保护，单清及整批重置拦截，无外部请求');
  await go();
  await page.click('[data-tab=bilibili]');
  assert.ok((await status()).nativeTokens.bilibili);
  await page.click('#manualOpen');
  await page.fill('#nativeTitle','隔离测试原生页稿件');
  await page.selectOption('#manualStatus','published');await page.check('#manualAck');
  const saved=page.waitForResponse(r=>r.url()===base+'/api/confirm-manual');
  await page.click('#manualSave');assert.equal((await saved).status(),200);
  await page.waitForFunction(()=>document.querySelector('#receipt').innerText.includes('无自动投稿回执'));
  const ext=await status();
  assert.equal(ext.results.bilibili.manualStatus,'published');
  assert.equal(ext.results.bilibili.kind,'native');
  assert.ok(ext.results.bilibili.protected&&!ext.nativeTokens.bilibili);
  assert.ok(!JSON.parse(fs.readFileSync(summary)).channels.bilibili);
  assert.deepEqual(originals.map(hash),start);
  assert.deepEqual(errors,[]);
  console.log('PASS 无原自动回执的独立投稿可由本人登记，重新读取无伪造的平台回执');
  process.env.HOME=home;
  const {buildPayload}=await import('../server/publish.mjs?manual-flow');
  for(const mode of ['prepare','publish'])for(const p of ['kuaishou','douyin','bilibili'])
    assert.throws(()=>buildPayload(info,{mode,targets:{[p]:{}}}),/禁止重复提交/);
  const marker=path.join(job,'confirmed-kuaishou');
  const data=JSON.parse(fs.readFileSync(marker));
  fs.writeFileSync(marker,JSON.stringify({...data,platform:'douyin'}));
  const bad=(await status()).results.kuaishou;
  assert.ok(bad.protected&&bad.state==='uncertain'&&!bad.manualStatus);
  assert.deepEqual(originals.map(hash),start);
  console.log('PASS 已确认平台在构造任务前拒绝上传或提交，标记损坏时保留锁定，原始文件未变');
}finally{
  process.env.HOME=originalHome;
  if(browser)await browser.close();
  if(child.exitCode===null){const stopped=once(child,'exit');child.kill('SIGTERM');await stopped;}
  fs.rmSync(home,{force:true,recursive:true});
}
