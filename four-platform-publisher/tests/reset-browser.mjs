// Run like original-browser.mjs with the local MC_PLAYWRIGHT package.
// No local server, real port, Chrome profile, media, account or job directory.
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';

const {chromium}=createRequire(import.meta.url)(process.env.MC_PLAYWRIGHT||'playwright');
const origin='https://reset-ui.invalid';
const version='2.6.0';
const assets=new Map([['/','index.html','text/html'],['/app.js','app.js','text/javascript'],['/style.css','style.css','text/css']]
  .map(([path,name,mime])=>[path,{body:readFileSync(new URL('../web/'+name,import.meta.url)),contentType:mime+'; charset=utf-8'}]));
const labels={douyin:'抖音',kuaishou:'快手',tencent:'视频号',bilibili:'B站'};
const order=Object.keys(labels);
const rules=Object.fromEntries(order.map(p=>[p,{titleMin:p==='tencent'?6:1,titleMax:p==='douyin'?30:15,descMax:1000}]));
const dir='/模拟素材/第03集',videoName='第03集模拟原片.mp4',video=dir+'/'+videoName;
const info={dir,videoName,video,videos:[video],videoSize:212345,scan:'offline-scan-03',sha256:'3'.repeat(64),
  covers:[],warnings:[],copyName:'第03集模拟文案.txt',platforms:Object.fromEntries(order.map(p=>[p,{
    title:labels[p]+'模拟第三集',desc:'保留'+labels[p]+'原文案',tags:['一','二'],cover:'',landscape:'',
  }]))};
