// Serialized into the current editor. Every action rechecks the document, the
// draft title and its own target. Only read operations may be polled.
export function originalControl({action='inspect',title}) {
  const stop=(reason,kind='original_choice')=>({state:'blocked',reason,kind});
  if(location.origin+location.pathname!=='https://channels.weixin.qq.com/platform/post/create')
    return stop('视频号编辑页已改变');
  const root=document.querySelector('wujie-app')?.shadowRoot ||
    document.querySelector('iframe')?.contentDocument || document;
  const visible=e=>{
    if(!e||e.closest('[hidden],[aria-hidden=true]'))return false;
    const b=e.getBoundingClientRect(),s=e.ownerDocument.defaultView.getComputedStyle(e);
    return b.width>0 && b.height>0 && s.visibility!=='hidden' && s.display!=='none' && s.opacity!=='0';
  };
  const text=e=>(e.innerText||e.textContent||'').replace(/\s/g,'');
  const enabled=e=>!!e && !e.disabled && !e.matches(':disabled') &&
    !e.closest('[aria-disabled=true],[inert],.ant-checkbox-disabled,.ant-checkbox-wrapper-disabled') &&
    !/disabled/i.test(e.className);
  const titles=[...root.querySelectorAll('input[placeholder*="短标题"]')].filter(visible);
  if(!title||titles.length!==1||titles[0].value.trim()!==title.trim())return stop('视频号短标题已变化');
  const modalSelector='.weui-desktop-dialog,[role=dialog],[role=alertdialog],.ant-modal';
  const dialogs=[...root.querySelectorAll(modalSelector)].filter(visible);
  // Missing and ambiguous are different. The editor without the declaration
  // row also contains unrelated, hidden checkboxes. Never use the first one.
  const outside=e=>!e.closest(modalSelector+',.input-editor,[contenteditable=true]');
  const boxes=[...root.querySelectorAll('input[type=checkbox],[role=checkbox]')].filter(outside)
    .filter(e=>!e.matches('[role=checkbox]')||!e.querySelector('input[type=checkbox]'));
  const candidates=boxes.filter(e=>{
    const label=e.closest('label')||e.labels?.[0]||e;
    return visible(label)&&(e.closest('.declare-original-checkbox')||
      /声明原创|原创声明/.test(text(label)+(e.getAttribute('aria-label')||'')));
  });
  if(!candidates.length){
    if(dialogs.length)return stop('存在确认窗口，无法判断主表单的原创状态','other_confirmation');
    const markers=[...root.querySelectorAll('.declare-original-checkbox,[class*="original" i],.form-item,label,button,[role=checkbox],[role=switch],span')]
      .filter(e=>outside(e)&&visible(e)&&
        (e.matches('[class*="original" i]')||/声明原创|原创声明|原创权益/.test(text(e)+(e.getAttribute('aria-label')||''))));
    if(markers.length)return stop('页面有原创提示，但无法识别可用的声明控件');
    const editor=root.querySelector('.input-editor');
    if(!visible(editor)||!root.querySelector('.form-item'))return stop('视频号表单尚未就绪，无法核对原创入口');
    return {state:'absent',kind:'original_choice',reason:'当前编辑页没有可见的原创入口，所选模式要求先声明原创'};
  }
  if(candidates.length!==1||candidates[0].indeterminate)return stop('原创选项不唯一或处于半选状态');
  const box=candidates[0],label=box.closest('label')||box.labels?.[0];
  const named=label&&/^(?:声明原创|原创声明|已声明原创)$/.test(text(label));
  const known=box.matches('.declare-original-checkbox input[type=checkbox]')&&
    /^(?:声明原创|已声明原创)/.test(text(box.closest('.form-item')||label||box));
  if(!box.matches('input[type=checkbox]')||!visible(label)||(!named&&!known))
    return stop('无法核实原创控件的用途');
  if(!enabled(box)&&!dialogs.length)return stop('原创选项当前不可用');
  if(dialogs.length){
    const d=dialogs[0];
    if(dialogs.length!==1 || !d.matches('.weui-desktop-dialog'))
      return stop('出现其他确认窗口，已暂停','other_confirmation');
    const copy=text(d);
    if(!copy.startsWith('原创权益') ||
       !copy.includes('我已阅读并同意《原创声明须知》和《使用条款》。如滥用声明，平台将驳回并予以相关处置。') ||
       /扫码|实名|验证码|授权|付费|开通|签约/.test(copy) ||
       (copy.match(/《[^》]+》/g)||[]).length!==2)
      return stop('未匹配到已核对的原创协议，请在原页检查','original_terms');
    const terms=d.querySelectorAll('input[type=checkbox], [role=checkbox]');
    const agree=terms[0];
    const buttons=[...d.querySelectorAll('button')].filter(b=>visible(b)&&text(b)==='声明原创');
    if(!box.checked || terms.length!==1 || !agree.matches('input.ant-checkbox-input[type=checkbox]') ||
       !visible(agree.closest('label')) || agree.indeterminate || !enabled(agree) || buttons.length!==1)
      return stop('原创协议控件不唯一或不可用','original_terms');
    const confirmed=agree.checked && agree.parentElement.classList.contains('ant-checkbox-checked') &&
      agree.closest('label').classList.contains('ant-checkbox-wrapper-checked');
    if(action==='agree' && !agree.checked){
      agree.click();
      return {state:'agreement_clicked'};
    }
    if(action==='confirm' && confirmed && enabled(buttons[0])){
      buttons[0].click();
      return {state:'declaration_clicked'};
    }
    return {state:'terms',checked:agree.checked,ready:confirmed&&enabled(buttons[0])};
  }
  if(action==='select' && !box.checked && enabled(box)){
    box.click();
    return {state:'selected'};
  }
  return {state:box.checked?'declared':'unselected'};
}

