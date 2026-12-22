import {transferKuaishou} from './kuaishou_input.mjs';
import {applyDouyinCovers} from './douyin_covers.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const sleep = ms => new Promise(r => setTimeout(r, ms));
export async function until(fn, label, seconds=45) {
  let value;
  for(let n=0;n<seconds*2;n++){ value=await fn(); if(value) return value; await sleep(500); }
  throw new Error('未验证通过: '+label);
}
export async function clickText(page, labels, {scope='body', optional=false}={}) {
  const found=await page.evaluate(({labels,scope})=>{
    const root=document.querySelector(scope); if(!root)return null;
    const visible=e=>{const r=e.getBoundingClientRect(); const s=getComputedStyle(e);return r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden'};
    const candidates=[...root.querySelectorAll('button,a,span,div,label')].filter(e=>visible(e)&&!e.closest('button:disabled,[aria-disabled=true]'));
    for(const label of labels){const e=candidates.find(e=>e.textContent.trim()===label&&![...e.children].some(c=>c.textContent.trim()===label));if(e){e.scrollIntoView({block:'center'});document.querySelectorAll('[data-sau-action]').forEach(n=>n.removeAttribute('data-sau-action'));e.setAttribute('data-sau-action','true');return label;}}
    return null;
  },{labels,scope});
  if(!found&&!optional)throw new Error('未找到按钮: '+labels.join('/'));
  if(found)await page.click('[data-sau-action]');
  return found;
}
// Small chunks avoid BrowserBridge's message-size limit. Never send a multi-MB image in one evaluate.
export async function uploadToInput(page, selector, filename) {
  const buf=fs.readFileSync(filename), name=path.basename(filename);
  const mime=/\.png$/i.test(name)?'image/png':/\.jpe?g$/i.test(name)?'image/jpeg':'video/mp4';
  await page.evaluate(()=>{window.__sauUpload=[];return true;});
  try {
    for(let i=0;i<buf.length;i+=65536)await page.evaluate(b=>{const s=atob(b),u=Uint8Array.from(s,c=>c.charCodeAt(0));window.__sauUpload.push(u);return u.length;},buf.subarray(i,i+65536).toString('base64'));
    const result=await page.evaluate(async({selector,name,mime})=>{
      const all=[...document.querySelectorAll(selector)]; if(all.length!==1)throw new Error('文件控件必须唯一 '+selector+' 实际 '+all.length);
      const e=all[0],file=new File(window.__sauUpload,name,{type:mime}),dt=new DataTransfer();dt.items.add(file);e.files=dt.files;
      const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await file.arrayBuffer())),b=>b.toString(16).padStart(2,'0')).join('');
      e.dispatchEvent(new Event('change',{bubbles:true}));
      return {filename:file.name,bytes:file.size,sha256:hash};
    },{selector,name,mime});
    if(result.sha256!==crypto.createHash('sha256').update(buf).digest('hex'))throw new Error('文件传输校验失败');
    return result;
  } finally {await page.evaluate(()=>{delete window.__sauUpload;return true;});}
}
export async function typeEditor(page, selector, text, clear=false){
  if(clear){
    await page.click(selector);
    await page.pressKey(process.platform==='darwin'?'Meta+a':'Control+a');
    await page.pressKey('Backspace');
    await sleep(250);
    await until(()=>page.evaluate(selector=>{const e=document.querySelector(selector);return e&&!e.innerText.replace(/[\s\u200b]/g,'')&&!e.querySelector('[data-mention]');},selector),'清空编辑器');
  } else {
    await page.evaluate(selector=>{const e=document.querySelector(selector);e.focus();const r=document.createRange();r.selectNodeContents(e);r.collapse(false);const s=getSelection();s.removeAllRanges();s.addRange(r);document.dispatchEvent(new Event('selectionchange'));},selector);
    await sleep(180);
  }
  // Slate can silently drop a paragraph when a single insert contains newlines.
  if (clear && selector.includes('[data-slate-editor=true]') && /[\r\n]/.test(text)) {
    const lines=text.split(/\r\n?|\n/);
    for (let i=0;i<lines.length;i++) {
      if (i) { await page.pressKey('Enter'); await sleep(120); }
      if (lines[i]) { await page.insertText(lines[i]); await sleep(160); }
    }
  } else await page.insertText(text);
  await sleep(350);
  return await page.evaluate(selector=>document.querySelector(selector).innerText,selector);
}

