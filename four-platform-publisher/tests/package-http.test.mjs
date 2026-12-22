// Local loopback and synthetic files by default. HTTP state and the job store
// live in a temporary HOME. No account, chooser, browser or upload API.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {scanFolder} from '../server/scan.mjs';
import {addCover,checkMedia,rememberMedia} from '../server/media.mjs';

const project=fileURLToPath(new URL('../',import.meta.url));
const bytes=Buffer.from('0123456789abcdef');
const biliTitle='离线测试，如何保留完整标题？30秒展示 AI 短剧';
const key=createHash('sha256').update(bytes).digest('hex');
const makePng=(w,h)=>{
  const b=Buffer.alloc(24);
  b.write('89504e470d0a1a0a',0,'hex');b.write('IHDR',12);b.writeUInt32BE(w,16);b.writeUInt32BE(h,20);
  return b;
};
function fixture(t){
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'本地预览 ')));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const dir=path.join(home,"素材包 ' 100%");
  const write=(f,b)=>{
    const file=path.join(dir,f);
    fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,b);
    return file;
  };
  const video=write('01_成片/建议发布.mp4',bytes);
  const cover=write('02_封面/竖图.png',makePng(1080,1440));
  const backup=write('06_视频备份/原始视频.mp4',Buffer.alloc(1024,42));
  write('00_先看这里.txt','本片是AI生成情景短剧，金额和单据皆为剧情设定。');
  for(const p of ['抖音','快手','视频号','B站']){
    const title=p==='B站'?biliTitle:p+'模拟离线测试';
    write('03_标题与话题/'+p+'.txt','标题：'+title+'\n简介：AI 生成情景演示，非真实案例。\n话题：#AI #演示');
  }
  return {home,dir,write,video,cover,backup};
}
async function service(t,home){
  const child=spawn(process.execPath,['server/index.mjs'],{cwd:project,env:{
    ...process.env,HOME:home,MC_STATE_DIR:home,MC_PORT:'0',npm_config_offline:'true',
    SAU_VENV:process.env.SAU_VENV||path.join(project,'四平台发布.app/Contents/Resources/venv')
  }});
  const ended=once(child,'close');
  t.after(async()=>{if(child.exitCode===null)child.kill();await ended;});
  const port=await new Promise((resolve,reject)=>{
    let output='';
    child.stdout.on('data',chunk=>{
      output+=chunk;
      const m=output.match(/MC_PORT=(\d+)\n/);
      if(m)resolve(Number(m[1]));
    });
    child.once('exit',()=>reject(Error('测试服务提前退出')));
  });
  const get=(route,opts)=>fetch('http://127.0.0.1:'+port+route,{...opts,redirect:'error'});
  const scan=(dir,video)=>get('/api/scan',{method:'POST',body:JSON.stringify({dir,video}),
    headers:{'content-type':'application/json','x-publisher':'2'}});
  return {get,scan};
}
test('资料包 HTTP 预览限于扫描结果，支持 HEAD、整段与范围读取',{timeout:24000},async t=>{
  const {home,dir,video,cover,backup,write}=fixture(t);
  const {get,scan}=await service(t,home);
  const {info}=await (await scan(dir)).json();
  const nested=await (await scan(path.dirname(video))).json();
  assert.equal(info.sha256,key);assert.equal(nested.info.sha256,key);
  assert.equal(info.video,video);assert.equal(info.covers[0].file,cover);
  const status=await (await get('/api/status?key='+key)).json();
  assert.equal(status.busy,false);assert.deepEqual(status.results,{});
  assert.equal((await scan(dir,backup)).status,400);
  const url='/api/video?scan='+info.scan, pic='/api/cover?scan='+info.scan;
  for(const [route,mime,file] of [[url,'video/mp4',video],[pic+'&i=0','image/png',cover]]){
    const head=await get(route,{method:'HEAD'});
    assert.equal(head.status,200);assert.equal(head.headers.get('content-type'),mime);
    assert.equal(Number(head.headers.get('content-length')),fs.statSync(file).size);
    assert.equal(head.headers.get('accept-ranges'),'bytes');assert.equal((await head.arrayBuffer()).byteLength,0);
    const full=await get(route);
    assert.equal(full.status,200);assert.deepEqual(Buffer.from(await full.arrayBuffer()),fs.readFileSync(file));
  }
  for(const [range,expected,start,end] of [['1-3','123',1,3],['12-','cdef',12,15],['-2','ef',14,15],['14-99','ef',14,15]]){
    const r=await get(url,{headers:{range:'bytes='+range}});
    assert.equal(r.status,206);assert.equal(r.headers.get('content-range'),'bytes '+start+'-'+end+'/16');
    assert.equal(await r.text(),expected);
  }
  for(const range of ['bytes=16-','bytes=5-2','bytes=-0','bytes=0-1,3-4','bad']){
    const r=await get(url,{headers:{range}});
    assert.equal(r.status,416);assert.equal(r.headers.get('content-range'),'bytes */16');
  }
  for(const suffix of ['', '&i=-1','&i=00','&i=1','&i=0.0','&i=../06','&path='+encodeURIComponent(backup)])
    assert.equal((await get(pic+suffix)).status,400);
  assert.equal((await get('/api/video?scan=unknown')).status,400);
  assert.equal((await get(url,{headers:{Origin:'https://example.invalid'}})).status,403);
  const ignored=await get(url+'&path='+encodeURIComponent(backup));
  assert.equal(ignored.status,200);assert.equal(await ignored.text(),bytes.toString());
  const alternative=write('01_成片/第二版_建议发布.mp4','second');
  const ambiguous=(await (await scan(dir)).json()).info;
  assert.equal(ambiguous.video,null);assert.equal(ambiguous.sha256,null);
  assert.equal((await get('/api/video?scan='+ambiguous.scan)).status,400);
  const manual=(await (await scan(dir,alternative)).json()).info;
  assert.equal(manual.video,alternative);
  assert.equal(manual.sha256,createHash('sha256').update('second').digest('hex'));
  assert.equal(await (await get('/api/video?scan='+manual.scan)).text(),'second');
  // A new inode must never satisfy the original scan even if contents match.
  fs.renameSync(video,video+'.old');fs.writeFileSync(video,bytes);
  assert.equal((await get(url)).status,400);
  fs.renameSync(cover,cover+'.old');fs.symlinkSync(backup,cover);
  assert.equal((await get(pic+'&i=0')).status,400);
  assert.equal((await get(pic+'&i=0',{method:'HEAD'})).status,400);
});
test('手选封面需比例正确，手改文案、链接、替换图片或改动原片都失效',t=>{
  const {dir,write,video}=fixture(t);
  const info=scanFolder(dir);
  rememberMedia(info);
  const wide=write('其他/横图.png',makePng(1440,1080));
  const wrong=write('其他/正方形.png',makePng(1024,1024));
  const linked=path.join(dir,'同名.png');fs.symlinkSync(wide,linked);
  assert.throws(()=>addCover(info,wrong,true),/横/);
  assert.throws(()=>addCover(info,wide,false),/竖/);
  assert.throws(()=>addCover(info,linked,true),/链接/);
  assert.equal(info.covers.length,1);
  assert.equal(addCover(info,wide,true),1);assert.equal(addCover(info,wide,true),1);
  assert.equal(info.covers.length,2);assert.equal(info.covers[1].manual,true);
  checkMedia(info,{bilibili:{cover:wide}});
  const copyFile=info.platforms.kuaishou.copyFile;
  fs.appendFileSync(copyFile,'!');assert.throws(()=>checkMedia(info,{kuaishou:{copyFile}}),/变化/);
  fs.appendFileSync(wide,'!');assert.throws(()=>checkMedia(info,{bilibili:{cover:wide}}),/变化/);
  assert.throws(()=>checkMedia(info,{douyin:{landscape:wrong}}),/变化/);
  fs.appendFileSync(video,'!');assert.throws(()=>checkMedia(info,{}),/变化/);
});

