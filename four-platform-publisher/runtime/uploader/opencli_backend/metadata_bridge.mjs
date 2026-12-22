import {SideBridge} from './adjacent_tab.mjs';
import fs from 'node:fs';
import {validateFields,fillDouyin,setDouyinCovers,fillBilibili,setBilibiliCover,clickText,until,sleep} from './media_fields.mjs';
const a=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
const out=r=>console.log('RESULT:'+JSON.stringify(r));
let submitted=false;const bridge=new SideBridge();
try{
 validateFields(a);
 if(!['douyin','bilibili'].includes(a.platform))throw new Error('该平台尚未核实已发作品编辑入口');
 if(a.platform==='douyin'&&!/^\d+$/.test(a.workId)||a.platform==='bilibili'&&!/^BV[\da-zA-Z]+$/.test(a.workId))throw new Error('作品ID无效');
 const url=a.platform==='douyin'?`https://creator.douyin.com/creator-micro/content/post/video?mid=${a.workId}&enter_from=edit_item`:`https://member.bilibili.com/platform/upload/video/frame?type=edit&bvid=${a.workId}`;
 const page=await bridge.connect({session:a.session||'sau-'+a.platform+'-metadata',contextId:a.contextId,idleTimeout:1800000},url);
 await until(()=>page.evaluate(()=>!!document.querySelector('input[placeholder*=标题]')),'编辑表单');
 let fields;
 if(a.platform==='douyin')fields={...await fillDouyin(page,a),covers:await setDouyinCovers(page,a)};
 else fields={...await fillBilibili(page,a),cover:await setBilibiliCover(page,a.thumbnail)};
 if(a.prepareOnly){out({ok:true,prepared_only:true,fields,work_id:a.workId});}
 else {
  submitted=true;
  await clickText(page,a.platform==='douyin'?['提交修改']:['立即投稿']);
  const confirmation=await until(()=>page.evaluate(()=>{const t=document.body.innerText;return /修改成功|保存成功|稿件投递成功|投稿成功/.test(t)?t.match(/修改成功|保存成功|稿件投递成功|投稿成功/)[0]:/\/content\/manage|\/platform\/upload-manager/.test(location.href)?'returned_to_manage':null;}),'提交结果',90);
  out({ok:true,updated:true,work_id:a.workId,fields,confirmation,url:a.platform==='douyin'?`https://www.douyin.com/video/${a.workId}`:`https://www.bilibili.com/video/${a.workId}`});
 }
}catch(e){out({ok:false,err:submitted?'submission_uncertain':'metadata_failed',detail:e.message,submitted});process.exitCode=1;}
finally{await bridge.close();}