export async function setTitle(page, selector, title){
  const actual=await page.evaluate(({selector,title})=>{const e=document.querySelector(selector);if(!e)throw new Error('标题框不存在');const W=e.ownerDocument.defaultView;Object.getOwnPropertyDescriptor(W.HTMLInputElement.prototype,'value').set.call(e,title);e.dispatchEvent(new W.Event('input',{bubbles:true}));e.dispatchEvent(new W.Event('change',{bubbles:true}));return e.value;},{selector,title});
  if(actual!==title)throw new Error('标题回读不一致');return actual;
}
function validateBiliTitle(title){
  if(typeof title!=='string'||[...title].length>80||!/[^\p{White_Space}\p{Cf}]/u.test(title)
    ||/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(title))
    throw Error('B站标题需 1 至 80 字，不能全为空白或包含换行、控制符、双向控制符');
}
export function validateFields(args,uploadPlatform){
  if(uploadPlatform==='bilibili'){validateBiliTitle(args.title);if([...args.title].length>15)throw Error('B站标题上限15字');}
  else {
    const titleMax=15;
    if(!args.title||[...args.title].length>titleMax||/[^\p{L}\p{N}\p{Zs}]/u.test(args.title))throw new Error('标题需1至'+titleMax+'字且不含标点符号');
  }
  const maxTags=5;
  if((args.desc?.match(/#[^\s#]+/gu)||[]).length+(args.tags?.length||0)>maxTags)throw new Error('正文和tags话题合计不能超过'+maxTags+'个');
  if(!Array.isArray(args.tags)||args.tags.length>maxTags||new Set(args.tags).size!==args.tags.length)throw new Error('话题最多'+maxTags+'个且不能重复');
  if(args.tags.some(t=>!t||/[^\p{L}\p{N}]/u.test(t)))throw new Error('话题只允许文字和数字');
}

// This entire function is serialized into the editor for both preparation and
// the final check. Keep it independent of Node, and never shorten the title.
export function biliTitleInPage({title,write=false}){
  const fail=reason=>({titleError:reason});
  const inputs=[...document.querySelectorAll('input[placeholder*="请输入稿件标题"]')].filter(el=>{
    const rect=el.getBoundingClientRect();
    return rect.width>0&&rect.height>0&&getComputedStyle(el).visibility==='visible'&&
      el.checkVisibility?.({checkOpacity:true})!==false&&!el.closest('[hidden],[aria-hidden=true]');
  });
  if(inputs.length!==1)return fail('未找到唯一可见的 B站稿件标题框');
  const el=inputs[0];
  if(el.disabled||el.readOnly||el.closest('[inert],[aria-disabled=true]'))return fail('B站标题框不可编辑');
  // HTML maxlength counts UTF-16 units. A page counter may instead count
  // Unicode code points or use a custom rule. Respect both if present.
  if(el.maxLength>=0&&title.length>el.maxLength)return fail('B站标题框限制为 '+el.maxLength+' 个 UTF-16 单位，原题超限');
  const row=el.closest('.video-title,.title-container,.title-wrap,.title-content,.form-item')||el.parentElement;
  const nearby=row&&!row.matches('html,body,main,form')&&row.querySelectorAll('input,textarea,[contenteditable=true]').length===1;
  const adjacent=el.nextElementSibling?.innerText?.trim()||'';
  const hints=[el.placeholder,el.getAttribute('aria-label'),el.getAttribute('aria-description'),nearby&&row.innerText,
    /^\d+\s*[\/／]\s*\d+$/.test(adjacent)&&adjacent,
    ...(el.getAttribute('aria-describedby')||'').split(/\s+/).filter(Boolean).map(id=>document.getElementById(id)?.innerText)];
  for(const hint of hints.filter(Boolean)){
    const count=hint.match(/(?:^|\s|标题)\s*(\d{1,4})\s*[\/／]\s*(\d{1,4})(?:\s*个?字(?:符)?)?(?=\s|$)/u);
    const limit=hint.match(/(?:最多(?:输入|填写)?|不(?:能)?超过|上限(?:为)?|限)\s*(\d{1,4})\s*个?字/u);
    const max=Math.min(Number(limit?.[1]??Infinity),Number(count?.[2]??Infinity));
    if([...title].length>max||(!write&&count&&Number(count[1])>Number(count[2])))
      return fail('B站页面提示标题超过 '+max+' 字限制');
  }
  if(write){
    const W=el.ownerDocument.defaultView;
    Object.getOwnPropertyDescriptor(W.HTMLInputElement.prototype,'value').set.call(el,title);
    el.dispatchEvent(new W.Event('input',{bubbles:true}));
    el.dispatchEvent(new W.Event('change',{bubbles:true}));
  }
  if(el.value!==title)return fail('B站标题回读与原题不一致');
  if(!write&&(el.getAttribute('aria-invalid')==='true'||!el.validity.valid))return fail('B站标题未通过页面校验');
  return true;
}

export async function verifyBilibiliTitle(page,title,write=false){
  validateBiliTitle(title);
  const result=await page.evaluate(biliTitleInPage,{title,write});
  if(result!==true)throw Object.assign(Error(result?.titleError||'无法回读 B站标题'),{code:'title_unverified'});
  return title;
}

export async function fillBilibili(page,args){
  await verifyBilibiliTitle(page,args.title,true);
  if(args.desc){const actual=await page.evaluate(text=>{const e=[...document.querySelectorAll('.ql-editor:not(.ql-clipboard)')].find(e=>e.getBoundingClientRect().height>0);const q=e?.parentElement.__quill;if(!q)throw new Error('B站Quill编辑器尚未就绪');q.setText(text,'user');return q.getText().trim();},args.desc);if(actual!==args.desc.trim())throw new Error('B站简介回读不一致');}

  // Remove defaults one at a time: Vue changes indices after every deletion.
  for(let n=0;n<15;n++){
    const removed=await page.evaluate(tags=>{const items=[...document.querySelectorAll('#tag-container .label-item-v2-container')];const e=items.find(e=>!tags.includes(e.querySelector('p')?.textContent.trim()));if(!e)return false;e.querySelector('.close').dispatchEvent(new MouseEvent('click',{bubbles:true}));return true;},args.tags);
    if(!removed)break;await sleep(300);
  }
  const tagSelector = '#tag-container input[placeholder*="Enter"]';
  const readTags = () => page.evaluate(() => [...document.querySelectorAll('#tag-container .label-item-v2-content')].map(el => el.textContent.trim()));
  for (const tag of args.tags) {
    for (let attempt = 0; attempt < 3 && !(await readTags()).includes(tag); attempt++) {
      await page.click(tagSelector);
      await setTitle(page, tagSelector, tag);
      await sleep(450);
      // Vue can replace the input while suggestions refresh. Focus the current
      // input before confirming and wait for the actual tag chip.
      await page.evaluate(selector => document.querySelector(selector)?.focus(), tagSelector);
      await page.pressKey('Enter');
      for (let ticks = 0; ticks < 8 && !(await readTags()).includes(tag); ticks++) await sleep(250);
    }
    if (!(await readTags()).includes(tag)) throw new Error('B站标签未写入 ' + tag);
  }
  const actual=await page.evaluate(()=>[...document.querySelectorAll('#tag-container .label-item-v2-content')].map(e=>e.textContent.trim()));
  if(actual.length!==args.tags.length||args.tags.some(t=>!actual.includes(t)))throw new Error('B站标签回读不一致 '+JSON.stringify(actual));
  return {title:await verifyBilibiliTitle(page,args.title),tags:actual};
}
export async function setBilibiliCover(page, filename) {
  if (!filename) return null;
  // The editor exposes separate aspect-specific inputs and one shared upload.
  const shared = '.cover-editor-panel-select .cover-upload input[type=file][accept="image/png, image/jpeg"]';
  const legacy = 'input[type=file][accept="image/png, image/jpeg"]';
  const findInput = () => page.evaluate(({shared, legacy}) => {
    if (document.querySelectorAll(shared).length === 1) return shared;
    return document.querySelectorAll(legacy).length === 1 ? legacy : null;
  }, {shared, legacy});
  if (!await findInput()) {
    const opened = await page.evaluate(() => {
      const cover = document.querySelector('.cover .cover-img,.cover .cover-slot');
      if (!cover) return false;
      cover.setAttribute('data-sau-cover-entry', 'true');
      return true;
    });
    if (opened) await page.click('[data-sau-cover-entry]');
    else await clickText(page, ['添加封面', '上传封面']);
  }
  const selector = await until(findInput, 'B站封面上传控件');
  const upload = await uploadToInput(page, selector, filename);
  await until(() => page.evaluate(() => [...document.querySelectorAll('canvas')].some(e => e.width > 500 && e.height > 300)), 'B站封面画布');
  await sleep(800);
  await clickText(page, ['完成']);
  const preview = await until(() => page.evaluate(() => {
    if ([...document.querySelectorAll('.cover-editor-panel')].some(panel => panel.getBoundingClientRect().height > 0)) return null;
    const image = document.querySelector('.cover .cover-img');
    return image?.style.backgroundImage && image.style.backgroundImage !== 'none' ? image.style.backgroundImage : null;
  }), 'B站封面预览');
  return {...upload, preview, verified: true};
}

export async function selectBilibiliDeclaration(page, label) {
  if (!label) return false;
  const inspect = action=>page.evaluate(({label,action})=>{
    const norm=s=>String(s||'').replace(/\s/g,'');
    const menus=[...document.querySelectorAll('.statement-content .bcc-select')].filter(e=>e.offsetWidth);
    if(menus.length!==1)return false;
    const menu=menus[0],field=menu.querySelector('.bcc-select-input-wrap');
    if(!field)return false;
    if(norm(field.querySelector('input')?.value||field.innerText)===norm(label))return true;
    const choices=[...menu.querySelectorAll('.bcc-option')].filter(e=>norm(e.querySelector('span')?.textContent)===norm(label));
    if(choices.length!==1)return false;
    if(action==='open' && !choices[0].offsetWidth){field.scrollIntoView({block:'center'});field.click();}
    if(action==='choose' && choices[0].offsetWidth)choices[0].click();
    return false;
  },{label,action});
  if(await inspect('open'))return true;
  await sleep(400);
  if(await inspect('choose'))return true;
  await sleep(350);
  return inspect('verify');
}
export async function verifyDouyinText(page,args){
  const data=await page.evaluate(()=>{
    const editor=document.querySelector('[contenteditable=true][data-slate-editor=true]');
    if(!editor)return null;
    return {title:document.querySelector('input[placeholder*="作品标题"]')?.value,
      text:editor.innerText,
      tags:[...editor.querySelectorAll('[data-mention="#"]')].map(e=>e.textContent.replace(/[\s#\u200b]/g,''))};
  });
  const clean=s=>s.replace(/[\s\u200b\ufeff]/gu,'');
  const want=(args.desc||args.title)+args.tags.map(t=>'#'+t).join('');
  if(!data||data.title!==args.title||clean(data.text)!==clean(want)||
    JSON.stringify(data.tags)!==JSON.stringify(args.tags))throw new Error('抖音标题、正文或话题实体与原稿不一致，未提交');
  return {title:data.title,tags:data.tags,body_verified:true};
}
export async function fillDouyin(page,args){
  const titleSelector='input[placeholder*="作品标题"]';
  await setTitle(page,titleSelector,args.title);
  const sel='[contenteditable=true][data-slate-editor=true]';
  await typeEditor(page,sel,args.desc||args.title,true);await sleep(300);
  for(const tag of args.tags){
    await typeEditor(page,sel,' #'+tag);
    await until(()=>page.evaluate(t=>[...document.querySelectorAll('.mention-suggest-mount-dom [class*="tag-hash-view-name"]')].find(e=>e.textContent.trim().replace(/^[#＃]/,'').trim()===t)?true:false,tag),'抖音话题 '+tag,20);
    await page.evaluate(t=>{[...document.querySelectorAll('.mention-suggest-mount-dom [class*="tag-hash-view-name"]')].find(e=>e.textContent.trim().replace(/^[#＃]/,'').trim()===t).click();},tag);
    await sleep(300);
  }
  return verifyDouyinText(page,args);
}
export async function setDouyinCovers(page,args,wait=sleep){
  return applyDouyinCovers(page,args,uploadToInput,wait);
}
export function checkKuaishouText({title,desc,tags,cover}){
  if(location.origin!=='https://cp.kuaishou.com')return false;
  const editors=[...document.querySelectorAll('#work-description-edit')].filter(e=>e.getBoundingClientRect().height>0);
  if(editors.length!==1)return false;
  const clean=t=>t.normalize('NFC').replace(/[\u200b\ufeff]/gu,'').replace(/\s+/gu,' ').trim();
  const expected=[title,desc||'',...tags.map(t=>'#'+t)].join(' ');
  if(clean(editors[0].innerText)!==clean(expected))return false;
  if(cover){
    const images=[...document.querySelectorAll('[class*="_default-cover_"] img')].filter(el=>el.getBoundingClientRect().height>0);
    if(images.length!==1||!images[0].complete||!images[0].naturalWidth||
        Math.abs(images[0].naturalWidth/images[0].naturalHeight-0.75)>0.03||
        (images[0].currentSrc||images[0].src).split('?')[0]!==cover.preview)return false;
  }
  return true;
}
export async function fillKuaishou(page,args){
  const selector='#work-description-edit';
  const body=[args.title,args.desc].filter(Boolean).join('\n');
  const result=await page.evaluateOnce('('+((body)=>{
    const editors=[...document.querySelectorAll('#work-description-edit')].filter(e=>e.getBoundingClientRect().height>0);
    if(location.origin!=='https://cp.kuaishou.com'||editors.length!==1)return false;
    const e=editors[0];
    if(e.textContent.replace(/[\s\u200b\ufeff]/g,''))return false;
    e.focus();
    e.textContent=body;
    const r=document.createRange();r.selectNodeContents(e);r.collapse(false);
    const s=getSelection();s.removeAllRanges();s.addRange(r);
    e.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:body}));
    return true;
  }).toString()+')('+JSON.stringify(body)+')');
  if(result!==true)throw Error('快手编辑器已有内容或不唯一，未覆盖原稿');
  await sleep(250);
  for(const tag of args.tags){await typeEditor(page,selector,' #'+tag+' ');await sleep(250);}
  if(!await page.evaluate(checkKuaishouText,{title:args.title,desc:args.desc,tags:args.tags}))
    throw Error('快手标题、正文或话题回读不一致');
  return {title:args.title,tags:args.tags,caption:body};
}
export async function setKuaishouCover(page, filename) {
  if (!filename) return null;
  const currentCover = () => page.evaluate(() => {
    const imgs = [...document.querySelectorAll('[class*="_default-cover_"] img')].filter(el=>el.getBoundingClientRect().height>0);
    const img=imgs.length===1?imgs[0]:null;
    if(img?.complete&&img.naturalWidth>0)return {src:img.currentSrc||img.src,ratio:img.naturalWidth/img.naturalHeight};
    return null;
  });
  const previous = await currentCover();
  await page.evaluate(() => {
    const entries=[...document.querySelectorAll('[class*=cover-full-editor]')].filter(el=>el.getBoundingClientRect().height>0);
    const entry=entries.length===1?entries[0]:null;
    if (!entry) throw new Error('快手封面设置入口不存在');
    entry.setAttribute('data-sau-ks-entry', 'true');
  });
  await page.click('[data-sau-ks-entry]');
  const modal = '.ant-modal[role="document"]';
  // The form has a hidden image input for other controls; use the crop editor's
  // upload tab so that the selected file is handled by the cropper.
  const uploadTab = await until(() => page.evaluate(modal => {
    const editor = [...document.querySelectorAll(modal)].find(el => el.getBoundingClientRect().height > 0 && el.innerText.includes('封面截取'));
    if (!editor) return false;
    const target = [...editor.querySelectorAll('button, [role=tab], label, span, div')].find(el =>
      el.innerText?.trim() === '上传封面' && el.getBoundingClientRect().height > 0
      && ![...el.children].some(child => child.innerText?.trim() === '上传封面')
    );
    if (!target) return false;
    target.click();
    return true;
  }, modal), '快手上传封面选项');
  if (!uploadTab) throw new Error('快手上传封面选项未生效');
  const upload = await transferKuaishou(page,filename,{cover:true});

  const crop = await until(() => page.evaluate(() => {
    const modal = [...document.querySelectorAll('.ant-modal')].find(el => el.getBoundingClientRect().height > 0 && el.innerText.includes('封面截取'));
    if (!modal) return null;
    const visible = el => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
    };
    const targets = [...modal.querySelectorAll('button, [role=button], label, span, div')];
    const ratio = targets.find(el => visible(el) && el.innerText?.trim() === '3:4' && ![...el.children].some(child => child.innerText?.trim() === '3:4'));
    if (!ratio) return null;
    const loaded = [...modal.querySelectorAll('img')].some(img => visible(img) && img.complete && img.naturalWidth >= 400)
      || [...modal.querySelectorAll('canvas')].some(canvas => visible(canvas) && canvas.width >= 250 && canvas.height >= 250);
    const busy = [...modal.querySelectorAll('span, div')].some(el => !el.children.length && visible(el) && el.innerText?.trim() === '加载中');
    if (!loaded || busy) return null;
    ratio.click();
    return '3:4';
  }), '快手已加载的3比4裁剪画布', 45);

  await until(() => page.evaluate(() => {
    const modal = [...document.querySelectorAll('.ant-modal')].find(el => el.getBoundingClientRect().height > 0 && el.innerText.includes('封面截取'));
    if (!modal) return false;
    const control = [...modal.querySelectorAll('button, [role=button], span, div')].find(el =>
      el.innerText?.trim() === '确认' && el.getBoundingClientRect().height > 0
      && ![...el.children].some(child => child.innerText?.trim() === '确认')
      && !el.closest('button:disabled, [aria-disabled=true]')
    );
    if (!control) return false;
    control.click();
    return true;
  }), '快手封面确认按钮', 20);
  const preview = await until(async () => {
    const cropClosed = await page.evaluate(() => ![...document.querySelectorAll('.ant-modal')].some(el => el.getBoundingClientRect().height > 0 && el.innerText.includes('封面截取')));
    if (!cropClosed) return null;
    const image = await currentCover();
    if(!image||image.src.split('?')[0]===previous?.src.split('?')[0])return null;
    if(Math.abs(image.ratio-0.75)>0.03)throw Error('快手封面预览比例不是 3:4，未提交');
    return image.src;
  }, '快手更新后的封面预览', 60);
  return {...upload, crop, preview: preview.split('?')[0], verified: true};
}
// WeChat Channels. A visible #word in plain text alone is not a recognized topic.
export async function guardTencentFields(page,args) {
  const record = await page.evaluate(()=>{
    const root=document.querySelector('wujie-app')?.shadowRoot || document.querySelector('iframe')?.contentDocument || document;
    const single = selector => {
      const items=[...root.querySelectorAll(selector)].filter(e=>e.getBoundingClientRect().height>0);
      if (items.length!==1) throw new Error('视频号编辑字段缺失或不唯一');
      return items[0];
    };
    const title=single('input[placeholder*="短标题"]').value.trim();
    const ed=single('.input-editor');
    const topicNodes=[...ed.querySelectorAll('[data-topic],[data-hashtag],[class*="topic"],[class*="hashtag"],[contenteditable="false"],a')];
    const chips=topicNodes.filter(e=>e.getBoundingClientRect().height>0 &&
      !topicNodes.some(child=>child!==e && e.contains(child)))
      .map(e=>(e.innerText||e.textContent||'').replace(/[\s\u200b\ufeff]/gu,'').replace(/^#/,'')).filter(Boolean);
    return {title,caption:ed.innerText||'',chips};
  });
  const clean=s=>String(s||'').replace(/[\s\u200b\ufeff]/gu,'');
  const words=s=>[...String(s||'').replace(/[\u200b\ufeff]/gu,'').matchAll(/#([\p{L}\p{N}]+)/gu)].map(m=>m[1]);
  const expected=[...words(args.desc),...args.tags];
  const exact=tags=>tags.length===expected.length && new Set(tags).size===expected.length && expected.every(t=>tags.includes(t));
  if(record.title!==(args.shortTitle||args.title).trim()) throw new Error('视频号短标题回读不一致');
  if (!exact(words(record.caption)) || !exact(record.chips)) throw new Error('视频号话题标签未全部生效');
  if (clean(record.caption)!==clean([args.desc||'',...args.tags.map(t=>'#'+t)].join(' '))) throw new Error('视频号正文回读不一致');
  return {title:record.title,topics:record.chips,caption:record.caption,fields_verified:true};
}

// Observe the one real UI submission. No direct replay, signing, or extra write request.
// Observe this click's single same-site submission only. Never reuse an old
// observer, retain URL parameters or save unrelated response bodies.
export async function installSubmissionWitness(page){
  const key=crypto.randomUUID();
  const install=key=>{
    if(window.__sauWitness||location.origin!=='https://cp.kuaishou.com')return false;
    const state={key,armed:false,started:0,responses:[]};
    const match=(url,method)=>{
      if(!state.armed||String(method).toUpperCase()!=='POST')return '';
      try{
        const u=new URL(url,location.href);
        return u.origin===location.origin&&/\/video\/pc\/(?:isolation\/)?submit$/.test(u.pathname)?u.pathname:'';
      }catch{return '';}
    };
    const save=(path,status,body)=>{
      const item={method:'POST',path,status};
      try{
        const j=typeof body==='string'?JSON.parse(body):body;
        item.result=j.result;
        const id=j.data?.photoId||j.data?.workId;
        if((typeof id==='string'||Number.isSafeInteger(id))&&/^[\w-]+$/.test(String(id)))item.workId=String(id);
      }catch{item.unparsed=true;}
      state.responses.push(item);
    };
    const proto=XMLHttpRequest.prototype,open=proto.open,send=proto.send,originalFetch=window.fetch;
    const requests=new WeakMap();
    function trackedOpen(method,url,...rest){requests.set(this,{method,url});return open.call(this,method,url,...rest);}
    function trackedSend(...args){
      const req=requests.get(this),path=match(req?.url,req?.method);
      if(path){
        state.started++;
        this.addEventListener('load',()=>{
          if(this.responseURL&&!match(this.responseURL,'POST'))return;
          save(path,this.status,this.responseType==='json'?this.response:this.responseText);
        },{once:true});
      }
      return send.apply(this,args);
    }
    async function trackedFetch(...args){
      const path=match(args[0]?.url||args[0],args[1]?.method||args[0]?.method);
      if(path)state.started++;
      const response=await originalFetch.apply(this,args);
      if(path&&(!response.url||match(response.url,'POST'))){
        try{response.clone().text().then(text=>save(path,response.status,text)).catch(()=>{});}catch{}
      }
      return response;
    }
    state.restore=()=>{
      if(proto.open===trackedOpen)proto.open=open;
      if(proto.send===trackedSend)proto.send=send;
      if(window.fetch===trackedFetch)window.fetch=originalFetch;
      delete window.__sauWitness;
    };
    window.__sauWitness=state;
    proto.open=trackedOpen;proto.send=trackedSend;window.fetch=trackedFetch;
    return true;
  };
  if(await page.evaluateOnce('('+install.toString()+')('+JSON.stringify(key)+')')!==true)
    throw Error('无法建立本次独立提交回执，请检查原页面');
  return key;
}
export function readSubmissionWitness(page,key){
  return page.evaluate(key=>{
    const s=window.__sauWitness;
    return s?.key===key&&s.armed?{started:s.started,responses:s.responses}:null;
  },key);
}
export function removeSubmissionWitness(page,key){
  return page.evaluate(key=>{if(window.__sauWitness?.key===key)window.__sauWitness.restore();return true;},key);
}
