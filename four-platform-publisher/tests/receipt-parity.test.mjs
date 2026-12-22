// Mirrors the synthetic classify/inspect_job cases in test_ai_pipeline.py.
// No launch(), browser, remote identity, or user ledger is needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const key='a'.repeat(64);
const safe={ok:false,submitted:false,stage:'open',err:'upload_control_missing'};
async function fixture(t){
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'回执对齐-')));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const saved=process.env.HOME;
  let receipts;
  try{
    process.env.HOME=home;
    assert.equal(os.homedir(),home);
    ({receipts}=await import('../server/publish.mjs?ledger='+encodeURIComponent(home)));
  }finally{
    if(saved===undefined)delete process.env.HOME;
    else process.env.HOME=saved;
  }
  const dir=path.join(home,'.local/share/social-publish/jobs',key);
  fs.mkdirSync(dir,{recursive:true});
  const file=p=>path.join(dir,p+'-attempt.json');
  const save=(name,data)=>fs.writeFileSync(path.join(dir,name),JSON.stringify(data));
  const summary=channels=>save('summary.json',{schema:'social-publish/1',video_sha256:key,channels});
  const item=(p,patch={})=>({receipt:file(p),state:'not_submitted',fingerprint:'offline',...patch});
  return {dir,file,save,summary,item,read:()=>receipts(key)};
}

test('仅明确停在上传前可重试，按失败原因区分上传控件缺失与上传失败',async t=>{
  const {summary,item,save,read}=await fixture(t);
  summary({douyin:item('douyin')});
  for(const err of ['upload_control_missing','no_login']){
    save('douyin-attempt.json',{...safe,err});
    assert.equal(read().douyin.state,'not_submitted');
  }
  for(const patch of [
    {submitted:true},{submitted:null},{submitted:0},{ok:null},{ok:true},{ok:0},{clicked:true},
    {stage:'upload'},{stage:'ready'},{stage:'ai_declaration'},{stage:'receipt'},{fields:{}},
    {confirmation_required:true},{identity_required:true},{uploaded:true},{aweme_id:'42'},
    {err:'upload_timeout'},{err:'upload_failed'},{err:'ai_declaration_unverified'},
    {err:'cover_unverified',stage:undefined},{err:'duplicate_candidate'},{err:'submission_uncertain'}
  ]){
    summary({douyin:item('douyin',patch)});
    save('douyin-attempt.json',safe);
    assert.equal(read().douyin.state,'uncertain','摘要 '+JSON.stringify(patch));
    summary({douyin:item('douyin')});
    save('douyin-attempt.json',{...safe,...patch});
    assert.equal(read().douyin.state,'uncertain','原回执 '+JSON.stringify(patch));
  }
});

test('原回执缺失、损坏、链接或不明确时保持防重',async t=>{
  const {summary,item,save,read,file,dir}=await fixture(t);
  summary({douyin:item('douyin')});
  assert.equal(read().douyin.state,'uncertain');
  fs.writeFileSync(file('douyin'),'{');
  assert.equal(read().douyin.state,'uncertain');
  for(const data of [null,{},[],{ok:false},{submitted:false}]){
    save('douyin-attempt.json',data);
    assert.equal(read().douyin.state,'uncertain');
  }
  fs.unlinkSync(file('douyin'));
  save('douyin-history.json',safe);
  fs.symlinkSync(path.join(dir,'douyin-history.json'),file('douyin'));
  assert.equal(read().douyin.state,'uncertain');
});

test('四端核对各自的 AI 标签，拒绝数字、文案和非本平台选项',async t=>{
  const {summary,item,read}=await fixture(t);
  const labels={douyin:['内容由AI生成'],kuaishou:['内容为AI生成','内容由AI生成'],
    tencent:['含AI生成内容','含有AI生成内容'],bilibili:['含AI生成内容','含有AI生成内容']};
  for(const [p,options] of Object.entries(labels)){
    const show=patch=>{
      summary({[p]:item(p,{state:'received',ai_required:true,ai_declared:true,ai_label:options[0],...patch})});
      return read()[p];
    };
    for(const ai_label of options){
      const valid=show({ai_label});
      assert.equal(valid.state,'received');
      assert.equal(valid.aiDeclared,true);
      assert.equal(valid.aiLabel,ai_label);
    }
    for(const patch of [{ai_declared:1},{ai_declared:false},{ai_label:'原创'},
      {ai_label:'AI 生成情景短剧'},{ai_label:p==='douyin'?'含AI生成内容':'其他标签'},
      {err:'ai_declaration_unverified'}]){
      const bad=show(patch);
      assert.equal(bad.state,'uncertain');
      assert.equal(bad.aiDeclared,false);
      assert.equal(bad.aiLabel,undefined);
    }
  }
});

