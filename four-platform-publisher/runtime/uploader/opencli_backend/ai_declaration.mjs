// Only the declaration field can prove an AI label. A disclosure in the
// description, draft text, instructions or an open list is never sufficient.
import {inspectKuaishou} from './kuaishou_declaration.mjs';
import {originalExpression} from './tencent_original.mjs';

const rules = {
  douyin:   {origin:'https://creator.douyin.com', titles:['自主声明','添加自主声明','作品声明'], labels:['内容由AI生成']},
  kuaishou: {origin:'https://cp.kuaishou.com', titles:['作者声明'], labels:['内容为AI生成','内容由AI生成']},
  tencent:  {origin:'https://channels.weixin.qq.com', titles:['视频标注'], labels:['含AI生成内容','含有AI生成内容']},
  bilibili: {origin:'https://member.bilibili.com', titles:['创作声明'], labels:['含AI生成内容','含有AI生成内容']},
};

// Serialized into the editor. Recompute the active, visible target for every
// write. Never use a page-wide "first AI text" or click a global confirm button.
function inspectAi({platform, origin, titles, labels, action, openedHere, phase='initial'}) {
  const stop = reason => ({state:'blocked',reason});
  const wait = {state:'waiting'};
  if (location.origin !== origin) return stop('创作页面已改变');
  const root = platform==='tencent'
    ? document.querySelector('wujie-app')?.shadowRoot || document.querySelector('iframe')?.contentDocument || document
    : document;
  const all = (scope,selector) => [...scope.querySelectorAll(selector)];
  const skip = '[hidden],[inert],[aria-hidden=true],[contenteditable],.input-editor,.ql-editor,#work-description-edit,[class*=preview i]';
  const visible = el => {
    if (!el || el.closest(skip)) return false;
    const b=el.getBoundingClientRect(), s=el.ownerDocument.defaultView.getComputedStyle(el);
    return b.height>0 && b.width>0 && s.visibility!=='hidden' && s.display!=='none' && s.opacity!=='0';
  };
  const compact = s => String(s||'').replace(/[\s\u200b\ufeff]/g,'');
  const text = el => compact(el?.innerText);
  const disabled = el => el.matches(':disabled') || el.closest('[aria-disabled=true],[inert],[class*=disabled i]');
  function act(state,el) {
    if (!visible(el) || disabled(el) || el.closest('a,[type=submit]')) return stop('声明控件不可用');
    if (state!==action) return {state};
    el.scrollIntoView({block:'center'});
    if (state==='open' && el.matches('.ant-select-selector')) {
      const W=el.ownerDocument.defaultView;
      el.dispatchEvent(new W.MouseEvent('mousedown',{bubbles:true,button:0}));
    } else el.click();
    return {state:'changed',action};
  }

  // Some forms show a separate copyright/original switch. Never toggle it
  // or treat an original declaration as a content label.
  const originals=all(root,'input[type=checkbox],input[type=radio],[role=checkbox],[role=radio],[role=switch]')
    .filter(c=>{
      const row=c.closest('label')||c.labels?.[0]||c;
      return visible(row) && /^(?:已)?(?:声明原创|原创声明)$/.test(compact(c.getAttribute('aria-label'))||text(row)) &&
        (c.checked || c.indeterminate || c.getAttribute('aria-checked')==='true' || c.getAttribute('aria-checked')==='mixed');
    });
  if(originals.length)return stop('页面已选原创声明或状态不明确，请在原页核对');
  const dialogs=all(root,'.semi-modal-content,.weui-desktop-dialog,[role=dialog],[role=alertdialog],.ant-modal').filter(visible);
  const review=platform==='tencent' && action==='review' && dialogs.length===1;
  if (dialogs.length && !review) {
    const modals=dialogs.filter(d=>d.matches('.semi-modal-content') && /请选择声明类型/.test(text(d)));
    const modal=modals[0];
    if(platform!=='douyin'||modals.length!==1||dialogs.some(d=>!d.contains(modal))||
       /同意|协议|原创|授权|扫码|实名|开通|验证码/.test(text(modal)))return stop('有其他弹窗或协议需要核对');
    const rows=all(modal,'label.semi-radio').filter(e=>visible(e)&&labels.includes(text(e.querySelector('.semi-radio-addon')||e)));
    if(rows.length>1)return stop('自主声明选项不唯一');
    if(!rows.length)return wait;
    const radios=all(rows[0],'input[type=radio]');
    if(radios.length!==1||disabled(radios[0]))return stop('无法核对自主声明单选项');
    if(!radios[0].checked)return act('choose',rows[0]);
    const confirm=all(modal,'button').filter(b=>visible(b) && text(b)==='确定');
    return confirm.length===1 ? act('confirm',confirm[0]) : stop('无法识别唯一的声明确认按钮');
  }

  if(platform==='douyin'){
    const menuSelector='.ant-select-dropdown,.weui-desktop-dropdown__list,.weui-desktop-dropdown__list-wrp,.semi-select-dropdown,[role=listbox],[role=menu]';
    const optionSelector='.bcc-option,.ant-select-item-option,.weui-desktop-dropdown__list-ele,.semi-select-option,[role=option],[role=menuitem]';
    const heading=all(root,'label,div,span,p,dt').filter(e=>visible(e) && !e.children.length &&
      titles.includes(text(e).replace(/[：:*]+$/,'')) && !e.closest(menuSelector));
    if(heading.length>1)return stop('声明位置不唯一');
    if(!heading.length)return wait;
    const label=heading[0];
    const scope=label.closest('.form-item,.ant-form-item,.semi-form-field,.weui-desktop-form__control-group') || label.parentElement;
    if(!scope||scope.matches('body,form,main')||scope.querySelector('[contenteditable],textarea,#work-description-edit'))return wait;
    const candidates=all(scope,'span,div,button,[role=combobox]').filter(el=>
      visible(el) && !el.closest(menuSelector+','+optionSelector) && !el.children.length &&
      (labels.includes(text(el)) || /^(?:请选择自主声明|请选择声明类型|选择视频标注|请选择视频标注)$/.test(text(el))));
    if(candidates.length>1)return stop('无法区分多个声明控件');
    const field=candidates[0];
    if(!field)return wait;
    const control=field.closest('.ant-select,.bcc-select,.weui-desktop-dropdown,[role=combobox]')||field;
    const bound=control.querySelector('[aria-controls],[aria-owns]') || control;
    const menuId=bound.getAttribute('aria-controls')||bound.getAttribute('aria-owns');
    const connected=menuId && root.getElementById(menuId);
    const menus=all(scope,menuSelector).filter(visible);
    const menu=connected ? (connected.closest('.ant-select-dropdown,.semi-select-dropdown') || connected) : menus.length===1?menus[0]:null;
    const opened=bound.getAttribute('aria-expanded')==='true'||control.classList.contains('ant-select-open');
    const options=menu?all(menu,optionSelector).filter(visible):[];
    const shown=text(field.querySelector('.ant-select-selection-item'))||compact(field.querySelector('input')?.value)||text(field);
    if(!opened && !options.length && labels.includes(shown))return {state:'ready',label:shown};
    if(options.length){
      const matches=options.filter(el=>labels.includes(text(el.querySelector('.ant-select-item-option-content')||el)));
      if(matches.length>1)return stop('AI 声明选项不唯一');
      return matches.length ? act('choose',matches[0]) : wait;
    }
    if(opened || labels.includes(shown))return wait;
    return act('open',field);
  }

  // Tencent and Bilibili render their selected value separately from the list.
  // Resolve both on each read so an asynchronous rerender cannot reuse stale nodes.
  const blocked=(step,reason)=>({...stop(reason),step});
  const waiting=(step,reason)=>({...wait,step,reason});
  const shown=e=>visible(e)&&e.checkVisibility?.({checkOpacity:true,checkVisibilityCSS:true})!==false;
  const menuSelector='.weui-desktop-dropdown__list,.weui-desktop-dropdown__list-wrp,.bcc-select-list,.bcc-select-dropdown,[role=listbox],[role=menu]';
  const optionSelector='.weui-desktop-dropdown__list-ele,.bcc-option,[role=option],[role=menuitem],[role=menuitemradio]';
  const outside=e=>shown(e)&&!e.closest(menuSelector+','+optionSelector+',.weui-desktop-dialog,[role=dialog],[role=alertdialog],[role=tooltip]');
  const top=nodes=>nodes.filter(e=>!nodes.some(o=>o!==e&&o.contains(e)));
  const wx=platform==='tencent';
  let row,fields;
  if(wx){
    const headings=all(root,'label,div,span,p,dt').filter(e=>outside(e)&&
      titles.includes(text(e).replace(/^[*＊]+|[：:*＊]+$/gu,'')));
    const leaves=headings.filter(h=>!headings.some(o=>o!==h&&h.contains(o)));
    if(leaves.length>1)return blocked('locate','视频标注字段不唯一');
    if(!leaves.length)return waiting('locate','未找到视频标注字段');
    row=leaves[0].closest('.form-item,.ant-form-item,.weui-desktop-form__control-group')||leaves[0].parentElement;
    if(!row||row.matches('body,form,main')||row.querySelector('[contenteditable],textarea'))return blocked('locate','无法限定视频标注所在行');
    fields=top(all(row,'.weui-desktop-dropdown__switch,.weui-desktop-dropdown__selected,[role=combobox],button,[aria-haspopup=listbox],[aria-haspopup=menu]')
      .filter(e=>outside(e)&&!e.contains(leaves[0])));
    if(!fields.length){
      // Old finder editors expose the trigger as a direct span in the form row.
      fields=all(row,':scope > span,:scope > div').filter(e=>outside(e)&&!e.children.length&&
        (labels.includes(text(e))||/^(请选择|选择)视频标注$/.test(text(e)))&&!e.matches('[class*=hint i],[class*=help i]'));
    }
  }else{
    const selectors=all(root,'.statement-content .bcc-select').filter(outside);
    if(selectors.length>1)return blocked('locate','创作声明字段不唯一');
    row=selectors[0];
    if(!row)return waiting('locate','未找到创作声明字段');
    fields=top(all(row,'.bcc-select-input-wrap,[role=combobox]').filter(outside));
  }
  if(fields.length>1)return blocked('locate','声明控件不唯一');
  const field=fields[0];
  if(!field)return waiting('locate','未找到声明控件');
  if(disabled(field))return blocked('locate','声明控件不可用');
  const control=field.closest('.weui-desktop-dropdown,.bcc-select')||field;
  const bindings=[control,...all(control,'[aria-expanded],[aria-controls],[aria-owns]')].filter(outside);
  const expanded=bindings.some(e=>e.getAttribute('aria-expanded')==='true');
  const ids=new Set(bindings.flatMap(e=>['aria-controls','aria-owns'].flatMap(attr=>
    (e.getAttribute(attr)||'').split(/\s+/).filter(Boolean))));
  if(ids.size>1)return blocked('menu','声明下拉框关联了多个列表');
  const id=[...ids][0];
  const roots=root.host?[root,root.ownerDocument]:[root];
  const byId=id?roots.flatMap(r=>all(r,'#'+CSS.escape(id))):[];
  if(byId.length>1)return blocked('menu','声明下拉列表标识重复');
  const local=top(all(row,menuSelector).filter(shown));
  if(local.length>1)return blocked('menu','声明行包含多个下拉列表');
  let menu=byId[0];
  if(menu){
    if(roots.some(r=>all(r,'[aria-controls],[aria-owns]').some(e=>outside(e)&&!control.contains(e)&&
       [e.getAttribute('aria-controls'),e.getAttribute('aria-owns')].some(v=>v?.split(/\s+/).includes(id)))))
      return blocked('menu','另一个控件也关联了同一列表');
    if(!menu.matches(menuSelector)||menu.contains(field))return blocked('menu','声明下拉列表关联异常');
    if(local.length&&!local[0].contains(menu)&&!menu.contains(local[0]))return blocked('menu','声明下拉列表与当前字段冲突');
  }else if(!id){
    menu=local[0];
    // Some versions append a popup adjacent to the editor without an ID.
    // Accept it only after opening this field, with no existing popup and
    // no other selector claiming that list.
    if(!menu&&!all(row,optionSelector).some(shown)){
      const detached=top(all(root,menuSelector).filter(shown));
      if(detached.length>1)return blocked('menu','页面存在多个未关联的下拉列表');
      if(detached.length){
        const popup=detached[0];
        if(!openedHere||(!wx&&!expanded)||popup.hasAttribute('aria-labelledby')||
          (popup.id&&all(root,'[aria-controls],[aria-owns]').some(e=>shown(e)&&
            [e.getAttribute('aria-controls'),e.getAttribute('aria-owns')].some(v=>v?.split(/\s+/).includes(popup.id))))||
          all(root,'[aria-expanded=true]').some(e=>outside(e)&&!control.contains(e)))
          return blocked('menu','无法将下拉列表与声明字段关联');
        menu=popup;
      }
    }
  }
  // A list with a stale aria-controls target must not fall back to other controls.
  if(id&&!menu&&local.length)return blocked('menu','声明控件指向的列表不匹配');
  const options=top(all(menu||row,optionSelector).filter(shown));
  const openList=menu&&shown(menu);
  if(options.length){
    if(phase==='choose')return waiting('readback','点选后声明列表尚未关闭');
    if(id&&!menu)return blocked('menu','声明下拉列表未关联');
    if(!openedHere&&!expanded)return blocked('menu','声明列表已打开，请先核对当前选择');
    const matches=options.filter(e=>labels.includes(text(e)));
    if(matches.length>1)return blocked('option','AI 声明选项不唯一');
    if(!matches.length)return waiting('option','未找到名称完全匹配的 AI 生成选项');
    if(disabled(matches[0]))return blocked('option','AI 声明选项不可用');
    return act('choose',matches[0]);
  }
  if(expanded||openList)return waiting('menu','声明下拉列表尚未就绪或未关闭');

  // A placeholder, search keyword, hidden input, unrelated text or a menu
  // item must never satisfy the same check that guards the submit action.
  const placeholder=field.matches('[class*=placeholder i]')||all(field,'[class*=placeholder i]').some(shown);
  const inputs=[field,...all(field,'input')].filter(e=>e.matches('input')&&outside(e)&&compact(e.value));
  if(inputs.some(i=>!i.readOnly))return blocked('readback','声明输入框中仍有搜索词');
  const values=new Set([text(field),...inputs.map(i=>compact(i.value))].filter(Boolean));
  if(values.size>1)return blocked('readback','声明字段存在互相冲突的值');
  const value=[...values][0];
  if(!placeholder&&labels.includes(value))return {state:'ready',label:value};
  if(placeholder&&labels.includes(value))return blocked('readback','只看到 AI 声明占位提示');
  if(value&&!/^(?:请选择|选择)(?:创作声明|声明|视频标注|标注)?$/.test(value))
    return blocked('conflict','声明字段已有其他选项或值不明确');
  if(phase==='choose')return waiting('readback','未能确认声明已选中');
  if(openedHere)return waiting('open','未能确认声明列表已展开');
  return act('open',field);
}