const edited='手动保留的正文\n这是第二段';
const browser=await chromium.launch({headless:true,args:['--disable-background-networking']});
try {
  for(const scenario of ['single-then-all','running','rejected','status-changed']){
    const ctx=await browser.newContext({offline:true,serviceWorkers:'block'});
    const page=await ctx.newPage();
    page.setDefaultTimeout(3500);
    const errors=[],resets=[],refreshes=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('dialog',async d=>{errors.push('unexpected native dialog: '+d.message());await d.dismiss();});
    const results={douyin:{state:'uncertain',detail:'待核实'},tencent:{state:'confirmation_required',detail:'等待本人确认'},
      kuaishou:{state:'received',id:'fake-kuaishou-id'}};
    let task={id:'mock-task',mode:'prepare',targets:['douyin','tencent'],running:scenario==='running',logs:['模拟第03集任务']};
    let token='reset-only-03-a',expected=null;
    await ctx.route('**/*',async route=>{
      const req=route.request(),u=new URL(req.url());
      const reply=(json,status=200)=>route.fulfill({json,status});
      try {
        assert.equal(u.origin,origin);
        if(req.method()==='GET'&&assets.has(u.pathname))return route.fulfill(assets.get(u.pathname));
        if(req.method()==='GET'&&u.pathname==='/favicon.ico')return route.fulfill({status:204});
        if(req.method()==='GET'&&u.pathname==='/api/video')return route.fulfill({status:204});
        if(req.method()==='GET'&&u.pathname==='/api/env')return reply({ok:true,env:{ok:true},rules,order,labels});
        if(req.method()==='GET'&&u.pathname==='/api/status'){
          assert.equal(u.searchParams.get('key'),info.sha256);
          refreshes.push(token);
          return reply({ok:true,version,results,task,busy:!!task?.running,resetToken:token});
        }
        assert.equal(req.method(),'POST');
        assert.equal(req.headers()['x-publisher'],'2');
        if(u.pathname==='/api/scan'){
          assert.equal(req.postDataJSON().dir,dir);
          return reply({ok:true,info});
        }
        // Never pass any request through. Upload, publish, account checks,
        // other endpoints and a second reset click all fail the test.
        assert.equal(u.pathname,'/api/reset');
        const body=req.postDataJSON();
        resets.push(body);
        assert.ok(expected,'reset without deliberate confirmation');
        assert.deepEqual(body,{scan:info.scan,platforms:expected,resetToken:token});
        expected=null;
        if(scenario==='rejected')return reply({ok:false,err:'任务状态已改变，请先核对'},409);
        const stopped=!!task?.running;
        const cleared=body.platforms.filter(p=>results[p]);
        for(const p of cleared)delete results[p];
        task=null;
        token+='-next';
        return reply({ok:true,cleared,stopped,archive:'/模拟归档/第03集'});
      }catch(e){errors.push(e.message);console.error(req.method(),u.pathname,e.message);return route.abort();}
    });
    const tab=p=>page.locator('[data-tab="'+p+'"]');
    const choice=p=>page.locator('[data-select="'+p+'"]');
    const checkLock=async(p,locked)=>{
      assert.equal(await choice(p).isDisabled(),locked,'lock on '+p);
      await tab(p).click();
      assert.equal(await page.isDisabled('#onePrep'),locked,p+' prepare');
      assert.equal(await page.isDisabled('#onePub'),locked,p+' publish');
    };
    const completeBiliMetadata=async()=>{
      await tab('bilibili').click();
      assert.ok(await choice('bilibili').isEnabled(),'没有回执，不应锁定平台');
      assert.ok(await page.isDisabled('#onePrep'),'声明缺失时不允许填表');
      assert.match(await page.innerText('#needs'),/创作声明/);
      await page.selectOption('#declaration','内容无需标注');
      assert.ok(await page.isEnabled('#onePrep'),'缺分区时可保留原页补选');
      assert.ok(await page.isDisabled('#onePub'),'缺分区时不可自动发布');
      await page.fill('#categoryName','人工智能');
    };
    const open=async()=>{
      await page.click('#clearJobs');
      await page.locator('#clearDialog[open]').waitFor();
      assert.ok((await page.textContent('#clearVideo')).includes(videoName));
      assert.equal(await page.evaluate(()=>document.activeElement.id),'clearCancel');
    };
    const cancel=async()=>{
      await page.click('#clearCancel');
      await page.locator('#clearDialog').waitFor({state:'hidden'});
      assert.deepEqual(resets,[]);
    };
    const confirm=async platforms=>{
      expected=platforms;
      await page.click(platforms.length===1?'#clearOne':'#clearAll');
      await page.locator('#clearDialog').waitFor({state:'hidden'});
      await page.waitForFunction(ids=>ids.every(id=>
        document.querySelector('[data-select="'+id+'"]')?.disabled===false),platforms);
      assert.ok(refreshes.includes(token),'refresh status after reset');
      assert.match(await page.innerText('#clearResult'),/已备份/);
      assert.match(await page.innerText('#clearResult'),/未重新上传或发布/);
      assert.ok(await page.isDisabled('#execute'));
      assert.equal(await page.locator('#batch button').count(),1);
      assert.equal(expected,null);
      assert.deepEqual(errors,[]);
    };
    await page.goto(origin+'/?dir='+encodeURIComponent(dir));
    assert.equal(await page.textContent('header small'),version);
    await page.locator('#workspace').waitFor();
    await checkLock('douyin',true);
    assert.match(await tab('douyin').innerText(),/待核实/);
    await checkLock('tencent',true);
    if(scenario==='running'){
      await open();
      assert.match(await page.innerText('#clearDialog'),/停止|终止|中止/);
      assert.ok(await page.isDisabled('#clearOne')||await page.isHidden('#clearOne'));
      await cancel();
      assert.equal(task.running,true);
      await open();
      await confirm(order);
      assert.equal(resets.length,1);
      assert.match(await page.innerText('#clearResult'),/任务已停止/);
      await completeBiliMetadata();
      for(const p of order)await checkLock(p,false);
    }else if(scenario==='status-changed'){
      // A poll while the dialog is open must not silently authorize a different task.
      await open();
      token='changed-during-dialog';
      results.douyin={state:'received',id:'new-receipt'};
      await page.waitForFunction(()=>document.querySelector('[data-tab="douyin"]').textContent.includes('已受理'));
      await page.click('#clearAll');
      await page.getByText(/任务状态已改变/).first().waitFor();
      assert.deepEqual(resets,[]);
      await checkLock('douyin',true);
      await checkLock('tencent',true);
    }else if(scenario==='rejected'){
      await open();
      expected=['tencent'];
      await page.click('#clearOne');
      await page.getByText(/任务状态已改变/).first().waitFor();
      assert.equal(resets.length,1);
      assert.ok(await choice('douyin').isDisabled());
      assert.ok(await choice('tencent').isDisabled());
    }else{
      await completeBiliMetadata();
      await checkLock('bilibili',false);
      await page.fill('#desc',edited);
      await checkLock('tencent',true);
      await open();
      await cancel();
      await checkLock('douyin',true);
      await checkLock('tencent',true);
      await open();
      await confirm(['tencent']);
      assert.equal(resets.length,1);
      await checkLock('tencent',false);
      assert.equal(await page.inputValue('#desc'),info.platforms.tencent.desc);
      await page.fill('#title','视频号独立改稿');
      await checkLock('douyin',true);
      await checkLock('kuaishou',true);
      await checkLock('bilibili',false);
      assert.equal(await page.inputValue('#desc'),edited);
      assert.equal(await page.inputValue('#categoryName'),'人工智能');
      assert.equal(await page.inputValue('#declaration'),'内容无需标注');
      await tab('douyin').click();
      await open();
      await confirm(order);
      assert.equal(resets.length,2);
      for(const p of order)await checkLock(p,false);
      await tab('tencent').click();
      assert.equal(await page.inputValue('#title'),'视频号独立改稿');
      await tab('bilibili').click();
      assert.equal(await page.inputValue('#desc'),edited);
    }
    assert.deepEqual(errors,[]);
    assert.equal(ctx.pages().length,1);
    assert.equal(new URL(page.url()).origin,origin);
    await ctx.close();
    console.log('PASS reset UI',scenario);
  }
} finally {
  await browser.close();
}