test('视频号 AI 稿的任何原创证据均阻止确认，旧非 AI 受理记录不变',async t=>{
  const {summary,item,read}=await fixture(t);
  for(const field of ['original_checked','original_required','original_confirmed','original_terms_checked','original_source']){
    summary({tencent:item('tencent',{state:'prepared',ai_required:true,ai_declared:true,ai_label:'含AI生成内容',
      [field]:field==='original_source'?'preselected':true})});
    const got=read().tencent;
    assert.equal(got.state,'uncertain');
    assert.equal(got.aiDeclared,false);
    assert.equal(got.original,false);
    assert.equal(got.canReview,undefined);
  }
  summary({tencent:item('tencent',{state:'received',original_required:true,original_checked:true,object_id:'xyz'})});
  const old=read().tencent;
  assert.equal(old.state,'received');assert.equal(old.id,'xyz');assert.equal(old.original,true);
  assert.equal(old.globalConflict,undefined);
});

test('发现已知平台孤立回执则阻止整批，保留历史已受理、手工确认和已填表状态',async t=>{
  const {summary,item,save,read,dir}=await fixture(t);
  save('bilibili-orphan.json',{ok:true});
  for(const result of Object.values(read())){
    assert.equal(result.state,'uncertain');assert.equal(result.globalConflict,true);
    assert.match(result.detail,/B站.*未登记/);
  }
  save('confirmed-douyin',{});save('confirmed-tencent',{});
  summary({douyin:item('douyin',{state:'received',aweme_id:'demo'}),kuaishou:item('kuaishou',{state:'prepared'})});
  save('douyin-older.json',{});
  const results=read();
  assert.equal(results.douyin.state,'received');assert.equal(results.douyin.id,'demo');
  assert.equal(results.tencent.state,'manual');assert.equal(results.kuaishou.state,'prepared');
  for(const result of Object.values(results)){
    assert.equal(result.globalConflict,true);assert.equal(result.resetBlocked,undefined);
  }
  fs.unlinkSync(path.join(dir,'bilibili-orphan.json'));
  assert.equal(read().douyin.globalConflict,undefined);assert.equal(read().bilibili,undefined);
});

test('全局冲突期间停止原创恢复入口，也不能把未提交当成可重试',async t=>{
  const {summary,item,save,read}=await fixture(t);
  save('douyin-attempt.json',safe);
  summary({douyin:item('douyin'),tencent:item('tencent',{state:'confirmation_required',prepare:false,
    confirmation_required:true,confirmation_kind:'original_choice',stage:'original',err:'original_unconfirmed'})});
  assert.equal(read().tencent.canReview,true);
  save('kuaishou-lost.json',{submitted:null});
  assert.equal(read().tencent.canReview,undefined);
  assert.equal(read().douyin.state,'uncertain');
});

test('无法归属的孤立回执和损坏摘要阻止清空，读取不改任何文件',async t=>{
  const {dir,summary,item,save,read}=await fixture(t);
  const blocked=()=>{
    const results=read();
    assert.equal(Object.keys(results).length,4);
    for(const r of Object.values(results)){
      assert.equal(r.globalConflict,true);assert.equal(r.resetBlocked,true);assert.equal(r.state,'uncertain');
      assert.ok(r.detail);
    }
  };
  save('mystery.json',{important:true});
  blocked();
  assert.equal(fs.readFileSync(path.join(dir,'mystery.json'),'utf8'),'{"important":true}');
  fs.unlinkSync(path.join(dir,'mystery.json'));
  assert.deepEqual(read(),{});
  for(const patch of [{fingerprint:undefined},{receipt:null},{state:'bogus'},{receipt:path.join(dir,'other','bad.json')}]){
    summary({douyin:item('douyin',patch)});
    blocked();
  }
  fs.writeFileSync(path.join(dir,'summary.json'),'{broken');
  blocked();
  assert.equal(fs.readFileSync(path.join(dir,'summary.json'),'utf8'),'{broken');
});
