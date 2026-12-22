import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import {parseCopy,adaptCopyForPlatform,scanFolder} from '../server/scan.mjs';
import {parseLogin,buildPayload,digest} from '../server/publish.mjs';
import {parseListing,matches,scanPosts,findConfirmedPost} from '../runtime/uploader/opencli_backend/tencent_records.mjs';
const md='# 米家扫拖机器人 7 Max · 发布文案\n## 抖音 / 小红书\n标题：地面的事交给它\n话题：#扫地机器人 #米家 #银小泰 #智能家居\n---\n## B站\n标题：地面的事交给它\n话题：#扫地机器人 #米家 #银小泰 #智能家居';
test('双栏目海报不会混入平台名或分隔线',()=>{
  for(const p of ['douyin','tencent','bilibili','kuaishou']){
    const item=adaptCopyForPlatform(parseCopy(md,p),p);
    assert.equal(item.title,'地面的事交给它');assert.equal(item.desc,'');
    assert.deepEqual(item.tags,['扫地机器人','米家','银小泰','智能家居']);

  }
});
test('不同平台的正文和话题独立，保留正文中的标签词',()=>{
  const raw='## 抖音\n【标题】第一个标题\n这个话题很重要\n【话题】＃甲 ＃乙\n## B站\n标题：第二个标题\n正文：不要改标题\n标签：丙，丁';
  assert.equal(parseCopy(raw).desc,'这个话题很重要');
  assert.deepEqual(parseCopy(raw,'bilibili').tags,['丙','丁']);
  assert.equal(parseCopy(raw,'bilibili').desc,'不要改标题');
});
test('中文空格路径、封面按真实比例选择，复制改名指纹不变',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'四平台 2 '));
  t.after(()=>fs.rmSync(dir,{recursive:true}));
  fs.writeFileSync(path.join(dir,'a.mp4'),'placeholder');
  fs.writeFileSync(path.join(dir,'海报文案.md'),md);
  for(const [n,w,h] of [['标错4x3',1146,717],['竖图',1086,1448],['横图',1440,1080]]){
    const b=Buffer.alloc(24);b.write('89504e470d0a1a0a',0,'hex');b.write('IHDR',12);b.writeUInt32BE(w,16);b.writeUInt32BE(h,20);
    fs.writeFileSync(path.join(dir,n+'.png'),b);
  }
  const info=scanFolder(dir);
  assert.equal(info.platforms.bilibili.coverName,'横图.png');assert.equal(info.platforms.douyin.coverName,'竖图.png');
  assert.equal(info.platforms.douyin.landscape,info.platforms.bilibili.cover);
  fs.copyFileSync(info.video,path.join(dir,'改名.mp4'));
  assert.equal(await digest(info.video),await digest(path.join(dir,'改名.mp4')));
});
test('登录结果严格区分 invalid 和 valid',()=>{
  assert.equal(parseLogin('log\ninvalid\n'),'invalid');assert.equal(parseLogin('valid'),'valid');assert.equal(parseLogin('unavailable'),'error');
});
test('未明确选择动作、错误话题或缺少创作声明不能投稿',()=>{
  const info={video:'a',sha256:'a'.repeat(64),covers:[{file:'b'}]};
  const form={title:'足够长的标题',desc:'',tags:['a','b','c','d','e','f'],cover:'b'};
  assert.throws(()=>buildPayload(info,{targets:{douyin:form}}));
  assert.throws(()=>buildPayload(info,{mode:'publish',targets:{douyin:form}}),/话题/);
  assert.throws(()=>buildPayload(info,{mode:'publish',targets:{bilibili:{...form,tags:[],extra:{tid:249}}}}),/创作声明/);
});
const listing=list=>({data:{list,totalCount:list.length,continueFlag:false}});
const blank={objectId:'1',duration:39,desc:{shortTitle:[],description:''}};
const args={title:'六个字的标题',duration:61.16};
test('无文字旧稿保留编号，近似时长或无法比较会停止',()=>{
  const r=parseListing(listing([blank])).rows[0];
  assert.equal(matches(r,args),false);assert.equal(matches(r,{...args,duration:40}),true);
  assert.equal(matches(r,{...args,duration:0}),true);assert.equal(matches(r,args,true),false);
  assert.throws(()=>parseListing(listing([{objectId:'9'}])));
});
test('作品列表缺页或重页停止，只有匹配的新编号算受理',async()=>{
  const before=await scanPosts(()=>listing([blank]),args);
  assert.equal(before.ids.size,1);assert.equal((await findConfirmedPost(()=>listing([blank,{objectId:'2',title:args.title}]),before,args)).id,'2');
  await assert.rejects(scanPosts(()=>listing([blank,blank]),args));
  await assert.rejects(scanPosts(()=>({data:{list:[blank],totalCount:2,continueFlag:false}}),args));
});
import {confirmPublish} from '../runtime/uploader/opencli_backend/tencent_bridge.mjs';
test('视频号默认停在原创选择，只有明确选普通发表才点一次，协议不点',()=>{
  let n=0;
  const btn=(textContent,click)=>({textContent,click,getBoundingClientRect:()=>({height:20}),getAttribute:()=>null});
  const dlg={...btn(''),innerText:'声明原创的视频有机会获得广告分成',querySelectorAll:()=>[btn('直接发表',()=>n++),btn('声明原创',()=>assert.fail())]};
  globalThis.location=new URL('https://channels.weixin.qq.com/platform/post/create');
  globalThis.document={querySelector:()=>null,querySelectorAll:()=>[dlg]};
  try{
    assert.equal(confirmPublish(),'original_choice');assert.equal(n,0);
    assert.equal(confirmPublish(true),'confirmed');assert.equal(n,1);
    dlg.innerText+=' 我已阅读并同意';assert.equal(confirmPublish(true),'original_terms');assert.equal(n,1);
  }finally{delete globalThis.location;delete globalThis.document;}
});
test('视频号自动原创独立路由，准备模式不会写入声明',()=>{
  const info={video:'fake.mp4',sha256:'b'.repeat(64),covers:[{file:'test.png'}]};
  const get=(mode,originalChoice)=>buildPayload(info,{mode,targets:{tencent:{
    title:'本地模拟原创测试',tags:[],cover:'test.png',desc:'',extra:{originalChoice}
  }}}).targets.tencent;
  assert.equal(get('publish','auto').autoOriginal,true);
  assert.equal(get('publish','auto').directIfOffered,false);
  assert.equal(get('prepare','auto').autoOriginal,false);
  assert.equal(get('dry','auto').autoOriginal,true);
  assert.equal(get('publish','ask').autoOriginal,false);
  assert.equal(get('publish','direct').directIfOffered,true);
  assert.throws(()=>get('publish','invalid'));
});