// The one known optional Tencent prompt hides the regular original guard.
// This read-only probe must run inside confirmPublish's own dialog checks.
export function reviewTencentAiExpression(){
  return '('+inspectAi.toString()+')('+JSON.stringify({platform:'tencent',...rules.tencent,action:'review'})+')';
}

function expression(platform,args,action='inspect',openedHere=false,phase='initial'){
  if(platform==='kuaishou')
    return '('+inspectKuaishou.toString()+')('+JSON.stringify({...rules.kuaishou,action,openedHere,phase})+')';
  const inspect='('+inspectAi.toString()+')('+JSON.stringify({platform,...rules[platform],action,openedHere,phase})+')';
  if(platform!=='tencent')return inspect;
  const original=originalExpression(args.shortTitle||args.title);
  return '(["absent","unselected"].includes('+original+'.state) ? '+inspect+
    ' : {state:"blocked",reason:"视频号原创已勾选或无法核对，请在原页确认"})';
}

export const AI_BLOCKED='ai_declaration_unverified';
const aiSteps={
  locate:'定位声明字段',open:'打开声明下拉框',menu:'关联声明选项列表',option:'识别 AI 选项',
  choose:'选择 AI 选项',confirm:'确认声明',readback:'回读已选声明',conflict:'核对声明冲突',
  verify:'再次核对声明',guard:'提交前核对声明'
};
const timeoutReasons={
  locate:'未找到唯一可用的声明字段',open:'未确认声明下拉框已展开',menu:'未找到与该字段关联的可用下拉列表',
  option:'列表中没有可确认的 AI 生成选项',choose:'未能确认选项操作',
  confirm:'未能确认声明',readback:'列表未收起或未连续读到一致的已选值'
};
export function aiIssue(fields,reason='提交前声明状态已变化',step='guard',trace=[]){
  if(!Object.hasOwn(aiSteps,step))step='locate';
  if(/不能同时要求原创|声明与 AI 标注冲突/.test(reason))step='conflict';
  const ai_trace=trace.slice(-15);
  if(ai_trace.at(-1)!==step)ai_trace.push(step);
  return {ok:false,err:AI_BLOCKED,submitted:false,stage:'ai_declaration',
    ai_step:step,ai_reason:reason,ai_trace,
    confirmation_required:true,confirmation_kind:'ai_declaration',
    fields:{...fields,ai_declared:false,ai_label:undefined},
    detail:'工具未提交。'+aiSteps[step]+'时，'+reason+'。请在原页面核对 AI 生成声明和作品状态，勿重复上传。'};
}

