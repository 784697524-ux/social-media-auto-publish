import {SideBridge} from './adjacent_tab.mjs';
// Read-only reconciliation. Never navigate to the editor or call the upload bridge.
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import {accountName,checkEditors,readPosts} from './tencent_bridge.mjs';
import {scanPosts} from './tencent_records.mjs';
import {until} from './media_fields.mjs';
import {resolveContextId} from './opencli_profile.mjs';

let bridge;
try {
  const {file,fields}=JSON.parse(fs.readFileSync(0,'utf8'));
  const duration=Number(execFileSync('ffprobe',['-v','error','-show_entries','format=duration','-of','csv=p=0',file],{timeout:8000,encoding:'utf8'}));
  if(!Number.isFinite(duration)||duration<=0)throw Error('无法核对原片时长');
  bridge=new SideBridge();
  const url='https://channels.weixin.qq.com/platform/post/list';
  const page=await bridge.connect({session:'sau-tencent-review',contextId:resolveContextId()},url);
  await checkEditors(page);
  await until(()=>page.evaluate(expected=>{
    if(location.href.includes('login'))throw Error('视频号尚未登录');
    return location.origin+location.pathname===expected && !!document.querySelector('wujie-app')?.shadowRoot;
  },url),'视频号作品管理',35);
  const account=await until(()=>accountName(page),'视频号昵称',15);
  if(fields.verified_account&&account!==fields.verified_account)throw Error('当前视频号与原稿账号不一致');
  const tags=fields.topics||[];
  const data=await scanPosts(index=>readPosts(page,index),{title:fields.title,desc:fields.caption,duration,tags},{
    checkRow(row){
      if(tags.length && tags.every(t=>row.caption.includes('#'+t)) &&
        (!row.duration||Math.abs(row.duration-duration)<=2))throw Error('发现话题和时长相近的作品，请先核对，未解锁');
    }
  });
  if(data.candidates.length)throw Error('发现相似作品，请在作品管理中核对，未解锁');
  await checkEditors(page);
  if(await accountName(page)!==account)throw Error('视频号账号发生变化');
  console.log(JSON.stringify({clear:true,account,total:data.count}));
} catch(error) {
  console.error(String(error.message).slice(0,240));
  process.exitCode=1;
} finally {
  await bridge?.close();
}