const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export function originalExpression(title,action='inspect'){
  return '('+originalControl.toString()+')('+JSON.stringify({action,title})+')';
}

// An agreement checkbox alone is never proof of a declaration. A newly
// selected main checkbox can become true before the terms modal appears.
export async function declareOriginal(page,args,enter=()=>{},wait=sleep){
  if(args.aiGenerated || args.autoOriginal!==true || args.prepareOnly || args.directIfOffered || args.requireOriginal!==true)
    throw Error('本次操作未启用自动原创');
  const title=args.shortTitle||args.title;
  const inspect=()=>page.evaluate(originalControl,{title,action:'inspect'});
  const change=action=>page.evaluateOnce(originalExpression(title,action));
  const fail=(reason,kind='original_terms')=>({ok:false,reason,kind});
  async function poll(test,reason,stable=1){
    let count=0;
    for(let i=0;i<40;i++){
      const s=await inspect();
      if(s.state==='blocked')return s;
      count=test(s)?count+1:0;
      if(count>=stable)return s;
      await wait(200);
    }
    return {state:'blocked',reason,kind:'original_terms'};
  }
  enter('original');
  let state=await inspect();
  for(let i=0;i<5&&state.state==='absent';i++){
    await wait(250);
    state=await inspect();
  }
  if(state.state==='absent')return {...fail(state.reason,state.kind),missing:true};
  if(state.state==='blocked')return fail(state.reason,state.kind);
  if(state.state==='unselected'){
    const changed=await change('select');
    if(changed.state!=='selected')return fail(changed.reason||'原创选项已变化','original_choice');
    state=await poll(s=>s.state==='terms','未确认原创协议弹窗，已停止');
  }else if(state.state==='declared'){
    // Preselected by the platform. Do not toggle it or claim a new agreement.
    state=await poll(s=>s.state==='declared'||s.state==='terms','原创状态未稳定',4);
    if(state.state==='declared')return {ok:true,original_source:'preselected',original_checked:true};
  }
  if(state.state!=='terms')return fail(state.reason||'未识别原创协议',state.kind);
  enter('original_terms');
  if(!state.checked){
    const changed=await change('agree');
    if(changed.state!=='agreement_clicked' && !(changed.state==='terms' && changed.checked))
      return fail(changed.reason||'协议勾选状态已变化',changed.kind);
  }
  state=await poll(s=>s.state==='terms' && s.ready,'协议勾选或声明按钮未生效');
  if(!state.ready)return fail(state.reason,state.kind);
  enter('original_confirm');
  const changed=await change('confirm');
  if(changed.state!=='declaration_clicked')return fail(changed.reason||'声明原创按钮不可用',changed.kind);
  state=await poll(s=>s.state==='declared','未确认原创弹窗关闭和主表单勾选状态',3);
  if(state.state!=='declared')return fail(state.reason,state.kind);
  return {ok:true,original_source:'dialog',original_terms_checked:true,original_confirmed:true,original_checked:true};
}