// Every write is issued once and re-resolves the scoped control on that page.
// Keep diagnostics structural. Never include a menu dump, account or page HTML.
export async function ensureAi(page,platform,args,fields,wait=ms=>new Promise(r=>setTimeout(r,ms))){
  if(args.aiGenerated!==true)return null;
  if(args.requireOriginal || args.autoOriginal || args.directIfOffered || args.reviewedRetry)return aiIssue(fields,'AI 稿不能同时要求原创声明','conflict');
  if(platform==='bilibili' && args.creationDeclaration && !rules.bilibili.labels.includes(args.creationDeclaration))
    return aiIssue(fields,'B站创作声明与 AI 标注冲突','conflict');
  const steps=['open','choose','confirm'];
  const trace=['locate'];
  let last=-1,verified='',step='locate',lastReason='',writing=false;
  const mark=name=>{
    step=name;
    if(trace.at(-1)!==step)trace.push(step);
  };
  const fail=reason=>aiIssue(fields,reason,step,trace);
  try{
    for(let n=0;n<(platform==='kuaishou'?40:26);n++){
      const phase=steps[last]||'initial';
      const result=await page.evaluate(expression(platform,args,'inspect',last>=0,phase));
      const reason=typeof result?.reason==='string'?result.reason:'';
      const hint=Object.hasOwn(aiSteps,result?.step)?result.step:null;
      if(result?.state==='blocked'){
        mark(hint||(/原创|协议|弹窗/.test(reason)?'conflict':step));
        return fail(reason||'声明状态不明确');
      }
      if(result?.state==='ready' && rules[platform].labels.includes(result.label)){
        mark('readback');
        if(verified===result.label){
          Object.assign(fields,{ai_declared:true,ai_label:verified});
          return null;
        }
        verified=result.label;
        lastReason='';
      }else{
        verified='';
        const index=steps.indexOf(result?.state);
        if(index>last){
          mark(result.state);
          writing=true;
          const write=await page.evaluateOnce(expression(platform,args,result.state,last>=0,phase));
          if(write?.state!=='changed'||write.action!==result.state){
            if(Object.hasOwn(aiSteps,write?.step))mark(write.step);
            return fail(write?.reason||'控件在操作前发生变化，未重试');
          }
          writing=false;
          last=index;
          lastReason='';
          mark(index===0?'open':'readback');
        }else{
          mark(last>=1?'readback':hint||(last===0?(index===0?'open':'option'):'locate'));
          lastReason=reason;
        }
      }
      await wait(220);
    }
    return fail(lastReason||timeoutReasons[step]||'声明状态未能稳定');
  }catch{
    return fail(writing?'页面没有返回明确的操作结果，未重复点击':'未能读取声明控件状态');
  }
}

// When preparation continues after selection, verify without opening or
// changing the field again. A reset invalidates the prior evidence.
export async function verifyAi(page,platform,args,fields){
  if(args.aiGenerated!==true)return null;
  try{
    const result=await page.evaluate(expression(platform,args));
    if(result.state==='ready' && fields.ai_declared===true && result.label===fields.ai_label)return null;
    return aiIssue(fields,result.reason||'声明状态已改变','verify');
  }catch{return aiIssue(fields,'无法再次核对 AI 声明','verify');}
}

// Recheck the exact declaration immediately before the sole submit action,
// in the same browser call. Never re-enter this function to retry a click.
export function guardedAiSubmit(page,platform,args,clickExpression){
  if(args.prepareOnly || args.aiGenerated!==true || args.requireOriginal || args.autoOriginal || args.directIfOffered || args.reviewedRetry)
    throw Error('仅已选择 AI 声明的正式任务可提交');
  return page.evaluateOnce('('+expression(platform,args)+'.state==="ready" ? ('+clickExpression+') : "'+AI_BLOCKED+'")');
}
