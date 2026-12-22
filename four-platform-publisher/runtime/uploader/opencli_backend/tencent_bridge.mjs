import {ensureAi, verifyAi, guardedAiSubmit, AI_BLOCKED, aiIssue, reviewTencentAiExpression} from './ai_declaration.mjs';
import {SideBridge} from './adjacent_tab.mjs';
import {displayedAccount} from './check_bridge.mjs';
import {execFileSync} from 'node:child_process';
import { foreground } from './foreground.mjs';
import fs from 'node:fs';
import { createChannelLog } from './tencent_log.mjs';
import { readOriginalState, declarationIssue, isAccessDenied, accessFailure, shortTitleSuggestion } from './tencent_checks.mjs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { validateFields, guardTencentFields, sleep, until } from './media_fields.mjs';
import { coverPlan, selectTencentCovers, setTencentCovers, verifyTencentCovers } from './tencent_covers.mjs';
import { declareOriginal, originalExpression } from './tencent_original.mjs';
import { scanPosts, findConfirmedPost, verifyBaseline } from './tencent_records.mjs';
import { resolveContextId } from './opencli_profile.mjs';
import { loadOpencli } from './opencli_loader.mjs';

const LIST_URL = 'https://channels.weixin.qq.com/platform/post/list';
const CREATE_URL = 'https://channels.weixin.qq.com/platform/post/create';
const out = result => console.log('RESULT:' + JSON.stringify(result));

// Wujie can interrupt a read while the app mounts. Never replay a write on this path.
async function observe(page, fn, ...args) {
  for (let i=0; ; i++) {
    try { return await page.evaluate(fn,...args); }
    catch (e) {
      if (isAccessDenied(e) || i>=5 || !/此报错可以忽略|iframe主动中断主应用代码/.test(String(e?.message))) throw e;
      await sleep(700);
    }
  }
}
const once = (page,fn,value) => page.evaluateOnce('('+fn.toString()+')('+JSON.stringify(value)+')');

// Same read-only listing used by the previous bridge. Never convert failures into [].
export async function readPosts(page,index) {
  return observe(page,async currentPage => {
    if (location.origin!=='https://channels.weixin.qq.com' || !/^\/platform\/post\/(create|list)\/?$/.test(location.pathname))
      throw new Error('当前页面已离开视频号创作页或作品列表');
    const response = await fetch('/cgi-bin/mmfinderassistant-bin/post/post_list?__lang=zh_CN', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({pageSize:10,currentPage,tabType:0})
    });
    if (!response.ok) throw new Error('作品列表读取失败 HTTP ' + response.status);
    const value = await response.json();
    const data = value?.data;
    if (!Array.isArray(data?.list)) throw new Error('无法核实登录状态或作品列表');
    // Keep unrelated/private post metadata out of local receipts.
    return {errCode:value.errCode,errcode:value.errcode,ret:value.ret,baseResp:{ret:value.baseResp?.ret},
      data:{total:data.total,totalCount:data.totalCount,hasMore:data.hasMore,continueFlag:data.continueFlag,
        list:data.list.map(x=>({duration:x.desc?.media?.length===1?x.desc.media[0]?.videoPlayLen:null,objectId:x.objectId,createTime:x.createTime,status:x.status,
          desc:{shortTitle:x.desc?.shortTitle,title:x.desc?.title,description:typeof x.desc==='string'?x.desc:x.desc?.description},
          shortTitle:x.shortTitle,title:x.title,description:x.description}))}};
  },index);
}

// Account pinning is part of the existing list/editor visits. The SAU
// account argument is a local identifier and cannot identify a Chrome login.
export async function accountName(page) {
  const url=await observe(page,()=>location.href);
  return observe(page,displayedAccount,{platform:'tencent',url});
}

async function verifyAccount(page, expected) {
  const name=await accountName(page);
  if (name && name!==expected.trim())
    throw new Error('视频号账号与指定昵称不符或不唯一');
  return !!name;
}

