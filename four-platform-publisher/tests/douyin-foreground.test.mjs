import test from 'node:test';
import assert from 'node:assert/strict';
import {revealDouyinEditor} from '../runtime/uploader/opencli_backend/adjacent_tab.mjs';
import {foregroundDouyin} from '../runtime/uploader/opencli_backend/foreground.mjs';
import {runDouyin} from '../runtime/uploader/opencli_backend/douyin_bridge.mjs';
const wait=async()=>{};
const id=77,windowId=28;
const tab={id,windowId,url:'https://creator.douyin.com/creator-micro/content/post/video?enter_from=publish_page',active:false};
function fake(change={},win={},onUpdate={}){
  const current={...tab,...change},window={id:windowId,focused:false,type:'normal',state:'minimized',...win},calls=[];
  const chrome=async(method,key,arg)=>{
    assert.equal(key,method.startsWith('tabs.')?id:windowId);
    if(method==='tabs.get')return {...current};
    if(method==='windows.get')return {...window};
    calls.push([method,key,arg]);
    if(method==='tabs.update')Object.assign(current,arg,onUpdate);
    else if(method==='windows.update')Object.assign(window,arg);
    else throw Error('未授权的操作');
  };
  return {chrome,calls};
}
test('原抖音编辑页退到后台，按原生标签页编号恢复并核对窗口',async()=>{
  const {chrome,calls}=fake();
  assert.equal(await revealDouyinEditor(chrome,tab),true);
  assert.deepEqual(calls,[['tabs.update',id,{active:true}],['windows.update',windowId,{state:'normal'}],['windows.update',windowId,{focused:true}]]);
  const active=fake({active:true},{focused:true,state:'normal'});
  assert.equal(await revealDouyinEditor(active.chrome,tab),true);
  assert.deepEqual(active.calls,[]);
});
test('同 URL 不同标签页、窗口变化、跳转、登录页、隐身或挂起均不接手',async()=>{
  for(const change of [{id:22},{windowId:29},{incognito:true},{discarded:true},{pendingUrl:tab.url},{url:'https://creator.douyin.com/login'},{url:tab.url.replace('.com/','.com.example/')}]){
    const {chrome,calls}=fake(change);
    await assert.rejects(revealDouyinEditor(chrome,tab),/变化/);assert.deepEqual(calls,[]);
  }
  const switched=fake({},{},{windowId:29});
  await assert.rejects(revealDouyinEditor(switched.chrome,tab),/变化/);
  assert.equal(switched.calls.length,1);
});
test('等待正文挂载，切回失败时允许原页自行恢复，目标变化则停止',async()=>{
  for(const states of [['mounting','ready','mounting','ready','ready'],['hidden','hidden','hidden','ready','ready']]){
    let activated=0;
    const expected=states[0]==='hidden'?1:0;
    await foregroundDouyin({evaluate:async()=>states.shift(),revealEditor:async()=>{activated++;throw Error('unsupported');}},wait);
    assert.deepEqual(states,[]);assert.equal(activated,expected);
  }
  await assert.rejects(foregroundDouyin({evaluate:async()=>'changed'},wait),/已离开/);
});
test('编辑器一直未就绪、持续隐藏、文案失败，均保留防重且不进入后续操作',async()=>{
  for(const [state,stage] of [['hidden','editor_visibility'],['mounting','editor'],['changed','editor'],['ready','fields']]){
    let first=true,clicks=0,fills=0,covers=0;
    const result=await runDouyin({evaluate:async()=>{if(first){first=false;return true;}return state;},evaluateOnce:()=>clicks++},
      {title:'标题测试',tags:[],resume:true,prepareOnly:false},wait,
      {fillDouyin:async()=>{fills++;throw Error('文案不一致')},setDouyinCovers:async()=>covers++});
    assert.equal(result.stage,stage);
    assert.deepEqual([result.confirmation_required,result.submitted,clicks,covers,fills],[true,false,0,0,state==='ready'?1:0]);
  }
});
