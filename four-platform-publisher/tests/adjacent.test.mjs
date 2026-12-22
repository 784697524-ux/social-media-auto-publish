import test from 'node:test';
import assert from 'node:assert/strict';
import {choosePublisher,createNeighbor,bindNeighbor} from '../runtime/uploader/opencli_backend/adjacent_tab.mjs';
import {loginPages} from '../runtime/uploader/opencli_backend/check_bridge.mjs';

const origin='http://127.0.0.1:51800',anchor={id:36,origin};
const opener={...anchor,windowId:5,index:3,active:true,url:origin+'/?dir=folder'};
test('同一目录打开两份时按发起页精确定位',()=>{
  const tabs=[{...opener,id:45,windowId:9},{...opener,url:opener.url+'#mc-abc'}];
  assert.deepEqual(choosePublisher(tabs,origin,'abc'),anchor);
  assert.throws(()=>choosePublisher(tabs,origin));
  assert.throws(()=>choosePublisher(tabs,origin,'invalid'));
  assert.throws(()=>choosePublisher([{...opener,incognito:true}],origin));
});
test('所有平台指定原窗口、右侧位置和来源标签页，只创建一次',async()=>{
  for(const [url] of Object.values(loginPages)){
    const writes=[];
    const chrome=async(method,arg)=>{
      if(method==='tabs.get'){assert.equal(arg,anchor.id);return opener;}
      if(method==='windows.get')return {type:'normal',focused:true};
      writes.push([method,arg]);
      return {id:55,windowId:opener.windowId};
    };
    await createNeighbor(chrome,url,anchor);
    assert.deepEqual(writes,[['tabs.create',{windowId:5,openerTabId:36,index:4,url,active:true}]]);
  }
});
test('来源标签关闭、已跳转或新页建立失败时不改写当前页、不另开窗口',async()=>{
  for(const current of [null,{...opener,url:'https://example.com/'},opener]){
    const calls=[];
    const chrome=async(method)=>{
      calls.push(method);
      if(method==='tabs.get')return current;
      if(method==='windows.get')return {type:'normal',focused:true};
      throw Error('failed');
    };
    await assert.rejects(createNeighbor(chrome,'https://example.com/',anchor));
    assert.deepEqual(calls,current===opener?['tabs.get','windows.get','tabs.create']:['tabs.get']);
  }
});
test('绑定错页或切走时停止，绑定到唯一目标后才交给平台',async()=>{
  const tab={id:22,windowId:5,active:true,url:'https://example.com/'};
  const page={session:'test',tabs:async()=>[{page:'debug-target'}],setActivePage(id){this.target=id;}};
  const bind=async()=>({identity:{tabId:22}});
  await assert.rejects(bindNeighbor(async()=>({...tab,active:false}),bind,page,tab));
  await assert.rejects(bindNeighbor(async()=>tab,async()=>({identity:{tabId:1}}),page,tab));
  assert.equal(page.target,undefined);
  await bindNeighbor(async()=>tab,bind,page,tab);
  assert.equal(page.target,'debug-target');
});

import {locatePublisher,taskContext} from '../runtime/uploader/opencli_backend/adjacent_tab.mjs';
const profiles=[{contextId:'default',extensionConnected:true},{contextId:'other',extensionConnected:true},
  {contextId:'offline',extensionConnected:false}];
const tagged={...opener,url:opener.url+'#mc-unique'};
test('切换 Chrome 个人资料后以发起页为准，不使用默认资料，即使标签编号相同',async()=>{
  const calls=[];
  const found=await locatePublisher(origin,'unique',profiles,async (contextId,filter)=>{
    calls.push(contextId);
    assert.deepEqual(filter,{url:origin+'/*'});
    return [contextId==='other'?tagged:opener];
  });
  assert.deepEqual(calls,['default','other']);
  assert.deepEqual(found,{id:opener.id,origin,contextId:'other'});
  assert.equal(taskContext(found,'default'),'other');
  assert.equal(taskContext(JSON.parse(JSON.stringify(found))),'other');
  assert.throws(()=>taskContext(anchor,'default'),/缺少/);
});
test('两个资料都有相同标记、缺少标记、连接失效均不猜测账号',async()=>{
  await assert.rejects(locatePublisher(origin,'unique',profiles,async()=>[tagged]),/多个/);
  await assert.rejects(locatePublisher(origin,undefined,profiles,async()=>[opener]),/多个/);
  await assert.rejects(locatePublisher(origin,'unique',[],async()=>[]),/未连接/);
  await assert.rejects(locatePublisher(origin,'unique',profiles,async()=>[opener]),/未找到/);
});
test('Chrome 尚未同步地址片段时只重查工具页，不写入浏览器',async()=>{
  let n=0;
  const found=await locatePublisher(origin,'unique',profiles,async id=>{
    if(id==='default')throw Error('disconnected');
    return [++n===1?opener:tagged];
  });
  assert.equal(found.contextId,'other');
  assert.equal(n,2);
});

import {probe} from '../runtime/uploader/opencli_backend/check_bridge.mjs';
test('视频号跳转登录时 iframe 读取中断，按原生登录页返回待登录',async()=>{
  let calls=0;
  const bridge={tab:{id:1},chrome:async()=>({url:calls?'https://channels.weixin.qq.com/login.html':loginPages.tencent[0]}),
    page:{evaluate:async()=>{calls++;throw Error('LogicError: iframe主动中断主应用代码');}}};
  assert.equal(await probe(bridge,'tencent',async()=>{}),null);
  assert.equal(calls,1);
});
test('视频号页面加载后可重新识别登录结果，登录提示优先于上传文案',async()=>{
  const url=loginPages.tencent[0];
  let calls=0,text='视频描述 发表';
  const bridge={tab:{id:1},chrome:async()=>({url}),page:{evaluate:async()=>{
    if(!calls++)throw Error('此报错可以忽略');
    return {url,text,ready:true,upload:true};
  }}};
  assert.equal(await probe(bridge,'tencent',async()=>{}),url);
  text='扫码登录后发表';
  assert.equal(await probe(bridge,'tencent',async()=>{}),null);
});
test('视频号有发表字样但没有上传入口，不能认定登录成功',async()=>{
  const url=loginPages.tencent[0];
  const bridge={tab:{id:1},chrome:async()=>({url}),page:{evaluate:async()=>({url,text:'发表',ready:true,upload:false})}};
  await assert.rejects(probe(bridge,'tencent',async()=>{}),/无法识别/);
});
