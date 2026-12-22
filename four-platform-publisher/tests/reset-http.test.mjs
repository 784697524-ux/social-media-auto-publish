import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {checkEnv} from '../server/publish.mjs';

const project=fileURLToPath(new URL('../',import.meta.url));
const platforms=['douyin','kuaishou','tencent','bilibili'];
// The isolated test server sees only a disposable HOME and simulated worker.
// Copy the server instead of changing how production resolves its job store.
async function isolate(t){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'清空发布状态 '));
  const dir=path.join(home,'第03集');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir,'成片.mp4'),'offline only');
  fs.writeFileSync(path.join(dir,'文案.md'),'标题：离线重置测试用稿');
  for(const [name,w,h] of [['竖图',3,4],['横图',4,3]]){
    const b=Buffer.alloc(24); b.write('89504e470d0a1a0a',0,'hex');b.write('IHDR',12);
    b.writeUInt32BE(w*200,16);b.writeUInt32BE(h*200,20);
    fs.writeFileSync(path.join(dir,name+'.png'),b);
  }
  fs.cpSync(path.join(project,'server'),path.join(home,'server'),{recursive:true});
  fs.symlinkSync(path.join(project,'runtime'),path.join(home,'runtime'),'dir');
  fs.writeFileSync(path.join(home,'publish.sh'),[
    'set -eu','cat >/dev/null','sleep 25 &','worker=$!',
    'echo "$$ $worker" > "$HOME/pids"','wait "$worker"','touch "$HOME/late-write"'
  ].join('\n'));
  const python=checkEnv().python;assert.ok(python);
  const proc=spawn(process.execPath,['server/index.mjs'],{cwd:home,
    env:{...process.env,HOME:home,MC_PORT:'0',MC_STATE_DIR:home,SAU_VENV:path.dirname(path.dirname(python))}});
  t.after(async()=>{
    if(proc.exitCode===null){const closed=once(proc,'close');proc.kill();await closed;}
    fs.rmSync(home,{recursive:true,force:true});
  });
  proc.stderr.on('data',c=>process.stderr.write(c));
  const port=await new Promise((resolve,reject)=>{
    proc.stdout.on('data',s=>{const m=String(s).match(/MC_PORT=(\d+)/);if(m)resolve(m[1]);});
    proc.once('exit',()=>reject(Error('测试服务启动失败')));
  });
  const base='http://127.0.0.1:'+port;
  const post=async(route,data)=>fetch(base+'/api/'+route,{method:'POST',headers:{
    'Content-Type':'application/json','X-Publisher':'2',Origin:base},body:JSON.stringify(data)});
  const scan=async()=> (await (await post('scan',{dir})).json()).info;
  const info=await scan(),key=info.sha256;
  const status=async(k=key)=>(await fetch(base+'/api/status?key='+k)).json();
  const job=path.join(home,'.local/share/social-publish/jobs',key);
  fs.mkdirSync(job,{recursive:true});
  const summary=path.join(job,'summary.json');
  const channels={};
  for(const p of ['tencent','douyin']){
    const receipt=path.join(job,p+'-fake.json');
    channels[p]={receipt,fingerprint:'offline',state:p==='douyin'?'uncertain':'confirmation_required'};
    fs.writeFileSync(receipt,'{}');
  }
  fs.writeFileSync(summary,JSON.stringify({schema:'social-publish/1',video_sha256:key,channels}));
  const reset=(resetToken,targets=platforms,id=info.scan)=>post('reset',{scan:id,resetToken,platforms:targets});
  return {home,info,job,summary,post,status,scan,reset};
}

test('原片级重置需要最新快照，单清视频号保留抖音，全部重置归档且不改原片',{timeout:20000},async t=>{
  const {home,info,job,summary,status,reset}=await isolate(t);
  const initial=await status();
  assert.equal(initial.results.douyin.state,'uncertain');
  assert.equal(initial.results.tencent.state,'confirmation_required');
  assert.equal((await reset(initial.resetToken,['../'])).status,400);
  assert.equal((await reset(initial.resetToken,[],info.scan)).status,400);
  assert.equal((await reset(initial.resetToken,platforms,'expired')).status,400);
  fs.appendFileSync(summary,'\n');
  assert.equal((await reset(initial.resetToken)).status,409);
  const before=fs.readFileSync(summary);
  const {resetToken}=await status();
  const pair=await Promise.all([reset(resetToken,['tencent']),reset(resetToken,['tencent'])]);
  assert.deepEqual(pair.map(v=>v.status).sort(),[200,409]);
  const result=await pair.find(v=>v.ok).json();
  assert.deepEqual(result.cleared,['tencent']);assert.equal(result.stopped,false);
  assert.ok(result.archive.startsWith(home));
  assert.deepEqual(fs.readFileSync(path.join(result.archive,'summary.json')),before);
  assert.ok(fs.existsSync(path.join(job,'douyin-fake.json')));
  assert.deepEqual(Object.keys((await status()).results),['douyin']);
  const fresh=(await status()).resetToken;
  fs.writeFileSync(info.video,'replacement');
  assert.equal((await reset(fresh)).status,400);
  assert.equal((await status()).results.douyin.state,'uncertain');
  fs.writeFileSync(info.video,'offline only');
  const all=await (await reset(fresh)).json();
  assert.deepEqual(all.cleared,['douyin']);
  assert.deepEqual((await status()).results,{});
  assert.equal(fs.readFileSync(info.video,'utf8'),'offline only');
  assert.ok(!fs.existsSync(path.join(home,'pids')));
});

test('停止整批时终止该组父子进程，拒绝跨原片和单端误停，回执和运行状态一并释放',{timeout:20000},async t=>{
  const {home,info,post,status,reset,scan}=await isolate(t);
  fs.writeFileSync(info.video,'another');
  const other=await scan();
  fs.writeFileSync(info.video,'offline only');
  const stale={scan:info.scan,mode:'dry',targets:{tencent:info.platforms.tencent}};
  assert.equal((await post('run',stale)).status,400);
  const fresh=await scan();
  assert.equal((await post('run',{...stale,scan:fresh.scan})).status,202);
  const file=path.join(home,'pids');
  for(let i=0;i<60&&!fs.existsSync(file);i++)await delay(50);
  const pids=fs.readFileSync(file,'utf8').trim().split(' ').map(Number);
  const {task,resetToken}=await status();
  assert.ok(task.running);
  assert.equal((await reset((await status(other.sha256)).resetToken,platforms,other.scan)).status,409);
  assert.equal((await reset(resetToken,['tencent'])).status,409);
  assert.ok(pids.every(pid=>pid>1&&process.kill(pid,0)));
  const done=await (await reset(resetToken)).json();
  assert.equal(done.stopped,true,JSON.stringify(done));
  assert.ok(!fs.existsSync(path.join(home,'late-write')));
  for(const pid of pids)assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
  const after=await status();
  assert.equal(after.busy,false);assert.equal(after.task,undefined);assert.deepEqual(after.results,{});
  assert.equal((await reset(resetToken)).status,409);
});