import {reviewStatus} from '../server/publish.mjs';
import {checkEditors} from '../runtime/uploader/opencli_backend/tencent_bridge.mjs';
test('只为停在原创弹窗的旧回执显示查重入口，绑定原回执和有效期',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'review-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const receipt=path.join(dir,'tencent-'+('2'.repeat(32))+'.json'), key='1'.repeat(64);
  fs.writeFileSync(receipt,'{}');
  const item={receipt,state:'uncertain',stage:'confirmation_required',confirmation_required:true,prepare:false,confirmation_kind:'original_choice'};
  const status=(patch={})=>reviewStatus(dir,key,{...item,...patch});
  assert.equal(status().canReview,true);
  assert.equal(status().retryToken,undefined);
  const proof={sha256:key,receipt,account:'测试',clear:true,total:5,token:'3'.repeat(32),checksum:await digest(receipt),reviewed:Math.floor(Date.now()/1000)};
  const save=patch=>fs.writeFileSync(path.join(dir,'tencent-review'),JSON.stringify({...proof,...patch}));
  save({});
  assert.equal(status().retryToken,proof.token);
  for(const patch of [{state:'received'},{object_id:'id'},{identity_required:true},{access_blocked:true},{confirmation_kind:'other_confirmation'}])assert.deepEqual(status(patch),{});
  save({reviewed:0});assert.equal(status().retryToken,undefined);
  save({});fs.appendFileSync(receipt,' ');assert.equal(status().retryToken,undefined);
});
test('旧视频号编辑页还在时阻止重传',async()=>{
  const fake=part=>({tabs:async()=>[{url:'https://channels.weixin.qq.com/platform/post/'+part}]});
  await checkEditors(fake('list'));
  await assert.rejects(checkEditors(fake('create/?from=123')),/原编辑页/);
});
test('执行按四个平台分别传递动作，禁止缺失和冲突模式',()=>{
 const base={title:'全家福都坐满了',desc:'',tags:['一','二','三','四','五'],cover:'图'};
 const info={video:'模拟视频',sha256:'1'.repeat(64),covers:[{file:'图'}]};
 const targets={douyin:{...base,action:'publish'},tencent:{...base,action:'prepare',extra:{originalChoice:'auto'}},
  kuaishou:{...base,action:'prepare'},bilibili:{...base,action:'prepare',extra:{declaration:'内容无需标注'}}};
 const data=buildPayload(info,{mode:'mixed',targets});
 assert.equal(data.targets.tencent.autoOriginal,false);
 for(const k of Object.keys(targets))assert.equal(data.targets[k].action,targets[k].action);
 assert.throws(()=>buildPayload(info,{mode:'prepare',targets}),/冲突/);
 delete targets.tencent.action;
 assert.throws(()=>buildPayload(info,{mode:'mixed',targets}),/缺失/);
});