// Load the pure planner with a disposable ledger for this module instance.
// No mode other than dry is sent to a server or executed by a runner.
async function planner(home){
  const saved=process.env.HOME;
  try{
    process.env.HOME=home;
    assert.equal(os.homedir(),home);
    return await import('../server/publish.mjs?package-test='+encodeURIComponent(home));
  }finally{
    if(saved===undefined)delete process.env.HOME;else process.env.HOME=saved;
  }
}
test('离线计划保留四端 AI 标识，不接受误选原创、错误专稿、错误封面或漏写正文',async t=>{
  const {home,dir,write}=fixture(t);
  const {buildPayload}=await planner(home);
  const info={...scanFolder(dir),sha256:key};
  const targets=structuredClone(info.platforms);
  targets.bilibili.extra={tid:'249'};
  const dry=changes=>buildPayload(info,{mode:'dry',aiGenerated:false,targets:{...targets,...changes}});
  assert.ok(!dry().targets.bilibili.landscape);
  const plan=(mode,form)=>buildPayload(info,{mode,targets:{bilibili:form}}).targets.bilibili;
  const noCover={...targets.bilibili,extra:{categoryName:'人工智能'}};
  assert.equal(plan('prepare',noCover).categoryName,'人工智能');
  assert.equal(plan('prepare',{...noCover,extra:{}}).tid,undefined);
  assert.throws(()=>plan('publish',noCover),/横版/);
  rememberMedia(info);
  const wide=write('手选/横图.png',makePng(1440,1080));
  addCover(info,wide,true);targets.bilibili.cover=wide;
  const named={...noCover,cover:wide,tags:['一','二','三','四','五']};
  assert.equal(plan('publish',named).categoryName,'人工智能');
  assert.equal(plan('publish',named).tid,undefined);
  assert.throws(()=>plan('publish',{...named,extra:{}}),/分区/);
  assert.throws(()=>plan('publish',{...named,extra:{categoryName:'249'}}),/分区/);
  assert.throws(()=>plan('publish',{...named,tags:[...named.tags,'六']}),/话题/);
  assert.throws(()=>plan('prepare',{...named,cover:targets.kuaishou.cover}),/4:3/);
  const data=dry().targets;
  assert.equal(Object.keys(data).length,4);
  for(const [p,item] of Object.entries(data)){
    assert.equal(item.aiGenerated,true);assert.equal(item.title,targets[p].title);
    assert.equal(item.desc,targets[p].desc);
  }
  assert.equal(data.tencent.autoOriginal,false);assert.equal(data.tencent.directIfOffered,false);
  assert.equal(data.bilibili.declaration,'含AI生成内容');
  assert.equal(data.bilibili.title,biliTitle.slice(0,15));
  const bili=title=>dry({bilibili:{...targets.bilibili,title}}).targets.bilibili.title;
  assert.equal(bili('字'.repeat(14)+'？'),'字'.repeat(14)+'？');
  assert.throws(()=>bili('字'.repeat(15)+'？'),/标题/);
  for(const title of ['   ','标题\n第二行','含有\u202e控制字符'])
    assert.throws(()=>bili(title),/标题/);
  for(const extra of [{originalChoice:'auto'},{originalChoice:'direct'},{requireOriginal:true}])
    assert.throws(()=>dry({tencent:{...targets.tencent,extra}}),/原创/);
  assert.throws(()=>dry({tencent:{...targets.tencent,copyFile:targets.douyin.copyFile}}),/文案/);
  assert.throws(()=>dry({douyin:{...targets.douyin,desc:''}}),/说明|正文/);
  assert.throws(()=>dry({kuaishou:{...targets.kuaishou,cover:wide}}),/3:4/);
  assert.throws(()=>dry({bilibili:{...targets.bilibili,extra:{tid:249,declaration:'含虚构演绎内容'}}}),/AI/);
});
test('临时回执隔离，已填表、点击未核实、声明证据不足、孤立回执均防重',async t=>{
  const {home,dir}=fixture(t);
  const {buildPayload,receipts}=await planner(home);
  const info={...scanFolder(dir),sha256:key};
  const jobs=path.join(home,'.local/share/social-publish/jobs',key);
  fs.mkdirSync(jobs,{recursive:true});
  const save=(filename,data)=>fs.writeFileSync(path.join(jobs,filename),JSON.stringify(data));
  const channels={
    douyin:{state:'clicked',prepare:false,stage:'clicked',ai_required:true,ai_declared:true,ai_label:'内容由AI生成'},
    kuaishou:{state:'prepared',prepare:true},
    tencent:{state:'received',ai_required:true,ai_declared:false}
  };
  const summary=()=>save('summary.json',{schema:'social-publish/1',video_sha256:key,channels});
  for(const [p,item] of Object.entries(channels)){
    item.fingerprint='a'.repeat(64);
    item.receipt=path.join(jobs,p+'-'+'a'.repeat(32)+'.json');
    save(path.basename(item.receipt),{ok:true});
  }
  const orphan='bilibili-'+('b'.repeat(32))+'.json';
  summary();save(orphan,{ok:true});
  const got=receipts(key);
  assert.equal(got.douyin.state,'clicked');assert.equal(got.douyin.aiDeclared,true);
  assert.equal(got.douyin.aiLabel,'内容由AI生成');
  assert.equal(got.kuaishou.state,'prepared');assert.equal(got.kuaishou.mode,'prepare');
  assert.equal(got.tencent.state,'uncertain');assert.equal(got.bilibili.state,'uncertain');
  for(const p of Object.keys(info.platforms)){
    assert.equal(got[p].globalConflict,true);
    // Only construct an in-memory rejected plan. No launch function is used.
    assert.throws(()=>buildPayload(info,{mode:'publish',targets:{[p]:info.platforms[p]}}),/已有记录/);
  }
  const {fingerprint,receipt:file}=channels.douyin;
  const receipt=path.basename(file);
  channels.douyin={state:'not_submitted',fingerprint,receipt:file};
  summary();
  save(receipt,{ok:false,submitted:false,stage:'open',err:'no_login'});
  assert.equal(receipts(key).douyin.state,'uncertain');
  fs.unlinkSync(path.join(jobs,orphan));
  save(receipt,{ok:false,submitted:false,fields:{title:'已经上传'}});
  assert.equal(receipts(key).douyin.state,'uncertain');
  save(receipt,{ok:false,submitted:false,stage:'ai_declaration',err:'ai_declaration_unverified'});
  assert.equal(receipts(key).douyin.state,'uncertain');
  save(receipt,{ok:false,submitted:false,stage:'open',err:'upload_control_missing'});
  assert.equal(receipts(key).douyin.state,'not_submitted');
  save(receipt,{ok:false,submitted:false,stage:'open',err:'no_login'});
  assert.equal(receipts(key).douyin.state,'not_submitted');
  const unknown='unknown-'+'c'.repeat(32)+'.json';
  save(unknown,{ok:true});
  assert.equal(receipts(key).bilibili.resetBlocked,true);
  fs.unlinkSync(path.join(jobs,unknown));
  for(const field of ['receipt','fingerprint']){
    channels.douyin={state:'not_submitted',fingerprint,receipt:file};
    delete channels.douyin[field];summary();
    const records=receipts(key);
    assert.equal(records.douyin.state,'uncertain');
    assert.equal(records.bilibili.globalConflict,true);
    assert.equal(records.bilibili.resetBlocked,true);
  }
  fs.writeFileSync(path.join(jobs,'summary.json'),'{');
  const corrupt=receipts(key);
  for(const p of Object.keys(info.platforms)){
    assert.equal(corrupt[p].state,'uncertain');assert.equal(corrupt[p].resetBlocked,true);
  }
});

