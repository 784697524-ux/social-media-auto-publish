// 离线执行真实位置适配器。测试只提供表单和候选，地址为虚构测试值。
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {attachLocation} from '../runtime/uploader/opencli_backend/douyin_location.mjs';

const store = 'papa童装（江阴八佰伴店）';
const address = '模拟路一号';
const other = 'papa童装（模拟分店）';

function fixture(t, {persist = true, display, expanded = false,
                     rows = [[store,address],[other,'模拟路二号']]} = {}) {
  t.mock.method(globalThis, 'setTimeout', fn => queueMicrotask(fn));
  const selected = [], indexes = [], queries = [];
  let menu = '', searching = false;
  const element = (text, click, select = false) => ({
    innerText:text, get textContent() {return this.innerText;},
    children:[], offsetParent:{}, click, classList:{contains:k=>select && k==='semi-select'},
    getBoundingClientRect:()=>({width:100,height:30})
  });
  const label = {...element('添加标签'),compareDocumentPosition:()=>4};
  const kind = element('请选择', ()=>{menu='kind';}, true);
  const location = element('输入地理位置', ()=>{searching=true;}, true);
  const option = element('位置', ()=>{kind.innerText='位置';menu='';});
  const domestic = element('国内', ()=>{domestic.className='active';});
  const choices = rows.map(([name,addr,flags={}],index)=>{
    const item=element(addr ? name+'\n'+addr : name, ()=>{
      selected.push(name.trim());
      indexes.push(index);
      menu='';
      if (persist) location.innerText=display ?? name.trim();
    });
    const disabled=!!flags.disabled, hidden=!!flags.hidden;
    return Object.assign(item,{
      disabled,hidden,offsetParent:hidden?null:{},
      className:'semi-select-option'+(disabled?' semi-select-option-disabled':''),
      getAttribute:key=>({'role':'option','aria-disabled':String(disabled),'aria-hidden':String(hidden)})[key]??null,
      matches:sel=>sel.split(',').some(s=>{
        s=s.trim().replace(/["']/g,'');
        if(s.includes('disabled'))return disabled;
        if(s.includes('hidden'))return hidden;
        return s==='[role=option]' || s==='.semi-select-option';
      }),
      getBoundingClientRect:()=>({width:hidden?0:100,height:hidden?0:30}),
    });
  });
  class Input {
    offsetParent = {};
    placeholder = '输入地理位置';
    closest(selector) { return selector.includes('[role=listbox]') ? document : null; }
    set value(v) { this.query=v; }
    get value() { return this.query; }
    focus() {}
    dispatchEvent(e) {
      if (e.type==='input' && domestic.className==='active') {
        queries.push(this.value);
        menu='results';
      }
    }
  }
  const input = new Input();
  location.querySelector = sel => searching && sel==='input' ? input : null;
  location.getAttribute = key => key==='aria-expanded'?String(expanded||menu==='results'):null;
  const document = {
    body:{dispatchEvent() {}},
    querySelectorAll(sel) {
      if (sel==='*') return [label,kind,location,...(searching?[domestic]:[])];
      if (sel==='input') return searching?[input]:[];
      if (sel.includes('[role=option]') || sel.includes('.semi-select-option'))
        return menu==='kind' ? [option] : menu==='results' ? choices : [];
      return [];
    },
    createTreeWalker() {
      const nodes = [kind,location];
      return {nextNode() {return this.currentNode=nodes.shift();}};
    }
  };
  const context=vm.createContext({
    document, window:{HTMLInputElement:Input}, Event, KeyboardEvent:Event,
    NodeFilter:{SHOW_ELEMENT:1}, Node:{DOCUMENT_POSITION_FOLLOWING:4}
  });
  // 在隔离环境中执行传给 OpenCLI 的真实页面函数，不预设 evaluate 的结果。
  const page={evaluate:async(fn,...args)=>vm.runInContext('('+fn+')(...'+JSON.stringify(args)+')',context)};
  return {page,selected,indexes,queries};
}

// Verify the actual clicked row independently of the receipt. Duplicate names
// must not permit selecting the last branch just because its address matches.
const cases=[
  ['首项即全名时也算完全匹配', [[store,address],[other,'模拟路二号']],0,'exact'],
  ['第二项全名优先于首条相似门店', [[store+'停车场',address],[store,'模拟路二号']],1,'exact'],
  ['没有同名项时按平台原顺序取第一项', [[other,'东侧'],['另一家店','模拟路三号']],0,'first_result'],
  ['同名不同地址取该名称第一次出现的位置', [[other],[store,'东区'],[store,'西区']],1,'exact'],
  ['名称包含和地址命中都不加权', [[other,'A座'],[store+'服务台',address],['附近门店',store]],0,'first_result'],
  ['无地址的首项仍是可选位置', [[other],['其他商场',address]],0,'first_result'],
  ['无地址的全名也能命中', [[other,address],[store]],1,'exact'],
  ['同名出现在第11条也优先选中', [...Array.from({length:10},(_,i)=>['模拟分店'+i,address]),[store,address]],10,'exact'],
  ['仅忽略搜索词和名称首尾空白', [[other,address],['  '+store+'  ',address]],1,'exact',{name:' \t'+store+'  '}],
  ['大小写、全半角和名称内部空格均不算相同',
    [[other],['PAPA童装（江阴八佰伴店）',address],['papa童装(江阴八佰伴店)',address],['papa 童装（江阴八佰伴店）',address]],0,'first_result'],
  ['旧 firstResult 参数不能压过第二项全名', [[other,address],[store,'东侧']],1,'exact',{firstResult:true}],
  ['旧 options.firstResult 参数也不改变选择', [[other,address],[store,'东侧']],1,'exact',{}, {firstResult:true}],
  ['旧 address 参数不能改变同名项的先后', [[store,'模拟路二号'],[store,address]],0,'exact',{address}],
  ['旧地址和首项参数无效时仍按原顺序取首个可用项',
    [[store,address,{disabled:true}],[store,'隐藏分店',{hidden:true}],[''],[other],['另一家店',address]],3,'first_result',
    {address,firstResult:true}],
];
for(const [label,rows,index,match,legacy={},options={}] of cases) {
  test(label,async t=>{
    const {page,selected,indexes,queries}=fixture(t,{rows});
    const result=await attachLocation(page,{name:store,...legacy},options);
    assert.deepEqual(queries,[store]);
    assert.deepEqual(indexes,[index]);
    assert.deepEqual(selected,[rows[index][0].trim()]);
    assert.equal(result.ok,true);
    assert.equal(result.verified,true);
    assert.equal(result.name,selected[0]);
    assert.equal(result.address??'',rows[index][1]??'');
    assert.equal(result.match,match);
  });
}

test('空结果不改词、不改分店、不点击',async t=>{
  const {page,queries,selected}=fixture(t,{rows:[]});
  const name='模拟银泰百货（河滨店）';
  await assert.rejects(attachLocation(page,{name}),/候选|未找到|结果/);
  assert.deepEqual(queries,[name]);
  assert.deepEqual(selected,[]);
});

test('空名称在搜索前拒绝',async t=>{
  const {page,queries,selected}=fixture(t);
  await assert.rejects(attachLocation(page,{name:'   '}),/位置名称|名称不能为空/);
  assert.deepEqual(queries,[]);
  assert.deepEqual(selected,[]);
});

test('候选点击后位置仍为空时拒绝报告已挂载',async t=>{
  const {page,selected}=fixture(t,{persist:false});
  await assert.rejects(attachLocation(page,{name:store}),/回读失败|未选中|未生效/);
  assert.deepEqual(selected,[store]);
});

test('回读为其他门店时拒绝报告已挂载',async t=>{
  const {page,selected}=fixture(t,{display:other});
  await assert.rejects(attachLocation(page,{name:store}),/回读失败|不一致|未生效/);
  assert.deepEqual(selected,[store]);
});

test('下拉框仍展开时搜索文本不能冒充已选位置',async t=>{
  const {page,selected}=fixture(t,{expanded:true});
  await assert.rejects(attachLocation(page,{name:store}),/回读失败|未选中|未生效/);
  assert.deepEqual(selected,[store]);
});

test('回读时兼容中英文括号和大小写差异',async t=>{
  const {page}=fixture(t,{display:'PAPA童装(江阴八佰伴店)'});
  const result=await attachLocation(page,{name:store});
  assert.equal(result.verified,true);
  assert.equal(result.match,'exact');
});

test('相似名称包含完整店名时不误判成功',async t=>{
  const {page}=fixture(t,{display:store+'停车场'});
  await assert.rejects(attachLocation(page,{name:store}),/回读失败/);
});
