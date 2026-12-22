import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {localScan,scanning,stopScan} from '../server/local-scan.mjs';
import {checkMedia} from '../server/media.mjs';

test('扫描超时和取消只终止识别工作进程，之后可重新扫描并校验文件',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'扫描演练'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.writeFileSync(path.join(dir,'测试.mp4'),'demo');
  const timed=localScan(dir,null,{timeoutMs:1});
  assert.ok(scanning());
  assert.throws(()=>localScan(dir),/另一份素材/);
  await assert.rejects(timed,/超时/);
  assert.ok(!scanning());
  const cancelled=localScan(dir);
  stopScan();
  await assert.rejects(cancelled,/已停止/);
  assert.ok(!scanning());
  const info=await localScan(dir);
  assert.equal(info.videoName,'测试.mp4');
  assert.doesNotThrow(()=>checkMedia(info,{}));
  fs.appendFileSync(info.video,'v2');
  assert.throws(()=>checkMedia(info,{}),/变化/);
  await assert.rejects(localScan('非绝对路径'),/完整路径/);
  assert.ok(!scanning());
});
