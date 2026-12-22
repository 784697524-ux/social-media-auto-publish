// OpenCLI serializes these functions into the editor. Keep the DOM checks and
// the optional button action together so a re-render cannot redirect a click.
function editorState({label, markInput=false, allowSwitch=false, confirmFrame=null, expectedAction=null}) {
  const visible = e => {
    const r=e.getBoundingClientRect(), s=getComputedStyle(e);
    return r.width>0 && r.height>0 && s.visibility!=='hidden' && s.display!=='none' && s.opacity!=='0';
  };
  const compact=e=>(e.innerText||e.textContent||'').replace(/\s/g,'');
  const dialogs=[...document.querySelectorAll('[role=dialog]')].filter(visible);
  const other=label==='横封面'?'竖封面':'横封面';
  // The title can contain spaces. Some versions show both tab names, but
  // only the active aspect has a preview caption.
  const matches=dialogs.filter(d=>{
    const text=compact(d);
    return !text.includes(other+'预览') &&
      (text.includes(label+'预览') || (text.includes('设置'+label) && !text.includes('设置'+other)));
  });
  if (!matches.length) return {state:dialogs.length?'other':'closed'};
  if (matches.length!==1) return {state:'ambiguous'};
  const root=matches[0];
  if (dialogs.some(e=>e!==root && !e.contains(root))) return {state:'blocked'};

  // AI recommendations render independently. Ignore only their sidebar,
  // not errors or spinners in the actual upload and crop controls.
  const aiSlot=root.querySelector('.semi-upload-drag-area-custom') ||
    [...root.querySelectorAll('button')].find(b=>compact(b)==='AI生成封面');
  let sidebar=aiSlot;
  while (sidebar && sidebar.parentElement!==root && sidebar.parentElement &&
         !sidebar.parentElement.querySelector('canvas,.semi-upload-drag-area-main-text,footer'))
    sidebar=sidebar.parentElement;
  const main=e=>visible(e) && !sidebar?.contains(e);
  const statuses=[...root.querySelectorAll('div,span,p,[role=alert]')]
    .filter(e=>e.childElementCount===0 && main(e)).map(compact);
  if (statuses.some(t=>/(?:上传|保存|加载|处理)失败|图片格式不支持/.test(t)))
    return {state:'error'};

  if (markInput) {
    // The AI reference-image slot uses a different drag area. Never select
    // the first file input, or a slot from the previous hidden editor.
    const inputs=[...root.querySelectorAll('input.semi-upload-hidden-input[type=file]')];
    const primary=inputs.filter(i=>i.closest('.semi-upload')?.querySelector('.semi-upload-drag-area-main-text'));
    const upload=primary.length?primary:inputs.filter(i=>i.closest('[class*="upload-"]') &&
      !i.closest('.semi-upload')?.querySelector('.semi-upload-drag-area-custom'));
    if (upload.length!==1 || upload[0].disabled) return {state:'input'};
    document.querySelectorAll('[data-sau-dy-cover-file]').forEach(e=>e.removeAttribute('data-sau-dy-cover-file'));
    upload[0].setAttribute('data-sau-dy-cover-file',label);
  }

  // The old frame may already be drawn before input.change. Compare a tiny
  // local sample, never return the image itself or retain the canvas.
  const canvas=[...root.querySelectorAll('canvas')].filter(c=>c.width>500 && main(c) && !c.classList.contains('upper-canvas'))
    .sort((a,b)=>b.clientWidth*b.clientHeight-a.clientWidth*a.clientHeight)[0];
  let frame=null,opaque=false;
  if (canvas) {
    let signature=0;
    try {
      const sample=document.createElement('canvas');
      sample.width=sample.height=12;
      const ctx=sample.getContext('2d');
      ctx.drawImage(canvas,0,0,12,12);
      for (const byte of ctx.getImageData(0,0,12,12).data)
        signature=Math.imul(signature,31)+byte|0;
    } catch { opaque=true; } // Cross-origin canvas. Require another render signal.
    frame=canvas.width+'x'+canvas.height+':'+(opaque?'opaque':signature);
    if (markInput) canvas.setAttribute('data-sau-dy-initial',label);
  }
  const replaced=!!canvas && canvas.getAttribute('data-sau-dy-initial')!==label;
  const buttons=[...root.querySelectorAll('button')].filter(main);
  const joint=allowSwitch && label==='竖封面' && buttons.some(b=>compact(b)==='设置横封面');
  const action=joint?'设置横封面':'完成';
  const candidates=buttons.filter(b=>compact(b)===action);
  const button=candidates.length===1?candidates[0]:null;
  const busy=root.matches('[aria-busy=true]') ||
    [...root.querySelectorAll('[aria-busy=true],.semi-spin-spinning,.semi-upload-file-status-uploading')].some(main) ||
    statuses.some(t=>/(?:上传|处理|加载|保存|提交|裁剪)中/.test(t));
  const disabled=button && (button.disabled || button.closest('[inert],[aria-disabled=true],.semi-button-disabled,.semi-button-loading') ||
    /(?:disabled|loading)/i.test(button.className) || getComputedStyle(button).pointerEvents==='none');
  const state={frame,opaque,replaced,action,busy:!!(busy||disabled)};
  if (markInput) return {...state,state:'input-ready'};
  if (!canvas || !button || busy || disabled) return {...state,state:'waiting'};
  const r=button.getBoundingClientRect(), hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
  if (!hit && !confirmFrame) button.scrollIntoView({block:'nearest'});
  if (!hit || !button.contains(hit)) return {...state,state:'blocked'};
  if (confirmFrame!==null && frame===confirmFrame && expectedAction===action) {
    // Only this button, never "发布", another dialog, or a page coordinate.
    button.click();
    return {...state,state:'clicked'};
  }
  return {...state,state:'ready'};
}

