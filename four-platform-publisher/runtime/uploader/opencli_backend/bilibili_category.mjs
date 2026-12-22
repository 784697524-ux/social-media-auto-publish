// Serialized with the editor, including the final same-turn guard. A menu,
// recommended category, input search or numeric tid alone is not a visible
// selected category name. No static mapping from labels to numbers.
export function categoryInPage({expected,action,phase,all,available,visible,outside}){
  const wanted=expected.categoryName;
  const result=(reason,category=null)=>({category,validCategory:false,categoryIssue:reason});
  const match=value=>value===wanted;
  const label=e=>e?.innerText?.trim()||'';
  const roots=nodes=>nodes.filter(n=>!nodes.some(m=>m!==n&&m.contains(n)));
  const inField=e=>outside(e)&&!e.closest('[role=dialog],[class*=preview i],[class*=recommend i],.statement-content');
  const groups=roots(all('.type-content,.partition-content,.category-content,[data-field=category],[data-field=tid]').filter(inField));
  const fields=groups.length===1?groups[0]:document;
  if(groups.length>1)return result('检测到多个分区字段');
  const triggers=roots(all(groups.length
    ?'select,.bcc-select-input-wrap,.select-controller,[role=combobox],[aria-haspopup=listbox]'
    :'select[name=tid],select[aria-label="分区"],[role=combobox][aria-label="分区"]',fields).filter(inField)
    .filter(e=>!e.closest('[role=listbox],.bcc-select-list,.select-list,[role=option]')));
  if(triggers.length!==1)return result(triggers.length?'分区选择框不唯一':'未找到可核对的分区选择框');
  const field=triggers[0];
  const canClick=e=>available(e)&&!e.closest('a,button:not([type=button]),input[type=submit],input[type=image],[class*=placeholder i]')&&
    getComputedStyle(e).pointerEvents!=='none';
  if(!available(field))return result('分区字段暂不可用');
  const success={category:wanted,validCategory:true};
  if(field.tagName==='SELECT'){
    if(field.multiple)return result('分区控件为多选，需手动核对');
    const valid=option=>option&&!option.matches(':disabled,[hidden]')&&!option.closest('[hidden],optgroup:disabled')&&option.value;
    const read=option=>option.label.trim();
    const choice=field.selectedOptions[0];
    const actual=valid(choice)?read(choice):null;
    if(match(actual))return success;
    if(action!=='category'||phase!=='initial')return result('分区选中值与所填名称不符',actual);
    const options=[...field.options].filter(o=>valid(o)&&match(read(o)));
    if(options.length!==1)return result('未找到唯一同名分区',actual);
    field.selectedIndex=options[0].index;
    field.dispatchEvent(new Event('input',{bubbles:true}));
    field.dispatchEvent(new Event('change',{bubbles:true}));
    return {changed:'chosen'};
  }

  const controls=[field,...all('[role=combobox],[aria-controls],[aria-owns],[aria-expanded]',field)];
  const ids=new Set(controls.flatMap(c=>['aria-controls','aria-owns'].flatMap(a=>(c.getAttribute(a)||'').split(/\s+/).filter(Boolean))));
  const expanded=controls.some(c=>c.getAttribute('aria-expanded')==='true');
  const menus='[role=listbox],.bcc-select-list,.bcc-select-dropdown,.select-list,.type-list,.drop-down,.type-list-wrp';
  const container=field.closest('.bcc-select,.select-container')||groups[0];
  const linked=[...ids].map(id=>document.getElementById(id)).filter(e=>visible(e)&&inField(e)&&e.matches(menus));
  const local=container?all(menus,container).filter(inField):[];
  const displayed=roots([...new Set([...linked,...local])]);
  if(displayed.length>1)return result('有多个分区菜单');
  if(displayed.length){
    const menu=displayed[0];
    if(ids.size&&!linked.some(e=>menu===e||menu.contains(e)))return result('无法确认菜单属于分区字段');
    if(action!=='category'||phase==='chosen')return result('分区菜单未收起');
    const items=roots(all('[role=option],.bcc-option,.select-item,.drop-down-item,.type-item,[data-tid]',menu).filter(inField))
      .filter(e=>match(label(e)));
    if(items.length!==1||!canClick(items[0]))return result('未找到唯一可选的同名分区');
    items[0].click();
    return {changed:'chosen'};
  }
  if(expanded)return result('分区菜单尚未就绪');
  const names=all('.select-controller-val,.bcc-select-input-text,.selected-label,.category-name,[data-selected-label]',field);
  const placeholder=field.matches('[class*=placeholder i]')||all('[class*=placeholder i]',field).length>0;
  const inputs=[field,...all('input',field)].filter(e=>e.matches('input'));
  const editing=inputs.some(e=>!e.readOnly&&e.value);
  const values=new Set([...(names.length?names.map(label):[label(field)]),...inputs.filter(i=>i.readOnly).map(i=>i.value.trim())].filter(Boolean));
  const raw=values.size===1?[...values][0]:'';
  const actual=!placeholder&&!editing&&raw&&!/^请选择|^选择分区/.test(raw)&&raw.length<=64?raw:null;
  if(match(actual))return success;
  if(action==='category'&&phase==='initial'&&canClick(field)&&!editing&&values.size<=1){
    field.click();
    return {changed:'opened'};
  }
  return result('分区选中值与所填名称不符或无法回读',actual);
}
