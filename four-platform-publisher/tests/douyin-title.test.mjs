// Offline. The DOM and request handler live in a VM. No server or browser starts.
import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import fs from 'node:fs';
import {PLATFORM_RULES,parseCopy,adaptCopyForPlatform} from '../server/scan.mjs';
import {buildPayload} from '../server/publish.mjs';
import {runDouyin} from '../runtime/uploader/opencli_backend/douyin_bridge.mjs';
import {validateFields} from '../runtime/uploader/opencli_backend/media_fields.mjs';

const lengths=[15,16,30,31];
const other=['kuaishou','tencent'];
const title=n=>'AI 2'+'字'.repeat(n-4);
const info={video:'test.mp4',sha256:'f'.repeat(64),covers:[{file:'test.jpg'}]};
const form=n=>({title:title(n),desc:'正文',tags:['话题'],cover:'test.jpg',extra:{tid:'249',declaration:'含AI生成内容'}});

test('四平台统一生成十五字以内的标题',()=>{
  for (const n of lengths) {
    const base=parseCopy('标题：'+title(n).replace(' ','，')+'！');
    const result=adaptCopyForPlatform(base,'douyin');
    assert.equal(result.title,title(15));
    assert.equal(adaptCopyForPlatform(base,'bilibili').title,base.title.slice(0,15));
    assert.equal(result.issues.some(s=>s.includes('整理')),true);
    for(const p of other)assert.equal(adaptCopyForPlatform(base,p).title,title(15));
  }
});

test('桌面每端独立校验，离线检查、仅填表和发布都不能发送超限标题',()=>{
  for(const mode of ['dry','prepare','publish'])for(const n of lengths){
    const make=platform=>buildPayload(info,{mode,targets:{[platform]:form(n)}});
    if(n<=15)assert.equal(make('douyin').targets.douyin.title,title(n));
    else assert.throws(()=>make('douyin'),/抖音.*15字/);
    for(const p of other){
      if(n===15)assert.equal(make(p).targets[p].title,title(n));
      else assert.throws(()=>make(p),/15字/);
    }
  }
});

test('页面按当前平台显示上限，超限不进入确认，标题仍可完整编辑',async()=>{
  const source=fs.readFileSync(new URL('../web/app.js',import.meta.url),'utf8');
  const nodes={}, confirms=[];
  const getElementById=id=>nodes[id]??={dataset:{},classList:{toggle(){}}};
  const context={window:{},document:{getElementById,querySelectorAll:()=>[]},location:{search:''},URLSearchParams,
    setInterval:()=>{},confirm:msg=>{confirms.push(msg);return false;},
    fetch:async url=>{
      assert.equal(url,'/api/env');
      return {json:async()=>({ok:true,env:{ok:true},order:Object.keys(PLATFORM_RULES),rules:PLATFORM_RULES,
        labels:Object.fromEntries(Object.entries(PLATFORM_RULES).map(([p,v])=>[p,v.name]))})};
    }};
  const show=await runInNewContext('(async()=>{'+source+
    '\nreturn async (p,title)=>{active=p;info={dir:"demo",video:"test.mp4",covers:[]};'+
    '$("dir").value=info.dir;forms[p]={title,desc:"",tags:"",extra:p==="bilibili"?{declaration:"内容无需标注",categoryName:"人工智能"}:{}};editor();await start("prepare",[p]);};})()',context);
  for(const p of ['douyin','bilibili',...other])for(const n of [...lengths,80,81]){
    const max=PLATFORM_RULES[p].titleMax;
    const count=confirms.length;
    if(n>max)await assert.rejects(show(p,title(n)),new RegExp('超过'+max+'字'));
    else continue;
    assert.equal(confirms.length,count);
    assert.ok(nodes.editor.innerHTML.includes('至 '+max+' 字'));
    assert.ok(nodes.editor.innerHTML.includes('value="'+title(n)+'"'));
  }
});

test('真实抖音桥仅将合规完整标题交给填表函数，超限不接触页面',async()=>{
  for(const n of lengths){
    let reads=0,filled;
    const result=await runDouyin({evaluate:async()=>{reads++;return true;}},
      {...form(n),resume:true,prepareOnly:true},async()=>{},{
        foreground:async()=>{}, fillDouyin:async(_,args)=>({title:filled=args.title}),
        setDouyinCovers:async()=>[],verifyDouyinText:async()=>{}
      });
    assert.equal(result.submitted,false);
    assert.equal(result.ok,n<=15);
    if(n<=15) assert.equal(filled,title(n));
    else {assert.equal(reads,0);assert.match(result.detail,/15字/);}
  }
});

test('共享校验和已发作品入口仍按十五字，抖音新稿不放宽标点或话题限制',()=>{
  for(const n of lengths)for(const p of [...other,undefined]){
    const verify=()=>validateFields({...form(n),platform:'douyin'},p);
    if(n===15)assert.doesNotThrow(verify);
    else assert.throws(verify,/15字/);
  }
  assert.throws(()=>validateFields({...form(16),title:'带有标点！'},'douyin'),/标点/);
  assert.throws(()=>validateFields({...form(15),tags:['甲','乙','丙','丁','戊','己']},'douyin'),/话题/);
});

test('长分集标题保留完整短句和集号',()=>{
  const base=parseCopy('标题：全家福都坐满了，外婆却又搬来一把椅子｜EP07');
  for(const p of Object.keys(PLATFORM_RULES))
    assert.equal(adaptCopyForPlatform(base,p).title,'全家福都坐满了 EP07');
});