// A saved portrait is sometimes mirrored into the unfilled landscape slot.
// A changed URL alone must never mark both of those covers as complete.
function coverPreview(label) {
  const control=[...document.querySelectorAll('[class*=coverControl]')].find(e=>e.textContent.includes(label));
  if (!control) return null;
  const clean=url=>url?.split('?')[0]||'';
  const images=[...control.querySelectorAll('img')].filter(i=>i.getBoundingClientRect().height>0);
  const expected=label==='横封面'?4/3:3/4;
  for (const img of images) {
    if (!img.complete || !img.naturalHeight || Math.abs(img.naturalWidth/img.naturalHeight-expected)>0.03) continue;
    const url=clean(img.currentSrc||img.src);
    if (url.startsWith('https://')) return url;
  }
  if (images.length) return null;
  for (const el of [control,...control.querySelectorAll('[style*=background-image]')]) {
    const bg=getComputedStyle(el).backgroundImage;
    const url=clean(bg?.match(/url\(["']?(https:\/\/[^"')]+)/)?.[1]);
    if (el.getBoundingClientRect().height>0 && url) return url;
  }
  return null;
}

async function saveEditor(page,label,before,wait,allowSwitch) {
  let last=null,stable=0,attempts=0,processing=false,blocked=0,clicked=null;
  let reason='等待新画布';
  for (let tick=0;tick<180;tick++) {
    await wait(500);
    const s=await page.evaluate(editorState,{label,allowSwitch});
    if (s.state==='error') throw Error('抖音提示图片处理失败');
    if (s.state==='closed' && clicked) return {attempts,joint:false};
    if (s.state==='other'||s.state==='ambiguous') throw Error('出现其他弹窗，未操作');
    if (s.state==='closed') throw Error('封面弹窗提前关闭');
    if (!attempts && s.busy) processing=true;
    const changed=s.frame && (s.frame!==before.frame || s.replaced || (s.opaque && processing));
    blocked=s.state==='blocked'?blocked+1:0;
    if (blocked>=20) throw Error('完成按钮被遮挡或有其他弹窗');
    if (s.state!=='ready' || !changed) {
      stable=0;
      reason=s.state==='blocked'?'按钮被遮挡':!changed?'未确认新画布':'等待图片处理或保存';
      continue;
    }
    const key=s.frame+'/'+s.action;
    stable=key===last?stable+1:1;
    last=key;
    if (attempts) {
      // Saving can disable all buttons for a few seconds. Retry only when
      // the identical crop and action have been idle again for six seconds.
      reason='点击完成后弹窗仍未关闭';
      if (clicked!==key) throw Error('保存过程中封面画面或按钮发生变化');
      if (attempts===2 && stable>=24) break;
      if (attempts>=2 || stable<13) continue;
    } else if (tick<3 || stable<3) continue;
    const action=JSON.stringify({label,allowSwitch,confirmFrame:s.frame,expectedAction:s.action});
    const result=await page.evaluateOnce('('+editorState.toString()+')('+action+')');
    if (result?.state==='clicked') {
      attempts++;
      clicked=key;
      // The transition itself is never repeated. The next step must find
      // 横封面预览 in the same open editor before it can upload anything.
      if (s.action==='设置横封面') return {attempts,joint:true};
    }
    stable=0;
  }
  throw Error(reason+'（已点完成 '+attempts+' 次）');
}

async function openEditor(page,label,wait,afterSwitch) {
  const initial=await page.evaluate(editorState,{label});
  if (!afterSwitch && initial.state==='closed') {
    const entry=await page.evaluate(label=>{
      const control=[...document.querySelectorAll('[class*=coverControl]')].find(e=>e.textContent.includes(label));
      const entry=control?.querySelector('[class*=filter]');
      if (!entry) return false;
      document.querySelectorAll('[data-sau-dy-entry]').forEach(e=>e.removeAttribute('data-sau-dy-entry'));
      entry.setAttribute('data-sau-dy-entry','true');
      return true;
    },label);
    if (!entry) throw Error('找不到封面入口');
    await page.click('[data-sau-dy-entry]');
  }
  for (let poll=0;poll<40;poll++) {
    const before=await page.evaluate(editorState,{label,markInput:true});
    if (before.state==='input-ready') return before;
    if (before.state==='error') throw Error('抖音提示图片处理失败');
    await wait(500);
  }
  throw Error(afterSwitch?'横封面切换未生效，未重开编辑器':'未找到对应弹窗内唯一的上传封面入口');
}

async function readSaved(page,items,wait) {
  let last=[],pending=items[0].label;
  for(let poll=0;poll<90;poll++) {
    const current=[];
    for (const {label} of items) current.push(await page.evaluate(coverPreview,label));
    const failed=items.findIndex(({previous},i)=>!current[i] || current[i]===previous || current[i]!==last[i]);
    if (failed===-1 && new Set(current).size===items.length)
      return items.map(({previous,...record},i)=>({...record,preview:current[i],verified:true}));
    pending=items[Math.max(failed,0)].label;
    last=current;
    await wait(500);
  }
  throw Object.assign(Error('弹窗已关闭，未读到更新后的封面预览'),{label:pending});
}

export async function applyDouyinCovers(page,args,uploadToInput,wait) {
  const files=[['竖封面',args.thumbnailPortrait||args.thumbnail],['横封面',args.thumbnailLandscape]];
  const covers=[],pending=[];
  let horizontalBefore;
  for (const [label,file] of files) {
    if (!file) continue;
    try {
      const canSwitch=label==='竖封面' && !!args.thumbnailLandscape;
      const previous=pending.length?horizontalBefore:await page.evaluate(coverPreview,label);
      if (canSwitch) horizontalBefore=await page.evaluate(coverPreview,'横封面');
      const before=await openEditor(page,label,wait,pending.length>0);
      const upload=await uploadToInput(page,'[data-sau-dy-cover-file="'+label+'"]',file);
      const {attempts,joint}=await saveEditor(page,label,before,wait,canSwitch);
      pending.push({...upload,label,previous,confirm_attempts:attempts});
      if (joint) continue;
      covers.push(...await readSaved(page,pending,wait));
      pending.length=0;
    } catch (error) {
      const which=error.label||label;
      throw Object.assign(new Error(which+'未确认，'+error.message),{label:which,covers});
    }
  }
  return covers;
}