export async function checkEditors(page) {
  const tabs=await (page.editorTabs?.()??page.tabs());
  if(tabs.some(t=>t.url?.split(/[?#]/)[0]?.replace(/\/$/,'')===CREATE_URL))
    throw Error('原编辑页仍在，请先核对该页是否已发表。未发表且已放弃原稿时，关闭原编辑页后再查重。');
}

// Check again in the same browser task as the one file-change event. A draft
// restored by the site while the file is being transferred must win.
function videoInput({name,bytes,assign=false}) {
  if (location.origin+location.pathname!=='https://channels.weixin.qq.com/platform/post/create')
    throw new Error('视频编辑页已变化');
  const root=document.querySelector('wujie-app')?.shadowRoot || document.querySelector('iframe')?.contentDocument || document;
  const visible=e=>e.getBoundingClientRect().height>0 && !e.closest('[hidden],[aria-hidden=true]');
  const inputs=[...root.querySelectorAll('input[type=file]')].filter(e=>!e.disabled &&
    !e.closest('.single-cover-uploader-wrap,.weui-desktop-dialog,[role=dialog]') && (!e.accept || /video|\.mp4/i.test(e.accept)));
  if (inputs.length!==1) throw new Error('未找到唯一的视频上传控件');
  const input=inputs[0], W=input.ownerDocument.defaultView;
  if ([...root.querySelectorAll('.weui-desktop-dialog,[role=dialog],[role=alertdialog],.ant-modal')].some(visible))
    throw new Error('上传前存在其他弹窗，未覆盖原稿');
  if (input.files?.length ||
      [...root.querySelectorAll('input[placeholder*="短标题"],.input-editor')].some(e=>
        visible(e) && (e.value || e.innerText || '').replace(/[\s\u200b\ufeff]/g,'')) ||
      [...root.querySelectorAll('video,.vertical-cover-wrap img,.horizontal-cover-wrap img')].some(e=>
        visible(e) && (e.currentSrc || e.getAttribute('src'))))
    throw new Error('当前页已有视频、封面或文案，未覆盖原稿');
  if(!assign)return true;
  const video=new W.File(window.__sauVideoParts,name,{type:'video/mp4'});
  if(video.size!==bytes) throw new Error('视频文件不完整');
  const dt=new W.DataTransfer();
  dt.items.add(video);
  input.files=dt.files;
  if(input.files?.length!==1 || input.files[0].name!==name || input.files[0].size!==bytes)
    throw new Error('视频文件写入失败');
  input.dispatchEvent(new W.Event('change',{bubbles:true}));
  return true;
}

async function uploadVideo(page, file, attempting) {
  if(await once(page,videoInput,{})!==true) throw new Error('无法核实视频上传入口');
  const data = fs.readFileSync(file);
  if (!data.length) throw new Error('空视频文件');
  await page.evaluate(()=>{
    if(location.origin+location.pathname!=='https://channels.weixin.qq.com/platform/post/create')
      throw Error('视频编辑页已变化');
    window.__sauVideoParts=[];return true;
  });
  try {
    for(let offset=0;offset<data.length;offset+=262144) {
      await page.evaluate(({index,b64})=>{
        if(location.origin+location.pathname!=='https://channels.weixin.qq.com/platform/post/create'||
           !Array.isArray(window.__sauVideoParts))throw Error('视频传输页已变化');
        window.__sauVideoParts[index]=Uint8Array.from(atob(b64),c=>c.charCodeAt(0));
        return true;
      },{index:offset/262144,b64:data.subarray(offset,offset+262144).toString('base64')});
    }
    attempting();
    if(await once(page,videoInput,{assign:true,name:path.basename(file),bytes:data.length})!==true)
      throw new Error('视频上传控件未返回写入结果');
  } finally {
    await page.evaluate(()=>{
      if(location.origin+location.pathname==='https://channels.weixin.qq.com/platform/post/create')
        delete window.__sauVideoParts;
      return true;
    });
  }
}

function formState() {
  if (location.href.includes('login')) throw new Error('视频号登录失效');
  if (location.origin+location.pathname!=='https://channels.weixin.qq.com/platform/post/create')
    throw new Error('视频号创作页面已变化');
  const root=document.querySelector('wujie-app')?.shadowRoot || document.querySelector('iframe')?.contentDocument || document;
  const visible=e=>{const b=e.getBoundingClientRect();return b.height>0 && b.width>0 &&
    !e.closest('[hidden],[inert],[aria-hidden=true]') && e.checkVisibility?.({checkOpacity:true,checkVisibilityCSS:true})!==false;};
  const buttons=[...root.querySelectorAll('button')].filter(b=>visible(b) && /^(立即)?发表$/.test(b.textContent.trim()) && !b.closest('.weui-desktop-dialog,[role=dialog]'));
  const button=buttons[0];
  const status=[...root.querySelectorAll('.media-status-content,.status-msg,[class*="upload-progress"],[role=progressbar],[role=alert],.weui-desktop-form__tips_warn,div,span,p')]
    .filter(el=>!el.closest('.input-editor,[contenteditable=true]') &&
      (!el.children.length || el.matches('.media-status-content,.status-msg,[class*="upload-progress"],[role=progressbar],[role=alert],.weui-desktop-form__tips_warn')) && visible(el))
    .map(el=>(el.innerText||'').replace(/\s/g,'')).filter(t=>t.length<=90);
  // Use field errors, not incidental words in a caption or an instruction.
  const error=status.find(t=>/标题包含特殊字符|短标题.{0,12}(不合规|不符合|不能|至少)|^(?:短标题|标题|视频描述|描述|作品描述|视频封面|封面)(?:为|是)?(?:必填|不能为空)/.test(t));
  if(error)throw new Error('表单校验失败 '+error.slice(0,60));
  if(status.some(t=>/上传失败|转码失败|上传出错|格式不支持|上传中断|上传超时|处理失败|文件已损坏|上传已取消|已取消上传|上传异常|上传错误/.test(t)))
    throw new Error('上传校验失败');
  const progress=[...root.querySelectorAll('[role=progressbar],progress,[class*="upload-progress"],.media-status-content[aria-busy=true]')]
    .filter(el=>visible(el) && !el.closest('.input-editor,[contenteditable=true]'));
  const uploading=status.some(t=>/^(?:文件|视频)?(?:上传中|正在上传|转码中|正在转码|处理中|等待上传|排队中)|^\d{1,2}(?:\.\d+)?%$/.test(t)) ||
    progress.some(el=>{
      if(el.matches('progress'))return el.position<1;
      if(el.getAttribute('aria-busy')==='true')return true;
      const now=el.getAttribute('aria-valuenow');
      return now==null ? !/100%|已完成/.test(el.innerText) :
        !(Number(now)>=Number(el.getAttribute('aria-valuemax')||100));
    });
  const entries=[...root.querySelectorAll('.vertical-cover-wrap,.horizontal-cover-wrap,[class*="cover-wrap"]')].filter(visible);
  const generating=entries.some(el=>/生成中|加载中|处理中/.test(el.innerText||'') || el.getAttribute('aria-busy')==='true');
  const editor=['.input-editor','input[placeholder*="短标题"]'].every(selector=>
    [...root.querySelectorAll(selector)].filter(visible).length===1);
  const settled=editor && !uploading && !generating;
  const preview=entries.some(el=>[...el.querySelectorAll('img,canvas')].some(e=>
    visible(e) && (e.naturalWidth>0 || (e.matches('canvas') && e.width>0)))) ||
    [...root.querySelectorAll('video')].some(e=>visible(e) && e.readyState>=1);
  const complete=status.some(t=>/^(?:文件|视频)?(?:上传成功|上传完成|已上传|转码完成|已完成上传)$/.test(t));
  return {editor,settled,uploading,preview,complete,hasCover:entries.length>0,
    ready:buttons.length===1 && settled && !button.disabled &&
      !/disabled/.test(button.className) && button.getAttribute('aria-disabled')!=='true'};
}

async function fillForm(page,args,delay) {
  const native=await once(page,({title,desc})=>{
    if (location.origin+location.pathname!=='https://channels.weixin.qq.com/platform/post/create')
      throw new Error('视频编辑页已变化');
    const root=document.querySelector('wujie-app')?.shadowRoot || document.querySelector('iframe')?.contentDocument || document;
    const single=selector=>{
      const items=[...root.querySelectorAll(selector)].filter(e=>e.getBoundingClientRect().height>0);
      if(items.length!==1)throw Error('编辑控件不唯一');
      return items[0];
    };
    const field=single('input[placeholder*="短标题"]'), ed=single('.input-editor');
    if(field.disabled || field.readOnly || !ed.isContentEditable)throw Error('视频号文案控件不可编辑');
    const W=field.ownerDocument.defaultView;
    if (field.value.trim() || ed.innerText.replace(/[\s\u200b\ufeff]/g,'')) throw new Error('当前表单已有文案，未覆盖');
    Object.getOwnPropertyDescriptor(W.HTMLInputElement.prototype,'value').set.call(field,title);
    for (const event of ['input','change','blur']) field.dispatchEvent(new W.Event(event,{bubbles:true}));
    ed.focus();
    if ((root.activeElement || ed.ownerDocument.activeElement)!==ed) throw new Error('描述框未取得焦点');
    const range=W.document.createRange(), selection=W.getSelection();
    range.selectNodeContents(ed);range.collapse(false);
    selection.removeAllRanges();selection.addRange(range);
    if (!desc || !W.document.execCommand) return false;
    // Preserve the editor's input handling. Do not append twice on an ambiguous return.
    const inserted=W.document.execCommand('insertText',false,desc);
    return !!inserted || !!ed.innerText.trim();
  }, {title:args.shortTitle||args.title,desc:args.desc||''});
  const focus=async()=>{
    if(!await page.evaluate(title=>{
      if(location.origin+location.pathname!=='https://channels.weixin.qq.com/platform/post/create')return false;
      const root=document.querySelector('wujie-app')?.shadowRoot || document.querySelector('iframe')?.contentDocument || document;
      return root.activeElement?.matches('.input-editor') &&
        root.querySelector('input[placeholder*="短标题"]')?.value===title;
    },args.shortTitle||args.title))throw Error('描述框已失去焦点或标题变化，未继续输入');
  };
  if(args.desc && !native){await focus();await page.insertText(args.desc);}
  if(args.tags.length && args.desc){await focus();await page.insertText(' ');}
  for(const tag of args.tags) {
    await focus();
    await page.insertText('#'+tag);
    await focus();
    await page.pressKey('Space');
    await delay(250);
  }
}

// Serialized alongside both submit actions. The last read and the click
// share one browser task. A late change must never publish another draft.
function sameDraft({title,caption,topics,aiLabel},aiStatus) {
  const root=document.querySelector('wujie-app')?.shadowRoot || document.querySelector('iframe')?.contentDocument || document;
  const visible=e=>e.getBoundingClientRect().height>0 && !e.closest('[hidden],[aria-hidden=true]') &&
    e.checkVisibility?.({checkOpacity:true,checkVisibilityCSS:true})!==false;
  const all=(scope,selector)=>[...scope.querySelectorAll(selector)].filter(visible);
  const clean=s=>String(s||'').replace(/[\s\u200b\ufeff]/gu,'');
  const titles=all(root,'input[placeholder*="短标题"]');
  if(titles.length!==1 || titles[0].value.trim()!==title.trim())return false;
  if(caption!=null){
    const editors=all(root,'.input-editor');
    if(editors.length!==1 || clean(editors[0].innerText)!==clean(caption))return false;
    const chips=all(editors[0],'[data-topic],[data-hashtag],[class*="topic"],[class*="hashtag"],[contenteditable="false"],a');
    const actual=chips.filter(c=>!chips.some(child=>child!==c&&c.contains(child)))
      .map(c=>clean(c.innerText||c.textContent).replace(/^#/,'')).filter(Boolean);
    if(JSON.stringify(actual)!==JSON.stringify(topics))return false;
  }
  // A modal hides the normal AI check. Only a previously verified selection
  // still visible in the field can authorize the optional direct-post choice.
  if(aiLabel){
    if(aiStatus?.state!=='ready'||aiStatus.label!==aiLabel)return false;
    for(const c of root.querySelectorAll('input[type=checkbox],[role=checkbox],[role=switch]')){
      const label=c.closest('label')||c.labels?.[0]||c;
      if((c.closest('.declare-original-checkbox') || /声明原创|原创声明/.test(clean(label.innerText)+c.getAttribute('aria-label'))) &&
         (c.checked || c.indeterminate || /^(true|mixed)$/.test(c.getAttribute('aria-checked'))))return false;
    }
  }
  return true;
}

// These are intentionally one-shot operations. OpenCLI evaluate() can retry on navigation.
function clickPublish() {
  if (location.origin+location.pathname!=='https://channels.weixin.qq.com/platform/post/create') return false;
  const root=document.querySelector('wujie-app')?.shadowRoot || document.querySelector('iframe')?.contentDocument || document;
  const visible=e=>e.getBoundingClientRect().height>0 && !e.closest('[hidden],[inert],[aria-hidden=true]') &&
    e.checkVisibility?.({checkOpacity:true,checkVisibilityCSS:true})!==false;
  if ([...root.querySelectorAll('.weui-desktop-dialog,[role=dialog],[role=alertdialog],.ant-modal')].some(visible)) return false;
  const buttons=[...root.querySelectorAll('button')].filter(b=>visible(b) && /^(立即)?发表$/.test(b.textContent.trim()));
  const b=buttons[0];
  if(buttons.length!==1 || b.disabled || b.getAttribute('aria-disabled')==='true' || /disabled/.test(b.className)) return false;
  b.click();
  return true;
}
// Recheck the original checkbox in the very same browser operation as the
// final click. Do not retry the click on timeout or navigation.
export function submitOnce(page,args,fields={}){
  if(args.prepareOnly)throw Error('仅填表模式禁止提交');
  const draft=JSON.stringify({title:args.shortTitle||args.title,caption:fields.caption,topics:fields.topics});
  const ready=fields.fields_verified ? '('+formState.toString()+')().ready && ' : '';
  const guarded='(('+sameDraft.toString()+')('+draft+') && '+ready+'('+clickPublish.toString()+')())';
  if(args.aiGenerated===true)return guardedAiSubmit(page,'tencent',args,guarded);
  if(args.directIfOffered){
    if(args.autoOriginal||args.requireOriginal)throw Error('原创发布参数冲突');
    const check=originalExpression(args.shortTitle||args.title);
    return page.evaluateOnce('(["absent","unselected"].includes('+check+'.state) && '+guarded+')');
  }
  if(!args.autoOriginal&&!args.requireOriginal)return page.evaluateOnce(guarded);
  if(args.requireOriginal!==true)throw Error('原创发布参数冲突');
  const check=originalExpression(args.shortTitle||args.title);
  return page.evaluateOnce('('+check+'.state==="declared" && '+guarded+')');
}
export function confirmPublish(direct=false, checkDraft=()=>true) {
  if (location.origin+location.pathname!=='https://channels.weixin.qq.com/platform/post/create') return 'none';
  const root=document.querySelector('wujie-app')?.shadowRoot || document.querySelector('iframe')?.contentDocument || document;
  const visible=e=>e.getBoundingClientRect().height>0 && !e.closest?.('[hidden],[inert],[aria-hidden=true]') &&
    e.checkVisibility?.({checkOpacity:true,checkVisibilityCSS:true})!==false;
  const dialogs=[...root.querySelectorAll('.weui-desktop-dialog,[role=dialog],[role=alertdialog],.ant-modal')].filter(visible);
  if (!dialogs.length) return 'none';
  if (dialogs.length!==1) return 'review';
  const dialogText=(dialogs[0].innerText||'').replace(/\s/g,'');
  if(/原创权益|原创声明须知|我已阅读并同意|使用条款/.test(dialogText))return 'original_terms';
  if(!checkDraft())return 'review';
  if(/声明原创|原创声明/.test(dialogText)){
    if(direct!==true || !dialogText.includes('声明原创的视频有机会获得广告分成') ||
       /实名|扫码|验证|同意|承诺|授权|开通|协议|合同|签约|付费|风险|警告|异常|失败|修改|删除|替换|覆盖|人工智能|AI/i.test(dialogText))return 'original_choice';
    const choices=[...dialogs[0].querySelectorAll('button')].filter(visible);
    const ordinary=choices.filter(b=>b.textContent.trim()==='直接发表');
    if(choices.some(b=>!/^(?:取消|声明原创|直接发表)$/.test(b.textContent.trim())) ||
       ordinary.length!==1 || choices.filter(b=>b.textContent.trim()==='声明原创').length!==1 ||
       ordinary[0].disabled || ordinary[0].getAttribute('aria-disabled')==='true' || /disabled/.test(ordinary[0].className)) return 'review';
    ordinary[0].click();
    return 'confirmed';
  }
  if(/实名|扫码|验证|同意|承诺|授权|开通|条款|协议|合同|付费|确认身份|风险|违规|警告|异常|失败|修改|删除|替换|覆盖|声明|人工智能|AI/i.test(dialogText))return 'review';
  if(!/^(?:是否|确认|确定|继续|直接|立即|现在|要|发表|该|本|此|作品|视频|内容|取消|[？?。！!])+$/.test(dialogText))return 'review';
  const buttons=[...dialogs[0].querySelectorAll('button')].filter(b=>visible(b) && /^(直接|确认|继续)发表$/.test(b.textContent.trim()));
  if(buttons.length!==1 || buttons[0].disabled || buttons[0].getAttribute('aria-disabled')==='true' || /disabled/.test(buttons[0].className)) return 'review';
  if(buttons[0].textContent.trim()==='直接发表'&&direct!==true)return 'review';
  buttons[0].click();
  return 'confirmed';
}

export async function runTencent(page,args,plan,trace,options={}) {
  const progress={upload_attempted:false,ai_attempted:false,dedup_checks:[]};
  return {receipt_version:2,...await execute(page,args,plan,trace,progress,options),...progress};
}

async function execute(page,args,plan,trace,progress,{delay=sleep,poll=until}={}) {
  const read = index => readPosts(page,index);
  const state = () => observe(page,formState);
  let attempted=false,fields,stage='init';
  const enter=next=>{stage=next;trace?.step(next);};
  const scan=async previous=>{
    const evidence={stage,outcome:'incomplete'};
    progress.dedup_checks.push(evidence);
    try{
      const listing=await scanPosts(read,args,{evidence});
      if(listing.candidates.length){
        evidence.outcome='candidate';
        return listing;
      }
      if(previous)verifyBaseline(previous,listing);
      evidence.outcome='clear';
      return listing;
    }catch(error){
      if(error.candidate)evidence.outcome='candidate';
      throw error;
    }
  };
  const stopCheck=(reason,ids)=>{
    const c=progress.dedup_checks.at(-1);
    const count=c?.stage===stage && c.checked ? '已检查 '+c.pages+' 页 '+c.checked+' 条。' : '';
    const action=progress.upload_attempted?'已上传，未提交。请保留编辑页。':'未上传，未提交。';
    return {ok:false,stage,err:ids?'duplicate_candidate':'not_submitted',submitted:false,fields,
      ...(ids?{candidate_work_ids:ids}:{}),
      detail:action+count+reason.slice(0,90)+'。请在视频管理与草稿箱核对标题、时长和时间，勿重复上传。'};
  };
  const autoOriginal=args.autoOriginal===true;
  const requireOriginal=args.requireOriginal===true || autoOriginal;
  const validateDeclaration=async()=>{
    if(!requireOriginal)return null;
    const status=await observe(page,readOriginalState);
    if(status?.checked!==true)return declarationIssue(status||{kind:'original_choice'},fields);
    fields={...fields,original_required:true,original_checked:true};
    return null;
  };
  try {
    if(args.aiGenerated===true && (requireOriginal || args.directIfOffered || args.reviewedRetry))return aiIssue(fields,'AI 稿不能同时要求原创声明');
    if(autoOriginal && (!args.requireOriginal || args.prepareOnly || args.directIfOffered))
      throw Error('自动声明原创仅限正式发布，不能与普通发表同时使用');
    if (args.resume) throw new Error('无法可靠绑定旧表单，未新建、未重传');
    if (typeof page.evaluateOnce !== 'function') throw new Error('当前 OpenCLI 不支持单次写入');
    enter('dedup');
    if(args.reviewedRetry)await checkEditors(page);
    await poll(async()=>observe(page,expected=>{
      if (location.href.includes('login')) throw new Error('视频号尚未登录');
      return location.origin+location.pathname===expected && document.readyState!=='loading' && !!(document.querySelector('wujie-app')?.shadowRoot || document.querySelector('iframe')?.contentDocument?.body);
    },LIST_URL),'作品列表页',60);
    await foreground(page);
    let pinned=args.expectedAccount||await accountName(page);
    const account=async()=>{
      if (pinned) await poll(()=>verifyAccount(page,pinned),'视频号昵称',10);
      else pinned=await accountName(page);
    };
    await account();
    const before=await scan();
    if (before.candidates.length) return stopCheck('发现疑似同稿',before.candidates);
    enter('editor');
    await page.goto(CREATE_URL,{waitUntil:'domcontentloaded'});
    await poll(async()=>observe(page,expected=>{
      if (location.href.includes('login')) throw new Error('视频号尚未登录');
      if (location.origin+location.pathname!==expected) return false;
      const root=document.querySelector('wujie-app')?.shadowRoot || document.querySelector('iframe')?.contentDocument || document;
      return !!root.querySelector('input[type=file]');
    },CREATE_URL),'视频上传入口',90);
    await account();
    enter('upload');
    await uploadVideo(page,args.file,()=>{progress.upload_attempted=true;});
    fields={upload_assigned:true};
    let sawProgress=false;
    await poll(async()=>{
      const current=await state();
      sawProgress ||= current.uploading;
      return current.editor;
    },'视频描述和短标题',180);
    enter('fields');
    await foreground(page);
    await fillForm(page,args,delay);
    enter('processing');
    let stable=0;
    await poll(async()=>{
      const s=await state();
      sawProgress ||= s.uploading;
      // A permanent empty cover slot is not evidence that an upload finished.
      const proof=s.complete || s.preview || sawProgress;
      stable=s.settled && (!plan.length || s.hasCover) && proof ? stable+1 : 0;
      fields.upload_verified=proof && stable>=6;
      return stable>=6;
    },'视频上传、转码与封面生成结束',600);
    if(requireOriginal) {
      const status=await observe(page,readOriginalState);
      if(status?.dialog)return declarationIssue(status,fields);
    }
    enter('cover');
    const chosen=await selectTencentCovers(page,plan,args.autoCover===true,{sleep:delay});
    const covers=await setTencentCovers(page,chosen,{sleep:delay,title:args.shortTitle||args.title});
    fields.covers=covers;
    enter('verify');
    if(requireOriginal && !autoOriginal){
      enter('original');
      const issue=await validateDeclaration();
      if(issue)return issue;
    }
    if(args.aiGenerated===true){
      enter('ai_declaration');
      progress.ai_attempted=true;
      const issue=await ensureAi(page,'tencent',args,fields,delay);
      if(issue)return issue;
    }
    enter('ready');
    await poll(async()=>(await state()).ready,'发表按钮可用',90);
    const verify=async()=>{
      await account();
      await verifyTencentCovers(page,chosen,covers);
      const metadata=await guardTencentFields(page,args);
      if (!(await state()).ready) throw new Error('表单状态已变化');
      return {...metadata,covers,verified_account:pinned||undefined,cover_mode:chosen.length===plan.length?'requested':'portrait_only_editor'};
    };
    enter('verify_fields');
    fields={...fields,...await verify()};
    if(!autoOriginal){
      const issue=await validateDeclaration();
      if(issue)return issue;
    }
    if(args.prepareOnly){
      const issue=await verifyAi(page,'tencent',args,fields);
      return issue||{ok:true,stage:'ready',prepared_only:true,submitted:false,accepted:false,fields};
    }
    enter('dedup_before_submit');
    const baseline=await scan(before);
    if (baseline.candidates.length) return stopCheck('提交前发现疑似同稿',baseline.candidates);
    fields={...fields,...await verify()};
    if(autoOriginal){
      fields.original_required=true;
      let proof;
      try { proof=await declareOriginal(page,args,enter,delay); }
      catch(error){
        if(isAccessDenied(error))throw error;
        return declarationIssue({kind:'original_terms',reason:'原创操作没有完整回执，请核对原页面'},fields);
      }
      if(!proof.ok)return declarationIssue(proof,fields);
      const {ok,...evidence}=proof;
      enter('original_verify');
      await poll(async()=>(await state()).ready,'原创声明后发表按钮可用',15);
      fields={...fields,...await verify(),...evidence,original_required:true};
    }
    const changed=await validateDeclaration();
    if(changed)return changed;
    enter('submit');
    attempted=true;
    // Lost acknowledgements go directly to read-only reconciliation.
    let clicked,uncertain;
    try { clicked=await submitOnce(page,args,fields); }
    catch(e) { if(isAccessDenied(e))return accessFailure(true,fields); uncertain=String(e.message); }
    if(clicked===AI_BLOCKED)return aiIssue(fields);
    if (clicked===false) return {ok:false,stage,err:'publish_button_unavailable',submitted:false,fields,
      detail:'提交前表单、声明或发表按钮发生变化，未点击，请核对原页'};
    let mayConfirm=clicked===true;
    enter('receipt');
    for(let i=0;i<60;i++) {
      await delay(2000);
      if (mayConfirm) {
        let confirm;
        try {
          if(requireOriginal){
            // A plain confirmation can waive the requested declaration.
            // Observe only, never select a fallback or accept terms.
            const status=await observe(page,readOriginalState);
            confirm=status?.dialog?status.kind:'none';
          } else {
            const direct=args.directIfOffered===true||args.aiGenerated===true;
            const draft=JSON.stringify({title:fields.title,caption:fields.caption,topics:fields.topics,aiLabel:fields.ai_label});
            const verifyLabel=args.aiGenerated===true?','+reviewTencentAiExpression():'';
            confirm=await page.evaluateOnce('('+confirmPublish.toString()+')('+direct+',()=>('+sameDraft.toString()+')('+draft+verifyLabel+'))');
          }
        }
        catch(e) { if(isAccessDenied(e))return accessFailure(true,fields); uncertain=String(e.message); }
        if (['review','original_terms','original_choice','other_confirmation'].includes(confirm)) return {
          ok:false,stage:'confirmation_required',submitted:null,confirmation_kind:confirm,
          err:'submission_uncertain',confirmation_required:true,fields,
          detail:confirm==='original_choice'?'已停在原创选择弹窗，请在原标签页选择。勿重复投稿。':'页面要求确认或验证，请在原标签页处理。勿重复投稿。'};
        mayConfirm=confirm==='none';
      }
      if (i%3!==0 && i!==59) continue;
      const post=await findConfirmedPost(read,baseline,args,{fullScan:i===59});
      if (post) {
        await account();
        return {ok:true,stage:'received',accepted:true,submitted:true,verified_in_list:true,fields,object_id:post.id,
          create_time:post.created,platform_status:post.status??null,url:'https://channels.weixin.qq.com/platform/post/'+encodeURIComponent(post.id),
          note:'作品管理已匹配新增稿件，审核和展示状态以后台为准'};
      }
    }
    throw new Error(uncertain||'未发现可唯一归属的新增稿件');
  } catch (error) {
    if(isAccessDenied(error))return accessFailure(attempted,fields);
    if(stage==='dedup'||stage==='dedup_before_submit')return stopCheck(String(error.message),error.candidate?[]:null);
    return {ok:false,stage,err:attempted?'submission_uncertain':'not_submitted',
      submitted:attempted?null:false,detail:String(error.message).slice(0,180),fields};
  }
}

async function main() {
  let bridge, result, trace;
  try {
    const args=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
    trace=createChannelLog(args);
    trace.step('validation');
    const title=args.shortTitle||args.title||'';
    const suggestion=shortTitleSuggestion(title);
    if(!suggestion || suggestion!==title.trim().replace(/ +/g,' '))
      throw new Error('视频号短标题需6至15字，不自动改稿。'+(suggestion?'建议标题「'+suggestion+'」':''));
    validateFields({...args,title});
    if (args.resume) throw new Error('当前不支持安全续传，未新建或上传');
    try {
      args.duration=Number(execFileSync('ffprobe',['-v','error','-show_entries','format=duration','-of','csv=p=0',args.file],{timeout:8000,encoding:'utf8'}));
    } catch { args.duration=0; }
    const plan=coverPlan(args);
    trace.step('connect');
    const { setDaemonCommandTimeoutSeconds }=await loadOpencli();
    setDaemonCommandTimeoutSeconds(1800);
    bridge=new SideBridge();
    const page=await bridge.connect({session:args.session||'sau-tencent',contextId:resolveContextId(args.contextId),
      idleTimeout:1800000},LIST_URL);
    result=await runTencent(page,args,plan,trace);
  } catch(error) {
    result=isAccessDenied(error)?accessFailure(false):{ok:false,stage:bridge?'connect':'validation',
      upload_attempted:false,ai_attempted:false,submitted:false,err:'not_submitted',detail:String(error.message).slice(0,180)};
  } finally {
    if (bridge) {try {await bridge.close();} catch {}}
  }
  result={receipt_version:2,...result};
  if(trace){
    try{ result.run_log=trace.finish(result); }catch{ console.error('[视频号] 日志写入失败。'); }
  }
  out(result);
  if(!result.ok) process.exitCode=1;
}
if (process.argv[1] && import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href) await main();
