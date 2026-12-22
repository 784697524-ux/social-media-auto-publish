import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {scanPosts,parseListing,findConfirmedPost} from '../runtime/uploader/opencli_backend/tencent_records.mjs';
import {coverPlan,setTencentCovers} from '../runtime/uploader/opencli_backend/tencent_covers.mjs';
import {declareOriginal} from '../runtime/uploader/opencli_backend/tencent_original.mjs';
import {createChannelLog} from '../runtime/uploader/opencli_backend/tencent_log.mjs';

const args={title:'模拟投稿回执核验',desc:'本故事为情景演示',tags:['模拟','剧情'],duration:30};
const old={objectId:'old',title:'此前已有作品'};
const row={objectId:'new',title:args.title,description:args.desc+' #模拟 #剧情',duration:30,status:'审核中'};
const response=list=>({data:{list,totalCount:list.length,continueFlag:false}});
const baseline={ids:new Set(['old']),candidates:[]};
const check=items=>findConfirmedPost(()=>response([old,...items]),baseline,args);
test('视频号以新增 ID、标题、正文、话题及可用时长核验受理，同标题旧稿只作为防重候选',async()=>{
  assert.equal((await check([row])).id,'new');
  assert.equal(await check([]),null);
  for(const fields of [{duration:8},{title:'另一个视频标题'},{description:'完全不同的正文 #模拟 #剧情'},
    {description:args.desc+' #其他 #剧情'},{description:args.desc},{description:args.desc+' #模拟 #模拟'}]){
    assert.equal(await check([{...row,...fields}]),null);
  }
  const candidate=await scanPosts(()=>response([{...row,duration:8}]),args);
  assert.deepEqual(candidate.candidates,['new']);
  await assert.rejects(findConfirmedPost(()=>response([row]),candidate,args),/基线/);
});
test('视频号不接受拒绝状态、无效 ID、重复新增、消失的基线或矛盾分页',async()=>{
  for(const status of ['审核未通过','未发表','草稿','failed','rejected','已下架'])
    await assert.rejects(check([{...row,status}]),/状态异常/);
  for(const objectId of ['','0','undefined','a?b',Number.MAX_SAFE_INTEGER+1])assert.throws(()=>parseListing(response([{...row,objectId}])),/编号/);
  await assert.rejects(check([row,{...row,objectId:'newer'}]),/多条/);
  await assert.rejects(findConfirmedPost(()=>response([row]),baseline,args),/已变化/);
  await assert.rejects(findConfirmedPost(()=>({data:{list:[old,row],total:3,continueFlag:false}}),baseline,args),/未读全/);
});
test('AI 与原创不能共用声明流程，禁止命中协议控件',async()=>{
  await assert.rejects(declareOriginal({evaluate:()=>assert.fail('禁止访问编辑器')},
    {aiGenerated:true,autoOriginal:true,requireOriginal:true}),/未启用自动原创/);
});
test('日志区分仅填表、提交不确定、核实受理，缺证据不计受理',t=>{
  const directory=mkdtempSync(join(tmpdir(),'wx-log-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const fields={ai_label:'含AI生成内容',ai_declared:true,upload_verified:true,fields_verified:true};
  const received={ok:true,submitted:true,stage:'received',object_id:'id',accepted:true,verified_in_list:true,fields};
  for(const [change,status] of [
    [{object_id:'export/'+'Ab_-9'.repeat(10)},'received'],[{object_id:'export/../wrong'},'uncertain'],
    [{},'received'],[{accepted:false},'uncertain'],[{verified_in_list:false},'uncertain'],
    [{fields:{...fields,original_checked:true}},'uncertain'],
    [{submitted:null,ok:false},'uncertain'],
    [{stage:'ready',submitted:false,object_id:null,accepted:false,verified_in_list:false,prepared_only:true},'ready']
  ]){
    const log=createChannelLog({...args,aiGenerated:true,prepareOnly:!!change.prepared_only},{directory,simulation:true});
    const file=log.finish({...received,...change});
    const saved=JSON.parse(readFileSync(file,'utf8'));
    assert.equal(saved.status,status);assert.equal(saved.accepted,status==='received');
    assert.equal(saved.simulation,true);
  }
});

test('视频号封面拒绝比例互换，在页面或稿件变化后停止传图',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'wx-cover-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const thumbnail=join(directory,'sentinel.png');
  const image=Buffer.alloc(24);
  image.write('89504e470d0a1a0a',0,'hex');image.write('IHDR',12);
  image.writeUInt32BE(1080,16);image.writeUInt32BE(1440,20);
  writeFileSync(thumbnail,image);
  assert.throws(()=>coverPlan({thumbnailLandscape:thumbnail}),/比例不符/);
  const plan=coverPlan({thumbnail});
  const options={title:'计划的稿件',sleep:async()=>{}};
  for(const [pathname,pattern] of [['/platform/post/list',/编辑页已变化/],['/platform/post/create',/短标题已变化/]]){
    const page={evaluateOnce:code=>Function('location','document','return '+code)(
      {origin:'https://channels.weixin.qq.com',pathname},
      {querySelector:()=>null,querySelectorAll:()=>[{value:'另一份稿件'}]}),
      evaluate:()=>assert.fail('不应传图')};
    await assert.rejects(setTencentCovers(page,plan,options),pattern);
  }
});

const placeholder={objectId:'0',title:'另一场早期门店活动',duration:72,createTime:1642456800};
test('视频号只在查重时排除明确无关的坏编号旧作，仍计入分页且不充当新作品编号',async()=>{
  for(const objectId of ['0',0,'undefined',null,undefined,'x/y?z#k',Number.MAX_SAFE_INTEGER+1]){
    const prior={...placeholder,objectId};
    const evidence={};
    const scan=await scanPosts(i=>({data:{list:[i===1?prior:old],totalCount:2,hasMore:i===1}}),args,{evidence});
    assert.equal(scan.count,2);
    assert.deepEqual(scan.ids,new Set(['old']));
    assert.equal(scan.unidentified.size,1);
    assert.deepEqual(evidence,{pages:2,checked:2,excluded:1});
    assert.equal((await findConfirmedPost(()=>response([prior,old,row]),scan,args)).id,'new');
    await assert.rejects(findConfirmedPost(()=>response([old,row]),scan,args),/变化/);
    await assert.rejects(findConfirmedPost(()=>response([old,prior,{...row,objectId}]),scan,args),/相似/);
  }
});
test('视频号坏编号不能掩盖疑似同稿、改标题同正文、草稿、近时长和信息不足',async()=>{
  for(const change of [{title:args.title},{description:args.desc},{description:'本故事为情景演示！ #模拟'},{title:'',duration:30},{duration:32},
    {duration:30000},{duration:null},{duration:'文本'},{duration:true},
    {duration:30,status:'草稿'},{duration:null,status:'审核中'},{duration:30,createTime:Date.now()},
    {shortTitle:args.title},{title:'',description:'',duration:null}]){
    await assert.rejects(scanPosts(()=>response([{...placeholder,...change}]),args),/相似|排除|不完整|冲突/);
  }
  const other={...placeholder,duration:null,description:'往年年会精彩回顾'};
  assert.equal((await scanPosts(()=>response([other]),args)).count,1);
  const common={...args,desc:'老板先别点，这笔款上周已经付过，两张单据看起来很像'};
  const same={...other,description:'老板先别点这笔款上周已经付过 #模拟 #剧情'};
  await assert.rejects(scanPosts(()=>response([same]),common),/相似/);
  for(const change of [{status:'审核中'},{status:'草稿'},{createTime:Date.now()},{createTime:Math.round(Date.now()/1000)}]){
    const snapshot=await scanPosts(()=>response([{...old,duration:31,...change}]),args);
    assert.deepEqual(snapshot.candidates,['old']);
  }
});
test('视频号无可靠编号旧作仍校验重页、缺页、总数和后页候选，不允许伪造基线',async()=>{
  await assert.rejects(scanPosts(()=>response([placeholder,placeholder]),args),/重复/);
  await assert.rejects(scanPosts(()=>response([placeholder,{...placeholder,objectId:'copied'}]),args),/重复/);
  await assert.rejects(scanPosts(()=>({data:{list:[placeholder],hasMore:false,total:2}}),args),/未读全/);
  await assert.rejects(scanPosts(()=>({data:{list:[placeholder]}}),args),/分页/);
  await assert.rejects(scanPosts(()=>({data:{list:[placeholder],total:0}}),args),/总数/);
  const found=await scanPosts(i=>({data:{list:i===1?[placeholder]:[row],hasMore:i===1,total:2}}),args);
  assert.deepEqual(found.candidates,['new']);
  await assert.rejects(findConfirmedPost(()=>response([row]),baseline,args),/变化/);
  for(const status of ['状态未知',{value:'审核中'},true])await assert.rejects(check([{...row,status}]),/状态异常/);
});
test('查重统计仅保存计数和结论，不记录其他作品的标题或不可靠编号',t=>{
  const directory=mkdtempSync(join(tmpdir(),'wx-check-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const trace=createChannelLog({...args,prepareOnly:true},{directory,simulation:true});
  const check={stage:'dedup',pages:1,checked:2,excluded:1,outcome:'clear'};
  const saved=JSON.parse(readFileSync(trace.finish({ok:false,submitted:false,stage:'editor',
    dedup_checks:[{...check,...placeholder}]}),'utf8'));
  assert.deepEqual(saved.dedup_checks,[check]);
  assert.equal(saved.status,'not_submitted');
});
test('视频号历史 export 编号不因斜线误拦，同系列不同标题和话题可进入编辑，同稿仍拦截',async()=>{
  const native='export/'+'Ab_-9'.repeat(10);
  const target={title:'等来敲门的却是邻居',desc:'',tags:['家庭','邻居','短剧'],duration:45.04};
  const prior={objectId:native,title:'两个箱子和一把钥匙',description:'#家庭 #童装 #本地',duration:45,status:1,createTime:1652456800};
  const list=[{...placeholder,duration:30},prior];
  const evidence={};
  const found=await scanPosts(()=>response(list),target,{evidence});
  assert.deepEqual(evidence,{pages:1,checked:2,excluded:1});
  assert.deepEqual(found.ids,new Set([native]));
  assert.deepEqual(found.candidates,[]);
  const episode=await scanPosts(()=>response([{...prior,description:'#家庭 #邻居 #短剧'}]),target);
  assert.deepEqual(episode.candidates,[]);
  for(const change of [{title:target.title},{title:'',description:'#家庭 #邻居 #短剧'},{status:'审核中'}]){
    const same=await scanPosts(()=>response([{...prior,...change}]),target);
    assert.deepEqual(same.candidates,[native]);
  }
  for(const objectId of ['export/','export/..','export/x',native+'/',native+'?a',native+'#hash',native+' ',native.replace('/','%2F')]){
    assert.throws(()=>parseListing(response([{...prior,objectId}])),/编号/);
  }
  await assert.rejects(scanPosts(()=>response([prior,prior]),target),/重复/);
});