if(process.env.MC_TEST_PACKAGE)test('真实资料包只读检查，根目录和成片目录指向同一建议稿、竖图和平台专稿',{timeout:24000},async t=>{
  const {home}=fixture(t);
  const {scan,get}=await service(t,home);
  const root=fs.realpathSync(process.env.MC_TEST_PACKAGE);
  const {info}=await (await scan(root)).json();
  const second=(await (await scan(path.dirname(info.video))).json()).info;
  assert.equal(info.video,second.video);assert.equal(info.sha256,second.sha256);
  assert.equal(info.sha256,createHash('sha256').update(fs.readFileSync(info.video)).digest('hex'));
  assert.match(path.basename(info.video),/建议发布/);
  assert.equal(info.aiGenerated,true);assert.equal(info.fictional,true);assert.equal(info.financialFiction,true);
  assert.equal(info.covers.length,1);assert.deepEqual(info.covers,second.covers);
  assert.deepEqual([info.covers[0].w,info.covers[0].h],[1080,1440]);
  assert.equal(info.copies.length,4);assert.deepEqual(info.platforms,second.platforms);
  for(const [p,name] of Object.entries({douyin:'抖音',kuaishou:'快手',bilibili:'B站'})){
    const item=info.platforms[p];assert.equal(item.copyName,name+'.txt');
    assert.ok(item.originalTitle&&item.desc&&item.originalTags.length);
    assert.doesNotMatch(item.desc,/可复制正文|发布时另勾选|不粘贴进正文/);
  }
  assert.equal(info.platforms.tencent.copyFile,null);
  assert.equal(info.platforms.bilibili.title,'同一张发票，为什么差点付两次？30秒看懂AI怎么拦单');
  assert.equal(info.platforms.bilibili.title,info.platforms.bilibili.originalTitle);
  const head=await get('/api/video?scan='+info.scan,{method:'HEAD'});
  assert.equal(head.status,200);
  assert.equal(Number(head.headers.get('content-length')),fs.statSync(info.video).size);
  const thumb=await get('/api/cover?scan='+second.scan+'&i=0',{headers:{range:'bytes=0-7'}});
  assert.equal(thumb.status,206);
  assert.equal(Buffer.from(await thumb.arrayBuffer()).toString('hex'),'89504e470d0a1a0a');
});

