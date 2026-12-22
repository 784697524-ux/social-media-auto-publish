import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';

test('独立 HTTP 服务，带参数首页、跨站拒绝、四端离线检查与双击拦截',{timeout:28000},async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'四平台 100% '));
  const proc=spawn(process.execPath,['server/index.mjs'],{env:{...process.env,MC_PORT:'0',MC_STATE_DIR:dir}});
  t.after(async()=>{if(proc.exitCode===null){proc.kill();await once(proc,'close');}fs.rmSync(dir,{recursive:true,force:true});});
  proc.stderr.on('data',c=>process.stderr.write(c));
  const port=await new Promise((resolve,reject)=>{
    proc.stdout.on('data',chunk=>{const match=String(chunk).match(/MC_PORT=(\d+)/);if(match)resolve(match[1]);});
    proc.once('exit',()=>reject(Error('服务未启动')));
  });
  const base='http://127.0.0.1:'+port;
  const post=(route,data,headers={})=>fetch(base+route,{method:'POST',headers:{'Content-Type':'application/json','X-Publisher':'2',...headers},body:JSON.stringify(data)});
  assert.equal((await fetch(base+'/?dir='+encodeURIComponent(dir))).status,200);
  assert.equal((await post('/api/scan',{dir},{Origin:'https://example.net'})).status,403);
  assert.equal((await post('/api/publish-one',{})).status,404);
  fs.writeFileSync(path.join(dir,'原片.mp4'),'not a real clip');
  fs.writeFileSync(path.join(dir,'文案.md'),'标题：离线演练标题\n话题：#测试');
  for(const [name,w,h] of [['竖图',3,4],['横图',4,3]]){
    const b=Buffer.alloc(24);b.write('89504e470d0a1a0a',0,'hex');b.write('IHDR',12);b.writeUInt32BE(w*200,16);b.writeUInt32BE(h*200,20);
    fs.writeFileSync(path.join(dir,name+'.png'),b);
  }
  const {info}=await (await post('/api/scan',{dir})).json();
  const data={mode:'dry',scan:info.scan,targets:info.platforms};
  data.targets.tencent.extra={originalChoice:'auto'};
  data.targets.bilibili.extra={tid:'249',declaration:'含AI生成内容'};
  const conflict=await post('/api/run',data);
  assert.equal(conflict.status,400);
  assert.match((await conflict.json()).err,/AI 生成稿不能启用原创/);
  data.targets.tencent.extra.originalChoice='ask';
  const responses=await Promise.all([post('/api/run',data),post('/api/run',data)]);
  assert.deepEqual(responses.map(r=>r.status).sort(),[202,409]);
  for(let i=0;i<55;i++){
    const status=await (await fetch(base+'/api/status?key='+info.sha256)).json();
    if(!status.busy){
      assert.equal(status.task.passed,true,JSON.stringify(status.task));assert.deepEqual(status.results,{});return;
    }
    await delay(200);
  }
  assert.fail('离线检查超时');
});
