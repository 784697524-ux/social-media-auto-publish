// Offline regression for the real bridge. No browser connection or files.
// Only the editor probe and the button callback run in the synthetic DOM.
import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {runDouyin} from '../runtime/uploader/opencli_backend/douyin_bridge.mjs';
import {buildPayload} from '../server/publish.mjs';

const locationRequest = {name:'模拟商场'};
const address = {name:'模拟商场',address:'示例路18号'};
const selected = {ok:true,...address,match:'first_result',verified:true};
const product = {id:'111111111111',search:'模拟套餐'};

for (const mode of ['dry','prepare','publish']) {
  test('桌面版抖音 '+mode+' 只传位置名称，旧参数不改变策略',()=>{
    const info={video:'test.mp4',sha256:'e'.repeat(64),covers:[{file:'3x4.jpg'},{file:'4x3.jpg'}]};
    const name='papa童装（江阴八佰伴店）';
    const make=extra=>buildPayload(info,{mode,targets:{douyin:{
      title:'外婆一把挡住镜头 这张全家福',desc:'',tags:['papa童装','全家福里少一个人','亲子微短剧'],
      cover:'3x4.jpg',landscape:'4x3.jpg',extra:{mount:'location',location:'  '+name+'  ',...extra}
    }}}).targets.douyin;
    const request=make({});
    assert.equal(request.location,name);
    assert.ok(!('firstResult' in request || 'locationAddress' in request));
    assert.deepEqual(make({firstResult:true,locationAddress:'旧地址'}),request);
    assert.throws(()=>make({location:'　',firstResult:true}),/位置名称/);
    assert.throws(()=>make({location:undefined,locationAddress:'旧地址'}),/位置名称/);
    assert.throws(()=>make({productId:product.id}),/团购/);
  });
}

async function simulate(options={}, locationReply=selected, coverError=null) {
  const args = {resume:true,prepareOnly:true,title:'模拟发布测试',desc:'示例文案',tags:['模拟'],...options};
  const events=[], locations=[];
  const location={origin:'https://creator.douyin.com',pathname:'/creator-micro/content/post'};
  const button={
    textContent:'发布',disabled:false,getAttribute:()=>null,
    getBoundingClientRect:()=>({width:80,height:30}),
    click() { events.push('click'); location.pathname='/done'; },
  };
  const document={
    visibilityState:'visible', body:{innerText:''},
    querySelectorAll(selector) {
      if(selector==='input')return [{placeholder:'请输入作品标题'}];
      if(selector==='button')return [button];
      throw new Error('Unexpected selector in fake editor: '+selector);
    },
  };
  const evaluate=async fn=>runInNewContext('('+fn.toString()+')()', {location,document});
  const page={
    evaluate,
    async evaluateOnce(fn) { events.push('once'); return evaluate(fn); },
  };
  const fields={title:args.title,tags:args.tags,body_verified:true};
  const overrides={
    async foreground() { events.push('foreground'); },
    async fillDouyin() { events.push('fill'); return fields; },
    async setDouyinCovers() { events.push('cover'); if(coverError)throw coverError; return []; },
    async verifyDouyinText() { events.push('verify'); return fields; },
    async attachProduct() { events.push('product'); return {ok:true,verified:true}; },
    async attachLocation(editor,loc,options) {
      assert.equal(options.order,"first");
      assert.equal(editor,page);
      events.push('location');
      locations.push({...loc});
      if(locationReply instanceof Error)throw locationReply;
      return locationReply;
    },
  };
  const result=await runDouyin(page,args,async()=>{},overrides);
  return {result,events,locations};
}

function noSubmit({result,events}) {
  assert.equal(result.submitted,false);
  assert.ok(!result.clicked);
  assert.ok(!events.includes('once'));
  assert.ok(!events.includes('click'));
}