test('损坏回执不会下发清空令牌，旧令牌也不能解锁',{timeout:20000},async t=>{
  const {home,dir}=fixture(t);
  const {scan,get}=await service(t,home);
  const {info}=await (await scan(dir)).json();
  const status=async()=> (await get('/api/status?key='+info.sha256)).json();
  const before=await status();
  const jobs=path.join(home,'.local/share/social-publish/jobs',info.sha256);
  fs.mkdirSync(jobs,{recursive:true});
  fs.writeFileSync(path.join(jobs,'unknown.json'),'{}');
  const after=await status();
  assert.equal(after.resetToken,undefined);
  for(const p of Object.keys(info.platforms))assert.equal(after.results[p].resetBlocked,true);
  const response=await get('/api/reset',{method:'POST',headers:{'content-type':'application/json','x-publisher':'2'},
    body:JSON.stringify({scan:info.scan,platforms:['tencent'],resetToken:before.resetToken})});
  assert.equal(response.status,409);
  assert.equal(fs.readFileSync(path.join(jobs,'unknown.json'),'utf8'),'{}');
});

if(process.env.MC_TEST_PACKAGE)test('实包抖音快手离线检查及四端模拟补齐后 Python 计划，B 站原题逐字核验',{timeout:20000},async t=>{
  const {home}=fixture(t);
  const {scan,get}=await service(t,home);
  const {info}=await (await scan(process.env.MC_TEST_PACKAGE)).json();
  const {douyin,kuaishou,tencent,bilibili}=info.platforms;
  const call=await get('/api/run',{method:'POST',headers:{'content-type':'application/json','x-publisher':'2'},
    body:JSON.stringify({mode:'dry',scan:info.scan,targets:{douyin,kuaishou}})});
  assert.equal(call.status,202);
  let state;
  for(let n=0;n<80;n++){
    state=await (await get('/api/status?key='+info.sha256)).json();
    if(!state.busy)break;
    await new Promise(r=>setTimeout(r,100));
  }
  assert.equal(state.task.mode,'dry');assert.equal(state.task.passed,true,JSON.stringify(state.task));
  assert.deepEqual(state.results,{});
  // No 4:3 asset exists in the real package. Use a temporary header fixture for planning only.
  const wide=path.join(home,'仅测试比例.png');
  fs.writeFileSync(wide,makePng(1440,1080));
  info.covers.push({file:wide,w:1440,h:1080});
  const {buildPayload}=await import('../server/publish.mjs');
  const payload=buildPayload(info,{mode:'dry',targets:{douyin,kuaishou,
    tencent:{...tencent,title:'这18万为什么差点付两次',desc:'本片为 AI 生成的情景短剧，金额和单据均为剧情设定。'},
    bilibili:{...bilibili,cover:wide,extra:{tid:'249'}}}});
  assert.equal(payload.mode,'dry');
  const {spawnSync}=await import('node:child_process');
  const child=spawnSync('/bin/bash',['publish.sh','all','--desktop-json'],{cwd:project,encoding:'utf8',
    input:JSON.stringify(payload),timeout:10000,env:{...process.env,HOME:home,SAU_DIR:path.join(project,'runtime'),
      BILIBILI_THUMBNAIL:'',SAU_VENV:process.env.SAU_VENV||path.join(project,'四平台发布.app/Contents/Resources/venv')}});
  assert.equal(child.status,0,child.stderr);
  const {mode,channels,submitted}=JSON.parse(child.stdout);
  assert.equal(mode,'offline');assert.equal(submitted,false);
  assert.equal(channels.bilibili.title,'同一张发票，为什么差点付两次？30秒看懂AI怎么拦单');
  assert.equal(channels.bilibili.creation_declaration,'含AI生成内容');
  assert.equal(channels.tencent.auto_original,undefined);assert.equal(channels.tencent.require_original,undefined);
  for(const p of Object.keys(info.platforms)){
    assert.equal(channels[p].ai_generated,true);
    assert.equal(channels[p].file,info.video);
  }
  assert.equal(fs.existsSync(path.join(home,'.local/share/social-publish/jobs',info.sha256)),false);
});
