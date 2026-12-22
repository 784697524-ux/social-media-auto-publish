// Pure diagnostics and read-only checks. No transports, writes or automation of consent.
// Short-title and status rules adapted from the 2026-12-10 local project.
// Keep the current, stricter copy limits. The approved text is never rewritten.
export function shortTitleSuggestion(input) {
  const chars=[];
  for (const ch of String(input??'')) chars.push(/[\p{L}\p{N}]/u.test(ch)?ch:' ');
  const title=chars.join('').replace(/\s+/g,' ').trim();
  const points=Array.from(title);
  if(points.length<6)return null;
  if(points.length<=15)return title;
  const cut=points.slice(0,15);
  const split=cut.lastIndexOf(' ');
  return (split>=6?cut.slice(0,split):cut).join('').trim();
}

export function isAccessDenied(error){
  return /site[- ]safety policy|site safety gate|Browser Use rejected this action due to browser security policy|site access (?:denied|blocked)(?: by policy)?|站点安全策略(?:拒绝|阻止)|站点访问被拒绝/i.test(String(error?.message??error));
}

export function accessFailure(attempted,fields){
  return {ok:false,stage:'access',err:attempted?'submission_uncertain':'site_access_denied',
    access_blocked:true,submitted:attempted?null:false,fields,
    detail:attempted?'提交后访问受限，未取得回执，勿重发。':'站点安全策略拒绝访问，未提交，未切换入口。'};
}

// Adapted from the two separate dialogs in pub-test. A selected agreement
// checkbox is NOT evidence of a selected declaration on the main form.
export function readOriginalState(){
  const root=document.querySelector('wujie-app')?.shadowRoot ||
    document.querySelector('iframe')?.contentDocument || document;
  const visible=e=>{
    const b=e.getBoundingClientRect();
    if(!(b.width>0 && b.height>0) || e.closest('[hidden],[aria-hidden=true]'))return false;
    const cs=e.ownerDocument.defaultView.getComputedStyle(e);
    return cs.display!=='none' && cs.visibility!=='hidden' && cs.opacity!=='0';
  };
  const selector='.weui-desktop-dialog,[role=dialog],[role=alertdialog],.ant-modal';
  const dialogs=[...root.querySelectorAll(selector)].filter(visible);
  const labels=dialogs.map(d=>(d.innerText||'').replace(/\s/g,''));
  if(labels.some(t=>/原创权益|原创声明须知|我已阅读并同意|使用条款/.test(t)))
    return {checked:false,kind:'original_terms',dialog:true};
  if(labels.some(t=>/声明原创|原创声明/.test(t)))return {checked:false,kind:'original_choice',dialog:true};
  if(dialogs.length)return {checked:false,kind:'other_confirmation',dialog:true};
  const hits=new Set();
  const declared=/^(?:声明原创|原创声明|已声明原创)$/;
  const items=root.querySelectorAll('input[type=checkbox],[role=checkbox]');
  for(const cb of items){
    if(cb.closest(selector+',.input-editor,[contenteditable=true]'))continue;
    const named=cb.getAttribute('aria-label')?.trim();
    const label=cb.closest('label') || cb.labels?.[0] || cb;
    const text=(named||label.innerText||label.textContent||'').replace(/\s/g,'');
    const row=cb.closest('.declare-original-checkbox')?.closest('.form-item');
    const main=!!row && /^(?:声明原创|已声明原创)/.test((row.innerText||'').replace(/\s/g,''));
    if((!main&&!declared.test(text))||!visible(label))continue;
    if(cb.matches('[role=checkbox]') && cb.querySelector('input[type=checkbox]'))continue;
    hits.add(cb);
  }
  const [item]=hits;
  const checked=hits.size===1 && !item.indeterminate && !item.disabled &&
    item.getAttribute('aria-disabled')!=='true' &&
    (item.matches('input')?item.checked===true:item.getAttribute('aria-checked')==='true');
  return {checked,kind:checked?'checked':'original_choice'};
}

export function declarationIssue(status,fields){
  return {ok:false,stage:'original',submitted:false,err:'original_unconfirmed',
    confirmation_required:true,confirmation_kind:status.kind,
    fields:{...fields,original_required:true,original_checked:false,
      ...(status.missing?{original_entry:'absent'}:{})},
    detail:status.reason ? status.reason+'，未发表。' : status.kind==='original_terms'?'原创协议需要确认，未提交。':
      '未能确认原创声明已选中，未提交，未改为普通发表。'};
}