for(const [mode,match] of [['首条候选','first_result'],['名称完全相同','exact']]) {
  test('抖音仅填表按'+mode+'挂位置并回读，保留已核验位置且不提交',async()=>{
    const reply={...selected,match};
    const run=await simulate({location:locationRequest},reply);
    const {result,events,locations}=run;
    noSubmit(run);
    assert.equal(result.ok,true,JSON.stringify(result));
    assert.equal(result.prepared_only,true);
    assert.equal(result.fields.body_verified,true);
    assert.deepEqual(locations,[locationRequest]);
    assert.deepEqual(result.location,reply);
    assert.equal(result.location.verified,true);
    assert.ok(events.indexOf('location')<events.lastIndexOf('verify'));
    assert.ok(!events.includes('product'));
  });
}

for(const prepareOnly of [true,false]) {
  test('抖音'+(prepareOnly?'仅填表':'直接发布')+'横封面未确认时保留竖封面回执，不继续挂载或提交',async()=>{
    const covers=[{label:'竖封面',verified:true}];
    const err=Object.assign(new Error('横封面未确认，完成按钮被遮挡'),{label:'横封面',covers});
    const run=await simulate({prepareOnly,location:locationRequest},selected,err);
    noSubmit(run);
    assert.equal(run.result.ok,false);
    assert.equal(run.result.err,'cover_unverified');
    assert.equal(run.result.confirmation_required,true);
    assert.equal(run.result.fields.pending_cover,'横封面');
    assert.deepEqual(run.result.fields.cover,covers);
    assert.match(run.result.detail,/位置还未处理.*勿重复上传.*横封面/);
    assert.deepEqual(run.locations,[]);
  });
  for(const [reason,response] of [
    ['位置控件报错',new Error('位置候选缺失')],
    ['回读明确失败',{...selected,verified:false}],
    ['缺少回读结果',{ok:true,...address}],
  ]) {
    test('抖音'+(prepareOnly?'仅填表':'直接发布')+'遇到'+reason+'时失败且不点击',async()=>{
      const run=await simulate({prepareOnly,location:locationRequest},response);
      noSubmit(run);
      assert.deepEqual(run.locations,[locationRequest]);
      assert.equal(run.result.ok,false);
      assert.equal(run.result.err,'location_tag_failed');
      assert.ok(!run.result.prepared_only);
    });
  }
}

test('抖音普通作品和团购仅填表均保留文案和封面，不挂位置或商品',async()=>{
  for(const options of [{},{product}]) {
    const run=await simulate(options);
    noSubmit(run);
    assert.equal(run.result.ok,true);
    assert.equal(run.result.prepared_only,true);
    assert.equal(run.result.fields.title,'模拟发布测试');
    assert.deepEqual(run.result.fields.cover,[]);
    assert.ok(run.events.includes('verify'));
    assert.ok(!run.events.includes('product'));
    assert.deepEqual(run.locations,[]);
  }
});

test('抖音直接发布仅在位置回读和文案复核后单点一次，点击不等于受理',async()=>{
  const {result,events,locations}=await simulate({prepareOnly:false,location:locationRequest});
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.equal(result.stage,'clicked');
  assert.equal(result.clicked,true);
  assert.equal(result.submitted,null);
  assert.deepEqual(result.location,selected);
  assert.deepEqual(locations,[locationRequest]);
  assert.ok(events.indexOf('location')<events.lastIndexOf('verify'));
  assert.ok(events.lastIndexOf('verify')<events.indexOf('once'));
  assert.deepEqual(events.filter(x=>x==='once'||x==='click'),['once','click']);
});

test('抖音位置和团购互斥，填表和发布均在编辑前停止',async()=>{
  for(const prepareOnly of [true,false]) {
    const run=await simulate({prepareOnly,location:locationRequest,product});
    noSubmit(run);
    assert.equal(run.result.err,'product_location_conflict');
    assert.deepEqual(run.events,[]);
  }
});

test('桥接层丢弃旧地址和首条开关，缺少名称则在编辑前停止', async()=>{
  for (const prepareOnly of [true,false]){
    const good=await simulate({prepareOnly,location:{name:' 模拟商场 ',address:'旧地址',firstResult:true}});
    assert.deepEqual(good.locations,[locationRequest]);
    const bad=await simulate({prepareOnly,location:{name:'  ',address:'旧地址'}});
    noSubmit(bad);
    assert.equal(bad.result.err,'location_missing');
    assert.deepEqual(bad.events,[]);
  }
});
