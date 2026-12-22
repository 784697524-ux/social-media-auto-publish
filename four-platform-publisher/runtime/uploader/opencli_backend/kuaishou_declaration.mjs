// Runs inside a single editor evaluation, including the pre-submit guard. Keep
// this self-contained. Opening a list or finding an option never proves selection.
export function inspectKuaishou({origin,labels,action,openedHere,phase='initial'}){
  const stop=(step,reason)=>({state:'blocked',step,reason});
  const wait=(step,reason)=>({state:'waiting',step,reason});
  const back=()=>wait('readback','下拉框未收起，或作者声明未回显所选 AI 标注');
  if(location.origin!==origin||origin!=='https://cp.kuaishou.com')return stop('conflict','已离开快手创作者页');
  const all=(el,q)=>[...el.querySelectorAll(q)];
  const compact=s=>String(s||'').replace(/[\s\u200b-\u200f\ufeff]/gu,'');
  const text=el=>compact(el?.innerText);
  const heading=s=>compact(s).replace(/^[*＊]|[：:*＊?？]+$/gu,'')==='作者声明';
  const menuSel='.ant-select-dropdown,.ant-dropdown,[role=listbox],[role=menu]';
  const optionSel='.ant-select-item-option,.ant-select-dropdown-menu-item,.ant-dropdown-menu-item,[role=option],[role=menuitem]';
  const controlSel='.ant-select,.ant-select-selector,.ant-select-selection,[role=combobox],[aria-haspopup=listbox],select';
  const omit='[hidden],[inert],[aria-hidden=true],[contenteditable]:not([contenteditable=false]),#work-description-edit,.ant-select-dropdown-hidden,.ant-dropdown-hidden,[class*=preview i],.ant-tooltip,[role=tooltip]';
  const visible=el=>{
    if(!el?.isConnected||el.closest(omit)||!el.getClientRects().length)return false;
    const r=el.getBoundingClientRect();
    if(!r.height||!r.width)return false;
    for(let n=el;n&&n!==document.body;n=n.parentElement){
      const s=getComputedStyle(n);
      if(s.visibility!=='visible'||s.display==='none'||s.opacity==='0')return false;
      // Ant keeps a zero-height copy of the options for assistive software.
      if((s.overflowY==='hidden'||s.overflowY==='clip')&&!n.getBoundingClientRect().height)return false;
    }
    return true;
  };
  const disabled=el=>el.matches(':disabled')||el.closest('[aria-disabled=true],[inert],.ant-select-disabled,.ant-select-item-option-disabled,.ant-select-dropdown-menu-item-disabled');
  const outer=nodes=>nodes.filter(n=>!nodes.some(m=>n!==m&&m.contains(n)));
  const picked=phase==='choose'||phase==='confirm';
  const changed=step=>({state:'changed',action,step});
  const select=(step,el)=>{
    if(!visible(el)||disabled(el)||el.closest('a,[type=submit],form button:not([type])')||getComputedStyle(el).pointerEvents==='none')
      return stop(step,'声明控件已不可操作');
    if(action!==step)return {state:step,step};
    // rc-select listens to mousedown for the trigger, other versions to click.
    // One gesture only, on the same visible element. Never retarget a rerender.
    el.scrollIntoView({block:'nearest',behavior:'instant'});
    const rect=el.getBoundingClientRect();
    for(const type of ['pointerdown','mousedown','pointerup','mouseup','click']){
      if(!visible(el)||disabled(el))break;
      const C=type.startsWith('pointer')?PointerEvent:MouseEvent;
      el.dispatchEvent(new C(type,{bubbles:true,cancelable:true,composed:true,view:window,button:0,
        buttons:type.endsWith('down')?1:0,pointerType:'mouse',isPrimary:true,detail:1,
        clientX:rect.left+rect.width/2,clientY:rect.top+rect.height/2}));
    }
    return changed(step);
  };
  if(all(document,'[role=dialog],[role=alertdialog],.ant-modal,iframe[src*="/pc/identity/qrcode"]').some(visible))
    return stop('conflict','请先核对快手弹窗或验证要求');
  const checks=all(document,'input[type=checkbox],input[type=radio],[role=checkbox],[role=radio],[role=switch]');
  if(checks.some(c=>{
    const row=c.closest('label')||c.labels?.[0]||c;
    return visible(row)&&/^(已)?(声明原创|原创声明)$/.test(compact(c.getAttribute('aria-label'))||text(row))&&
      (c.checked||c.indeterminate||['true','mixed'].includes(c.getAttribute('aria-checked')));
  }))return stop('conflict','页面有原创勾选或状态不明确');

  // Resolve a label with nested spans, an asterisk or help icon. Only use its
  // associated control or a unique control in its own small form row.
  const isName=el=>{
    if(heading(el.textContent))return true;
    // Exclude help icons (incl. SVG titles), not arbitrary suffixes.
    if(!el.children.length||el.childNodes.length>10)return false;
    const parts=[...el.childNodes].filter(n=>!n.matches?.('svg,i,[aria-hidden=true],[role=img],.anticon,.ant-tooltip,[role=tooltip]'));
    return heading(parts.map(n=>n.textContent).join(''));
  };
  const names=all(document,'label,span,div,dt,p,legend,strong,b').filter(el=>
    isName(el)&&!el.closest(menuSel+','+controlSel+','+optionSel)&&visible(el));
  const anchors=names.filter(n=>!names.some(m=>m!==n&&n.contains(m)));
  if(anchors.length>1)return stop('locate','存在多个可见的作者声明字段');
  if(!anchors.length)return wait('locate','未定位到作者声明标签');
  const anchor=anchors[0];
  const label=anchor.closest('label');
  const direct=label?.control;
  let control=direct?.closest('.ant-select')||direct;
  // A flat row can have repeated label + ant-select pairs in one container.
  const adjacent=label?.nextElementSibling;
  if(!control&&adjacent?.matches('.ant-select,select')&&
     (!adjacent.nextElementSibling||adjacent.nextElementSibling.matches('label'))&&
     !label.htmlFor)control=adjacent;
  if(!control){
    let row=anchor.parentElement;
    for(let i=0;i<4&&row&&!row.matches('body,main,form');i++,row=row.parentElement){
      if(row.querySelector('#work-description-edit,textarea,[contenteditable=true]'))break;
      const items=outer(all(row,controlSel).filter(n=>!n.closest(menuSel)&&visible(n)));
      if(items.length>1)return stop('locate','作者声明附近存在多个下拉框');
      if(items.length){control=items[0];break;}
      if(row.matches('.ant-form-item,.form-item'))break;
    }
  }
  if(!control||!control.matches(controlSel)||!visible(control))return wait('locate','未匹配作者声明对应的下拉框');
  if(disabled(control))return stop('open','作者声明控件不可用');
  const ready=label=>({state:'ready',step:'readback',label});
  const otherChoice=s=>!!s&&!labels.includes(s)&&!/^(?:请选择|选择)(?:作者|作品)?(?:声明|声明类型)?$/.test(s);
  if(control.matches('select')){
    if(control.multiple)return stop('conflict','作者声明为多选控件，请核对');
    const shown=compact(control.selectedOptions[0]?.label);
    if(labels.includes(shown))return ready(shown);
    if(picked)return back();
    if(otherChoice(shown))return stop('conflict','作者声明已选择其他标注');
    const hits=[...control.options].filter(o=>labels.includes(compact(o.label))&&!o.hidden);
    if(hits.length>1)return stop('option','AI 声明选项不唯一');
    if(!hits.length)return wait('option','未找到匹配的 AI 选项');
    if(disabled(hits[0]))return stop('choose','AI 声明选项不可用');
    if(action!=='choose')return {state:'choose',step:'choose'};
    control.selectedIndex=hits[0].index;
    for(const t of ['input','change'])control.dispatchEvent(new Event(t,{bubbles:true}));
    return changed('choose');
  }

  const triggers=outer(all(control,'.ant-select-selector,.ant-select-selection').filter(visible));
  if(triggers.length>1)return stop('locate','作者声明存在多个触发器');
  const field=triggers[0]||control;
  const bounds=[control,...all(control,'[aria-controls],[aria-owns],[aria-expanded]')].filter(n=>!n.closest(menuSel));
  const opened=control.matches('.ant-select-open')||bounds.some(n=>n.getAttribute('aria-expanded')==='true');
  const ids=new Set(bounds.flatMap(n=>['aria-controls','aria-owns'].flatMap(a=>(n.getAttribute(a)||'').split(/\s+/).filter(Boolean))));
  if(ids.size>1)return stop('menu','作者声明下拉列表关联不唯一');
  const id=[...ids][0];
  const related=id?all(document,'[id]').filter(n=>n.id===id):[];
  if(id&&all(document,'[aria-controls],[aria-owns]').some(el=>
    !control.contains(el)&&!el.contains(control)&&!el.closest(menuSel)&&visible(el)&&
    ['aria-controls','aria-owns'].some(a=>(el.getAttribute(a)||'').split(/\s+/).includes(id))))
    return stop('menu','作者声明与其他控件关联了同一弹层');
  if(related.length>1)return stop('menu','作者声明下拉列表标识重复');
  // aria-controls may point at an invisible accessibility mirror. Select only
  // the rendered options in its own popup, never another open dropdown.
  let menu=related[0]?.closest('.ant-select-dropdown,.ant-dropdown')||related[0];
  if(!id){
    const menus=outer(all(document,menuSel).filter(visible));
    const own=menus.filter(m=>control.contains(m));
    if(own.length===1)menu=own[0];
    else if(menus.length){
      if(menus.length!==1||!opened||!openedHere)return stop('menu','无法将弹层唯一关联到作者声明');
      const other=all(document,controlSel).some(c=>!control.contains(c)&&
        (c.matches('.ant-select-open,[aria-expanded=true]')||
         [c.getAttribute('aria-controls'),c.getAttribute('aria-owns')].some(k=>k&&menus[0].contains(document.getElementById(k)))));
      if(other)return stop('menu','检测到其他控件的下拉列表');
      menu=menus[0];
    }
  }
  const displayed=visible(menu);
  if(displayed&&!opened&&!openedHere)return stop('menu','声明列表已展开但状态不明确，请在原页核对');
  const values=outer(all(field,'.ant-select-selection-item,.ant-select-selection-selected-value,[data-selected-label]').filter(visible));
  if(values.length>1)return stop('readback','作者声明回显了多个已选值');
  const placeholder=all(field,'.ant-select-selection-placeholder,.ant-select-selection__placeholder,[class*=placeholder i]').some(visible);
  const explicitValue=values[0]||field;
  const masked=explicitValue.querySelector('[aria-hidden=true]:not(svg):not(.anticon),[hidden],input,textarea,[role=option],[role=menuitem]');
  const shown=masked?'':text(explicitValue);
  if(otherChoice(shown)&&!placeholder)return stop('conflict','作者声明已选择冲突标注');
  if(!opened&&!displayed&&labels.includes(shown)&&!placeholder)return ready(shown);
  if(picked)return back();
  if(!displayed){
    if(opened)return wait('menu','下拉框展开后未找到对应的可见列表');
    if(openedHere||phase==='open')return wait('open','作者声明下拉框未展开');
    return select('open',field);
  }
  const options=outer(all(menu,optionSel).filter(visible));
  const matches=options.filter(el=>{
    const main=el.querySelector('.ant-select-item-option-content')||el;
    if(!visible(main))return false;
    const rendered=text(main);
    const explicit=compact(el.getAttribute('label')||el.getAttribute('aria-label')||el.title);
    const first=compact(main.innerText?.trim().split(/\n/)[0]);
    // Accept extra explanatory text only when an independent title agrees.
    const firstChild=[...main.children].find(n=>visible(n)&&text(n));
    const named=first===explicit||firstChild&&text(firstChild)===explicit&&rendered.startsWith(explicit);
    const label=labels.includes(rendered)?rendered:labels.includes(explicit)&&named?explicit:'';
    return !!label&&(!explicit||explicit===label);
  });
  if(matches.length>1)return stop('option','AI 声明选项不唯一');
  if(!matches.length)return wait('option','已打开作者声明，未找到可见的 AI 生成选项');
  return select('choose',matches[0]);
}
