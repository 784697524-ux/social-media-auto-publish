// Synthetic Ant/combobox controls only. No site, extension, user profile,
// upload, platform API or publisher. The "submit" expression increments a spy.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {ensureAi, verifyAi, guardedAiSubmit, AI_BLOCKED} from '../runtime/uploader/opencli_backend/ai_declaration.mjs';
const {chromium}=createRequire(import.meta.url)(process.env.MC_PLAYWRIGHT||'playwright');
const browser=await chromium.launch({headless:true,args:['--disable-background-networking']});
const platform='kuaishou', label='内容为AI生成';
const args={title:'隔离环境示例',aiGenerated:true,prepareOnly:true};
const requests=[];
let count=0;
try{
  const ctx=await browser.newContext({offline:true,serviceWorkers:'block'});
  await ctx.route('**/*',r=>{requests.push(r.request().url());return r.abort();});
  const tab=await ctx.newPage();
  const evaluate=code=>tab.evaluate(code=>{
    if(document.URL!=='about:blank')throw Error('Must use offline blank document');
    return Function('location','return ('+code+')')({origin:'https://cp.kuaishou.com'});
  },code);
  const io={evaluate,evaluateOnce:evaluate};
  const tick=()=>tab.evaluate(()=>window.tasks.shift()?.());
  const events=()=>tab.evaluate(()=>window.audit);
  const guard=()=>guardedAiSubmit(io,platform,{...args,prepareOnly:false},'++window.audit.guard');
  const setup=kind=>tab.evaluate(({kind,label})=>{
    const a=window.audit={open:0,chosen:0,wrong:0,guard:0};
    const tasks=window.tasks=[];
    const q=sel=>document.querySelector(sel);
    const heading=kind==='nested'?'* 作者声明：<svg width="10" height="10"><title>帮助</title></svg>':
      kind==='split'?'<span>作者</span><b>声明</b>':'作者声明';
    const selected=kind==='preselected'?label:kind==='other-value'?'声明原创':'请选择';
    const key='rc_select_8_list';
    const relation=['no-id','foreign'].includes(kind)?'':(kind==='owned'?'aria-owns':'aria-controls')+'="'+key+'"';
    // The old matcher required an entirely childless label and read input values.
    document.body.innerHTML=
      '<div id="work-description-edit" contenteditable="true"><label>作者声明</label><span>'+label+'</span></div>'+
      '<div class="preview"><label>作者声明</label><span>'+label+'</span></div>'+
      '<label><input id="copyright" type="checkbox">声明原创</label>'+
      '<div class="ant-form-item"><label>加入合集</label><div class="ant-select"><div class="ant-select-selector" id="collection">选择合集</div></div></div>'+
      '<div id="row" class="ant-form-item"><div class="ant-form-item-label"><label>'+heading+'</label></div>'+
      '<div class="ant-form-item-control"><div id="sel" class="ant-select ant-select-single">'+
      '<div id="field" class="ant-select-selector"><span class="ant-select-selection-search">'+
      '<input type="search" id="rc_select_8" role="combobox" aria-expanded="false" '+relation+'></span>'+
      '<span class="ant-select-selection-item" title="'+selected+'">'+selected+'</span></div></div></div></div>'+
      '<button type="button">发布</button>';
    const wrong=()=>a.wrong++;
    for(const el of document.querySelectorAll('#copyright,#collection,button'))el.onclick=wrong;
    if(kind==='missing'){q('#row').remove();return;}
    if(kind==='duplicate-label'){q('#row').after(q('#row').cloneNode(true));return;}
    if(kind==='original')q('#copyright').checked=true;
    if(kind==='agreement')document.body.insertAdjacentHTML('beforeend','<div class="ant-modal">请阅读并同意协议</div>');
    if(kind==='native'){
      q('#row').innerHTML='<label for="source">作者声明</label><select id="source"><option>请选择</option><option>其他</option><option>'+label+'</option></select>';
      q('#source').onchange=e=>{if(e.target.selectedIndex===2)a.chosen++;else wrong();};
      return;
    }
    const sel=q('#sel'),field=q('#field'),input=q('#rc_select_8'),value=q('.ant-select-selection-item');
    if(kind==='flat'){
      q('#row').prepend(q('#collection').parentNode);
      q('#row').prepend(document.createElement('label'));
      q('#row').firstChild.textContent='其他';
      q('#row').append(q('.ant-form-item-label label'),sel);
    }
    if(kind==='shared-id')q('#collection').setAttribute('aria-controls',key);
    if(kind==='existing-other')value.textContent='虚构演绎';
    if(kind==='search-only'){value.remove();input.value=label;}
    if(kind==='placeholder'){value.className='ant-select-selection-placeholder';value.textContent=label;}
    if(kind==='bound-distractor'||kind==='foreign'){
      const trap=document.createElement('div');
      trap.innerHTML='<div role="listbox" id="elsewhere"><div role="option">'+label+'</div></div>';
      trap.onclick=wrong;
      q('#collection').setAttribute('aria-controls','elsewhere');
      document.body.append(trap);
    }
    if(kind==='hidden-value'){value.textContent=label;value.setAttribute('aria-hidden','true');}
    if(kind==='title-only'){value.title=label;value.textContent='请选择';}
    const open=()=>{
      a.open++;
      if(['open-stuck','search-only','placeholder','hidden-value','title-only'].includes(kind))return;
      sel.classList.add('ant-select-open');
      input.setAttribute('aria-expanded','true');
      if(kind==='unlinked')return;
      tasks.push(()=>{
        // Real Ant virtual lists often have an invisible readout with duplicate text.
        const menu=document.createElement('div');
        menu.className='ant-select-dropdown ant-select-dropdown-placement-bottomLeft';
        document.body.append(menu);
        const item=kind==='negative'?'不含AI生成内容':kind==='alias'?'内容由AI生成':label;
        const rich=kind==='inline'?'<span>'+item+'</span><span>适用于通过生成式工具创作的作品</span>':kind==='description'?'<div>'+item+'</div><div>本作品使用生成式工具</div>':item;
        const body='<div class="ant-select-item ant-select-item-option" label="'+item+'">'+
          '<div class="ant-select-item-option-content">'+rich+'</div></div>';
        const other='<div class="ant-select-item-option" id="unrelated">其他说明</div>';
        menu.innerHTML='<div id="'+key+'" role="listbox" style="height:0;width:0;overflow:hidden">'+
          '<div role="option">'+label+'</div></div><div class="rc-virtual-list-holder-inner">'+
          (kind==='not-first'?other+body:body+other)+(kind==='duplicate'?body:'')+'</div>';
        menu.querySelector('[role=option]').onclick=wrong;
        for(const attr of ['aria-hidden="true"','style="display:none"','style="visibility:hidden"','hidden']){
          const trap=document.createElement('div');
          trap.innerHTML='<div '+attr+'>'+body+'</div>';
          trap.onclick=wrong;menu.appendChild(trap);
        }
        q('#unrelated').onclick=wrong;
        const option=menu.querySelector('.ant-select-item');
        if(kind==='disabled')option.classList.add('ant-select-item-option-disabled');
        if(kind==='wrong-attribute')option.setAttribute('label','其他内容');
        option.onclick=()=>{
          a.chosen++;
          if(kind==='still-open'){value.textContent=item;return;}
          tasks.push(()=>{
            input.setAttribute('aria-expanded','false');
            sel.classList.remove('ant-select-open');
            menu.classList.add('ant-select-dropdown-hidden');menu.style.display='none';
            tasks.push(()=>{
              if(kind!=='stale'){
                const next=value.cloneNode();
                next.textContent=item;next.title=item;
                value.replaceWith(next);
              }
            });
          });
        };
      });
    };
    field[kind==='click'?'onclick':'onmousedown']=open;
  },{kind,label});
  if(process.env.MC_TEST_PREVIOUS){
    const old=await import(pathToFileURL(join(process.env.MC_TEST_PREVIOUS,'runtime/uploader/opencli_backend/ai_declaration.mjs')));
    for(const kind of ['nested','click','description']){
      await setup(kind);
      const issue=await old.ensureAi(io,platform,args,{},tick);
      assert.equal(issue?.err,AI_BLOCKED);
      assert.equal(issue?.submitted,false);
      assert.equal((await events()).chosen,0);
      console.log('PASS offline 2.5.1 reproduced',kind,issue.detail);
    }
  }
  for(const kind of ['nested','split','flat','click','description','inline','bound-distractor','owned','no-id','not-first','native','alias','preselected']){
    await setup(kind);
    const fields={};
    const issue=await ensureAi(io,platform,args,fields,tick);
    assert.equal(issue,null,kind+' '+JSON.stringify(issue));
    assert.equal(fields.ai_label,kind==='alias'?'内容由AI生成':label);
    assert.equal(fields.ai_declared,true);
    assert.equal(await verifyAi(io,platform,args,fields),null);
    assert.deepEqual(await events(),{open:['native','preselected'].includes(kind)?0:1,chosen:kind==='preselected'?0:1,wrong:0,guard:0});
    // Only the spy can run. The tab contains no actual publisher.
    assert.equal(await guard(),1);
    await tab.evaluate(()=>{document.querySelector('#copyright').checked=true;});
    assert.equal(await guard(),AI_BLOCKED);
    assert.equal((await verifyAi(io,platform,args,fields)).ai_step,'verify');
    assert.equal((await events()).guard,1);
    console.log('PASS',kind); count++;
  }
  const expected={missing:'locate','duplicate-label':'locate',original:'conflict','shared-id':'menu','existing-other':'conflict',agreement:'conflict','other-value':'conflict',
    'open-stuck':'open','search-only':'open',placeholder:'open','hidden-value':'open','title-only':'open',foreign:'menu',unlinked:'menu',duplicate:'option',
    negative:'option','wrong-attribute':'option',disabled:'choose',stale:'readback','still-open':'readback'};
  for(const [kind,step] of Object.entries(expected)){
    await setup(kind);
    const result=await ensureAi(io,platform,args,{},tick);
    assert.equal(result?.err,AI_BLOCKED,kind);
    assert.equal(result.ai_step,step,kind+' '+JSON.stringify(result));
    assert.equal(result.ai_trace.at(-1),step);
    assert.equal(result.submitted,false);assert.equal(result.fields.ai_declared,false);
    assert.equal(await guard(),AI_BLOCKED);
    const e=await events();
    assert.ok(e.open<=1);assert.equal(e.wrong,0);assert.equal(e.guard,0);
    assert.equal(e.chosen,step==='readback'?1:0);
    console.log('PASS',kind,result.ai_step); count++;
  }
  for(const lost of ['open','choose']){
    await setup('nested');
    const result=await ensureAi({...io,evaluateOnce:async code=>{
      const r=await evaluate(code);if(r.action===lost)throw Error('lost write acknowledgement');return r;
    }},platform,args,{},tick);
    assert.equal(result.ai_step,lost);
    assert.equal(result.submitted,false);
    assert.deepEqual(await events(),{open:1,chosen:lost==='choose'?1:0,guard:0,wrong:0});
    console.log('PASS no replay',lost);count++;
  }
  assert.deepEqual(requests,[]);
  console.log('PASS',count,'Kuaishou synthetic tests, zero external requests');
}finally{
  await browser.close();
}
