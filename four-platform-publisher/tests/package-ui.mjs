// Read-only replay of a local package. All browser requests are intercepted in an offline context.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {scanFolder,PLATFORM_RULES as rules} from '../server/scan.mjs';
import {PLATFORM_ORDER as order, PLATFORM_LABEL as labels,digest} from '../server/publish.mjs';
const {chromium}=createRequire(import.meta.url)(process.env.MC_PLAYWRIGHT||'playwright');
const root=process.env.MC_TEST_PACKAGE;
assert.ok(root,'MC_TEST_PACKAGE 指向含 01_成片 的本地测试资料包');
const info=scanFolder(path.join(root,'01_成片'));
assert.equal(info.isPackage,true);
assert.ok(info.financialFiction&&info.aiGenerated);
info.sha256=await digest(info.video);
info.scan='offline';
const files=process.env.MC_TEST_ASSETS||'web';
const get=name=>fs.readFileSync(path.join(files,name));
const version=get('index.html').toString().match(/<small>([^<]+)<\/small>/)[1];
const host='https://replay.invalid';
const accountLinks=Object.fromEntries(order.map(p=>[p,host+'/account/'+p]));
const browser=await chromium.launch({headless:true,args:['--disable-background-networking']});
try{
  const ctx=await browser.newContext({offline:true,serviceWorkers:'block',viewport:{width:1160,height:900}});
  let results={},checked=0;
  const errors=[],runs=[];
  await ctx.route('**/*',async route=>{
    try{
      const req=route.request(),url=new URL(req.url()),p=url.pathname;
      assert.equal(url.origin,host);
      const reply=data=>route.fulfill({json:{ok:true,...data}});
      if(p==='/')return route.fulfill({contentType:'text/html; charset=utf-8',body:get('index.html')});
      if(p==='/app.js'||p==='/style.css')return route.fulfill({contentType:p==='/app.js'?'application/javascript':'text/css',body:get(p.slice(1))});
      if(p==='/favicon.ico')return route.fulfill({status:204});
      if(p==='/api/env')return reply({env:{ok:true},rules,order,labels,accountLinks});
      if(p==='/api/scan'){assert.equal(req.postDataJSON().dir,info.dir);return reply({info});}
      if(p==='/api/status')return reply({version,results,busy:false});
      if(p==='/api/video'){
        assert.equal(url.searchParams.get('scan'),'offline');
        const body=fs.readFileSync(info.video),start=Number(req.headers().range?.match(/^bytes=(\d+)-/)?.[1]||0);
        return route.fulfill({status:206,contentType:'video/mp4',headers:{'accept-ranges':'bytes','content-range':'bytes '+start+'-'+(body.length-1)+'/'+body.length},body:body.subarray(start)});
      }
      if(p==='/api/cover'){
        assert.equal(url.searchParams.get('i'),'0');
        return route.fulfill({contentType:'image/png',body:fs.readFileSync(info.covers[0].file)});
      }
      if(p==='/api/check'){
        checked++;
        return reply({status:{douyin:'valid',kuaishou:'invalid',tencent:'valid',bilibili:'error'},
          accounts:{douyin:'演练<门店>',tencent:null,kuaishou:'不可显示'},checkedAt:Date.now()});
      }
      if(p==='/api/run'){
        const payload=req.postDataJSON();
        assert.equal(payload.mode,'dry');
        runs.push(payload);
        return reply({});
      }
      throw Error('意外请求 '+p);
    }catch(e){errors.push(e.message);await route.abort();}
  });
  const page=await ctx.newPage();
  page.setDefaultTimeout(6000);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('dialog',d=>{errors.push('意外确认弹窗');d.dismiss();});
  const tab=p=>page.click('[data-tab="'+p+'"]');
  await page.goto(host+'/?dir='+encodeURIComponent(info.dir));
  await page.waitForSelector('#title');
  assert.equal(await page.locator('#tabs input:checked').count(),0);
  assert.equal(await page.isChecked('#aiToggle'),true);
  assert.ok(await page.isDisabled('#aiToggle'));
  assert.match(await page.innerText('#aiNote'),/金额和单据/);
  assert.match(await page.innerText('#video'),/建议发布/);
  assert.match(await page.innerText('#metadata'),/14\.8 MB/);
  assert.equal(await page.inputValue('#copyChoice'),info.platforms.douyin.copyFile);
  await page.waitForFunction(()=>document.querySelector('#editor img')?.naturalWidth===1080);
  await page.waitForFunction(()=>document.querySelector('#player video').readyState>=2);
  await page.click('#enlarge');
  await page.waitForFunction(()=>document.querySelector('#largeMovie').videoWidth===1080);
  await page.click('#movieDialog button');
  await page.waitForSelector('#movieDialog',{state:'hidden'});
  console.log('成片预览',await page.innerText('#metadata'),await page.innerText('#previewNote'));
  assert.match(await page.innerText('#platformAccount'),/账号未核实/);
  assert.equal(checked,0);
  if(process.env.MC_TEST_SCREENSHOT)await page.screenshot({path:process.env.MC_TEST_SCREENSHOT,fullPage:true});
  assert.match(await page.inputValue('#desc'),/非真实客户案例/);
  assert.doesNotMatch(await page.inputValue('#desc'),/发布时|可复制/);
  assert.equal(await page.locator('[data-tag]').count(),5);
  await page.click('[data-tag="AI落地"]');
  if(!(await page.inputValue('#tags')).includes('#职场短剧'))await page.click('[data-tag="职场短剧"]');
  const edited=await page.inputValue('#tags');
  assert.match(edited,/职场短剧/);
  await tab('kuaishou');
  assert.equal(await page.inputValue('#title'),info.platforms.kuaishou.title);
  assert.deepEqual((await page.inputValue('#tags')).split(' '),info.platforms.kuaishou.tags.map(t=>'#'+t));
  await tab('tencent');
  assert.equal(await page.inputValue('#title'),'');
  assert.ok(await page.isDisabled('#onePub'));
  assert.equal(await page.locator('#originalChoice').count(),0);
  assert.match(await page.innerText('.aiRule'),/视频标注/);
  assert.equal(await page.locator('#copyChoice option').count(),2);
  await page.selectOption('#copyChoice',{index:1});
  assert.ok([...await page.inputValue('#title')].length<=15);
  await page.fill('#title','这18万为什么差点付两次');
  await page.click('#insertDisclosure');
  assert.match(await page.inputValue('#desc'),/剧情设定/);
  assert.ok(await page.isEnabled('#onePrep'));
  await tab('bilibili');
  assert.equal(await page.inputValue('#title'),info.platforms.bilibili.title);
  assert.equal([...await page.inputValue('#title')].length,15);
  assert.match(await page.innerText('#needs'),/缺 4:3/);
  assert.doesNotMatch(await page.innerText('#needs'),/标题/);
  assert.match(await page.innerText('#editor'),/可用标点/);
  assert.ok(await page.isEnabled('#onePrep'));
  assert.ok(await page.isDisabled('#onePub'));
  assert.match(await page.innerText('#needs'),/横向视频帧/);
  assert.equal(await page.locator('#tid').count(),0);
  assert.equal(await page.inputValue('#categoryName'),'');
  await page.fill('#categoryName','人工智能');
  assert.equal((await page.inputValue('#tags')).split(' ').length,5);
  await page.check('[data-select=bilibili]');
  assert.ok(await page.isEnabled('#execute'));
  assert.ok(await page.isDisabled('#onePub'));
  await page.uncheck('[data-select=bilibili]');
  assert.equal(await page.locator('.covers img').count(),0);
  if(process.env.MC_TEST_SCREENSHOT){
    const folder=path.dirname(process.env.MC_TEST_SCREENSHOT);
    await page.screenshot({path:path.join(folder,'B站原题预览.png'),fullPage:true});
  }
  await tab('douyin');
  assert.equal(await page.inputValue('#tags'),edited);
  for(const p of ['douyin','kuaishou'])await page.check('[data-select='+p+']');
  await page.click('#dry');
  await page.waitForFunction(()=>!document.querySelector('#dry').disabled);
  assert.equal(runs.length,1);
  assert.equal(runs[0].aiGenerated,true);
  assert.deepEqual(Object.keys(runs[0].targets),['douyin','kuaishou']);
  assert.equal(checked,0);
  await page.click('#check');
  await page.waitForSelector('#login article');
  assert.equal(checked,1);
  assert.match(await page.innerText('#platformAccount'),/演练<门店>.*检查/);
  assert.match(await page.innerText('#login'),/已登录，账号未核实/);
  assert.doesNotMatch(await page.innerText('#login'),/不可显示/);
  assert.equal(await page.locator('#login a[target="_blank"]').count(),4);
  await tab('tencent');
  assert.match(await page.innerText('#platformAccount'),/已登录，账号未核实/);
  results={douyin:{state:'clicked'},kuaishou:{state:'prepared'},tencent:{state:'confirmation_required',err:'ai_declaration_unverified',aiRequired:true},bilibili:{state:'received',id:'demo-123'}};
  await page.waitForSelector('#receiptSummary article');
  const receipts=await page.innerText('#receiptSummary');
  for(const msg of ['已点击 · 未查结果','已填表','AI 未核实 · 工具未提交','demo-123'])assert.ok(receipts.includes(msg),msg);
  assert.equal(await page.locator('#tabs input:disabled').count(),4);
  assert.ok(await page.isDisabled('#execute'));
  assert.equal(await page.locator('#tabs input:checked').count(),0);
  results.kuaishou={state:'not_submitted',stage:'file_transfer',uploadAttempted:false,aiRequired:true,aiAttempted:false};
  await page.waitForFunction(()=>document.querySelector('#receiptSummary').innerText.includes('未触发上传，可重试'));
  await tab('kuaishou');
  assert.match(await page.innerText('#receipt'),/传递本地文件.*尚未执行 AI 声明/);
  assert.doesNotMatch(await page.innerText('#receipt'),/平台已受理|已填表|AI 声明未核实/);
  assert.ok(await page.isEnabled('[data-select=kuaishou]'));
  results.kuaishou={state:'confirmation_required',stage:'processing',uploadAttempted:true,aiRequired:true,aiAttempted:false};
  await page.waitForFunction(()=>document.querySelector('#receipt').innerText.includes('已尝试上传，未提交'));
  assert.ok(await page.isDisabled('[data-select=kuaishou]'));
  results.tencent={state:'confirmation_required',stage:'dedup',err:'not_submitted',uploadAttempted:false,
    aiRequired:true,aiAttempted:false,detail:'作品编号异常'};
  await page.waitForFunction(()=>document.querySelector('#receiptSummary').innerText.includes('未上传 · 查重待核实'));
  await page.click('[data-receipt=tencent]');
  assert.match(await page.innerText('#receipt'),/作品编号异常.*未上传，未提交.*尚未执行 AI 声明/);
  results.tencent={state:'manual',kind:'native',manualStatus:'listed',title:'模拟短剧',source:'operator',
    priorStage:'dedup',priorDetail:'作品编号异常',priorUploadAttempted:false,protected:true,recordedAt:1797360000};
  results.bilibili={state:'manual',kind:'native',manualStatus:'published',title:'模拟稿件',source:'operator',
    protected:true,recordedAt:1797360000};
  await page.waitForFunction(()=>document.querySelector('#receipt').innerText.includes('已提交并列出'));
  assert.match(await page.innerText('#receipt'),/审核未知 · 人工核实（代用户操作）/);
  assert.doesNotMatch(await page.innerText('#receipt'),/本人确认|已发布/);
  await page.click('[data-receipt=bilibili]');
  assert.match(await page.innerText('#receipt'),/已发布 · 人工核实（代用户操作）/);
  assert.equal(await page.locator('#tabs input:disabled').count(),4);
  console.log('PASS 查重未上传、管理页列出但审核未知、代用户核实已发布、四端防重与详情入口');
  await page.setViewportSize({width:390,height:844});
  for(const p of order){
    await tab(p);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),p+' 窄屏溢出');
  }
  assert.deepEqual(errors,[]);
  console.log('PASS 成片、封面、三份专稿、手选、缺项、话题、AI、离线检查、模拟登录与回执、窄屏');
}finally{await browser.close();}
