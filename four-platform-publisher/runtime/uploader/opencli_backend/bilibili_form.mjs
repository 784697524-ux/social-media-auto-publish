import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {categoryInPage} from './bilibili_category.mjs';
import {coverPlan} from './tencent_covers.mjs';
import {fillBilibili} from './media_fields.mjs';

// All browser code below runs in the already bound editor. Never select the
// first file input on the page: the composer also accepts images and subtitles.
function editor({action,key,kind,expected,submit,phase},category){
  const visible=e=>e && e.getBoundingClientRect().width>0 && e.getBoundingClientRect().height>0 &&
    !e.closest('[hidden],[inert],[aria-hidden=true]') && getComputedStyle(e).visibility==='visible' &&
    e.checkVisibility?.({checkOpacity:true})!==false;
  const available=e=>visible(e)&&!e.closest(':disabled,[aria-disabled=true],[class*=disabled i]');
  const all=(sel,root=document)=>[...root.querySelectorAll(sel)].filter(visible);
  const one=(items,label)=>{
    if(items.length>1)throw Error('B站'+label+'不唯一');
    return items[0];
  };
  const compact=s=>String(s||'').replace(/[\s\u200b\ufeff]/gu,'');
  const text=e=>compact(e?.innerText);
  const outside=e=>!e.closest('textarea,[contenteditable],.ql-editor,.ql-clipboard,#tag-container,.title-wrap');
  const fail=issue=>({issue});
  const existing=issue=>({issue,existing:true});
  if(location.origin!=='https://member.bilibili.com' ||
      !/^\/platform\/upload\/video(?:\/frame)?\/?$/.test(location.pathname) ||
      /[?&](?:aid|bvid|draft_id|draftid|edit)=/i.test(location.search))
    return fail('已离开新稿编辑页，请核对登录、草稿和账号');
  const modals=all('[role=dialog],.bcc-modal-wrap,.bcc-dialog');
  const draft=all('[class*=draft],.bcc-modal-wrap,[role=dialog]').some(e=>outside(e)&&
    /继续编辑|恢复草稿|上次编辑|上次投稿|上次未完成/.test(text(e)));
  const notices=all('[role=alert],[role=status],[class*=toast],[class*=upload],[class*=progress],[class*=success],button')
    .filter(e=>outside(e)&&e.innerText?.length<100);
  if(draft || notices.some(e=>/^(?:稿件投递成功|发布成功|投稿成功|立即加热)/.test(text(e))))
    return existing('发现已有草稿提示或历史投稿状态，请在原页核对');
  const title=all('input[placeholder*="请输入稿件标题"]');
  const completed=notices.some(e=>/上传(?:完成|成功)/.test(text(e))&&!/未上传|尚未|等待|正在上传/.test(text(e)));
  const failed=notices.some(e=>/上传失败|上传出错|上传中断|转码失败|格式不支持|重新尝试上传/.test(text(e)));
  if(failed)return fail('B站显示上传或转码失败');
  if(action==='input'){
    if(kind==='video' && (window.__mcBili || modals.length || completed || title.some(e=>e.value.trim()) ||
       all('.ql-editor:not(.ql-clipboard),textarea[placeholder*=简介]').some(e=>(e.value||e.innerText).trim()) ||
       notices.some(e=>/上传中|正在上传|取消上传/.test(text(e)))))
      return existing('编辑器中已有内容或提示，保留原页');
    const selector=kind==='video'?'.upload-wrp,.bcc-upload-wrapper,[class*=video-upload]':
      '.cover-editor-panel-select .cover-upload,.cover-editor-panel .cover-upload,.cover .cover-upload';
    const inputs=[...document.querySelectorAll('input[type=file]')].filter(e=>{
      const accept=e.accept.toLowerCase().split(',').map(a=>a.trim());
      if(e.disabled || e.closest('[inert],[aria-disabled=true]') || !visible(e.closest(selector)))return false;
      return kind==='video'?accept.some(a=>['video/*','video/mp4','.mp4'].includes(a)):
        accept.some(a=>['image/*','image/jpeg','image/png','.jpg','.jpeg','.png'].includes(a));
    });
    const input=one(inputs,kind==='video'?'成片控件':'封面控件');
    if(!input)return false;
    if(input.files?.length&&kind==='video')return existing('已选视频，请在原页面核实');
    if(key)window[key]={input,parts:[],url:location.href};
    if(expected?.key && window[expected.key]?.input!==input)return fail('文件输入已变更，请检查原页');
    return true;
  }
  if(action==='uploaded'){
    return completed && title.length===1 && !modals.length && window.__mcBili?.video===expected.video;
  }
  const preview=()=>{
    const img=one(all('.cover .cover-img'),'封面预览');
    if(!img)return '';
    if(img.tagName==='IMG')return img.complete&&img.naturalWidth ? img.currentSrc||img.src : '';
    const css=getComputedStyle(img).backgroundImage;
    return css && css!=='none'?css:'';
  };
  const panels=all('.cover-editor-panel');
  if(action==='openCover'){
    window.__mcBili.previous=preview();
    if(!panels.length){
      let entry=one(all('.cover .cover-img,.cover .cover-slot').filter(available),'封面入口');
      if(!entry)entry=one(all('.cover button,.cover [role=button]').filter(e=>available(e)&&/^(上传|添加)封面$/.test(text(e))),'封面入口');
      if(!entry)return fail('未找到B站封面入口');
      entry.click();
    }
    return true;
  }
  if(action==='crop'){
    const panel=one(panels,'封面编辑框');
    if(!panel || /加载中|上传中|处理中/.test(text(panel)) ||
       !all('canvas',panel).some(c=>c.width>0&&c.height>0))return false;
    const actions=all('button,[role=button],.bcc-button',panel).filter(available);
    const ratios=actions.filter(e=>/^\d+[:：]\d+$/.test(text(e)));
    if(ratios.length){
      const target=one(ratios.filter(e=>/^4[:：]3$/.test(text(e))),'横图比例');
      if(!target)return fail('未找到4:3封面选项');
      if(!target.matches('.active,.selected,[aria-checked=true],[aria-selected=true],[aria-pressed=true]')){
        if(window.__mcBili.ratioClicked)return false;
        window.__mcBili.ratioClicked=true;
        target.click();
        return false;
      }
    }
    const button=one(actions.filter(e=>text(e)==='完成'),'封面完成按钮');
    if(!button)return false;
    button.click();
    return true;
  }
  if(action==='preview'){
    if(panels.length)return false;
    const value=preview();
    if(!value||value===window.__mcBili.previous)return false;
    window.__mcBili.preview=value;
    return true;
  }
  const descriptions=all('.ql-editor:not(.ql-clipboard),textarea[placeholder*=简介]');
  const desc=one(descriptions,'简介');
  if(action==='description'){
    if(!desc)return !expected.desc || fail('未找到B站简介输入框');
    if(desc.parentElement.__quill){
      desc.parentElement.__quill.setText(expected.desc,'user');
    }else if(desc.tagName==='TEXTAREA'&&!desc.disabled&&!desc.readOnly){
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(desc,expected.desc);
      desc.dispatchEvent(new Event('input',{bubbles:true}));
      desc.dispatchEvent(new Event('change',{bubbles:true}));
    }else return fail('B站简介控件尚未就绪');
    return true;
  }
  if(action==='category'){
    if(!expected.categoryName||!completed||window.__mcBili?.video!==expected.video||window.__mcBili?.submissionAttempted||
        title.length!==1||modals.length||panels.length||document.visibilityState!=='visible')
      return fail('分区核对前编辑页已变化，请在原页面核对');
    return category({expected,action,phase,all,available,visible,outside});
  }
  if(action==='verify'){
    const state=window.__mcBili;
    if(!state || state.video!==expected.video || state.submissionAttempted || modals.length || panels.length)
      return fail('B站编辑页已改变、存在弹窗或已尝试投稿');
    if(!completed || notices.some(e=>/正在上传|上传中|取消上传/.test(text(e))))
      return fail('无法确认B站当前视频上传完成');
    const normalize=s=>String(s||'').replace(/\r\n?/g,'\n').trim();
    const body=desc?.parentElement.__quill?.getText() ?? desc?.value ?? desc?.innerText ?? '';
    if(normalize(body)!==normalize(expected.desc))return fail('B站简介回读不一致');
    const tags=all('#tag-container .label-item-v2-content').map(e=>e.textContent.trim());
    if(tags.length!==expected.tags.length||expected.tags.some(t=>!tags.includes(t)))return fail('B站话题回读不一致');
    if(expected.cover && (state.cover!==expected.cover||!state.preview||state.preview!==preview()))
      return fail('B站横封面未生效或已改变');
    const statement=one(all('.statement-content .bcc-select'),'声明');
    if(expected.label){
      const controls=statement?all('.bcc-select-input-wrap,[role=combobox]',statement):[];
      const field=one(controls.filter(e=>!controls.some(p=>p!==e&&p.contains(e))),'声明字段');
      if(!field||!available(field)||all('[aria-expanded=true],[role=option],.bcc-option,[class*=placeholder i]',statement).length)
        return fail('B站创作声明状态未确认');
      const inputs=[field,...all('input',field)].filter(e=>e.matches('input')&&compact(e.value));
      const values=new Set([text(field),...inputs.map(i=>compact(i.value))].filter(Boolean));
      if(inputs.some(i=>!i.readOnly)||values.size!==1||!values.has(compact(expected.label)))
        return fail('B站创作声明已改变');
    }
    const tids=new Set([...document.querySelectorAll('select[name=tid],input[name=tid],'+
      '.type-content [data-tid].selected,[data-tid][aria-selected=true],[data-tid][aria-checked=true]')]
      .filter(e=>!e.disabled&&!e.closest('[inert]')&&(!e.matches('input[type=radio]')||e.checked))
      .map(e=>e.dataset.tid||e.value).filter(id=>/^[1-9]\d*$/.test(id)));
    const tid=tids.size===1?[...tids][0]:null;
    // Preserve old explicit tid requests. Never infer a category from a
    // hidden input when the user specified the visible name.
    const validTid=expected.tid!=null&&String(expected.tid)===tid;
    const status=expected.categoryName?category({expected,action,all,available,visible,outside}):
      {validCategory:validTid,categoryIssue:validTid?'':'未能核对所填分区号，请到原页核对分区'};
    if(!submit)return {verified:true,tid,validTid,...status};
    if(!expected.cover)return fail('请在原页面选择横向视频帧或补充横封面');
    if(!status.validCategory)return {issue:'提交前分区核对失败，'+status.categoryIssue,...status};
    if(document.visibilityState!=='visible')return fail('B站投稿页不在前台');
    state.submissionAttempted=true;
    return true;
  }
  return fail('未知的B站页面操作');
}

export const expression=(fn,arg)=>'('+fn.toString()+')('+JSON.stringify(arg)+')';
const editorExpression=params=>'('+editor.toString()+')('+JSON.stringify(params)+','+
  (params.expected?.categoryName&&['category','verify'].includes(params.action)?categoryInPage.toString():'null')+')';
export const verifyExpression=(expected,submit)=>editorExpression({action:'verify',expected,submit});
export async function inspect(page,params,write=false){
  const code=editorExpression(params);
  const res=write?await page.evaluateOnce(code):await page.evaluate(code);
  if(res?.issue)throw Object.assign(Error(res.issue),{existing:res.existing});
  return res;
}
export async function untilReady(probe,why,count,wait){
  for(let i=0;i<count;i++){
    const value=await probe();
    if(value)return value;
    await wait(500);
  }
  throw Error(why);
}

const sha=buf=>createHash('sha256').update(buf).digest('hex');
export function planFiles(args){
  const data=fs.readFileSync(args.file);
  if(!data.length||!(/\.mp4$/i.test(args.file)))throw Error('请选择非空 MP4 原片');
  const video={data,name:path.basename(args.file),sha256:sha(data),mime:'video/mp4'};
  const [cover]=coverPlan({thumbnailLandscape:args.thumbnail});
  if(cover){
    cover.data=fs.readFileSync(cover.file);
    if(sha(cover.data)!==cover.sha256)throw Error('封面已经变化');
  }
  return {video,cover};
}

// The digest and bound input are checked before the one non-replayable change.
// Never save the raw image / video in a receipt.
export async function deliver(page,kind,file,onSend){
  const key='__mcBiliFile_'+randomUUID().replace(/-/g,'');
  if(!await inspect(page,{action:'input',kind,key},true))throw Error('B站文件控件已失效');
  try{
    for(let pos=0;pos<file.data.length;pos+=65536){
      const b64=file.data.subarray(pos,pos+65536).toString('base64');
      await page.evaluateOnce(expression(({key,b64})=>{
        const st=window[key];
        if(!st||location.href!==st.url||!st.input.isConnected)throw Error('文件传递期间页面发生变化');
        st.parts.push(Uint8Array.from(atob(b64),c=>c.charCodeAt(0)));
        return true;
      },{key,b64}));
    }
    const checked=await page.evaluateOnce(expression(async({key,name,mime,bytes,sha256})=>{
      const st=window[key];
      const file=new File(st.parts,name,{type:mime});
      st.parts=[];
      const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',await file.arrayBuffer()));
      if(file.size!==bytes||Array.from(digest,b=>b.toString(16).padStart(2,'0')).join('')!==sha256)return false;
      st.file=file;
      return true;
    },{key,name:file.name,mime:file.mime,bytes:file.data.length,sha256:file.sha256}));
    if(checked!==true)throw Error('原文件与网页收到的文件指纹不一致');
    if(!await inspect(page,{action:'input',kind,expected:{key}}))throw Error('文件控件已失效');
    onSend();
    const sent=await page.evaluateOnce(expression(({key,kind,sha256})=>{
      const st=window[key],input=st?.input;
      if(!input?.isConnected||input.disabled||location.href!==st.url||document.visibilityState!=='visible'||
          (kind==='video'&&(input.files.length||window.__mcBili)))return false;
      const dt=new DataTransfer();
      dt.items.add(st.file);
      input.files=dt.files;
      if(input.files.length!==1||input.files[0].size!==st.file.size)return false;
      const initial=new Event('change',{bubbles:true});
      if(kind==='video'){
        const job=window.__mcBili={video:sha256};
        // A later manual replacement must invalidate our prior readback,
        // including in a resumed prepared form. Never block the user's input.
        const invalidate=e=>{
          const el=e.target;
          if(!el.matches?.('input[type=file]')||!/(?:video\/|\.mp4)/i.test(el.accept))return;
          if(e===initial)return;
          job.video=null;
          document.removeEventListener('change',invalidate,true);
        };
        document.addEventListener('change',invalidate,true);
      }
      else window.__mcBili.cover=sha256;
      input.dispatchEvent(initial);
      return true;
    },{key,kind,sha256:file.sha256}));
    if(sent!==true)throw Error('未确认文件控件接收本次文件');
  }finally{
    await page.evaluateOnce(expression(k=>{delete window[k];return true;},key)).catch(()=>{});
  }
}

export async function fillForm(page,args,wait){
  // Reuse the existing title + tag writing and readback. Description can be
  // either Quill or a native textarea, and must be verified again at submit.
  const input=await fillBilibili(page,{title:args.title,tags:args.tags});
  await inspect(page,{action:'description',expected:{desc:args.desc||''}},true);
  await wait(250);
  return input;
}
export async function chooseCategory(page,expected,wait){
  // At most one open and one exact selection. Re-read the closed field twice.
  let phase='initial',matched=false,status;
  for(let i=0;i<12;i++){
    status=await inspect(page,{action:'category',expected,phase},phase!=='chosen');
    if(status.validCategory){
      if(matched)return status;
      phase='chosen';
      matched=true;
    }else{
      matched=false;
      if(status.changed)phase=status.changed;
    }
    await wait(200);
  }
  return {...status,validCategory:false,categoryIssue:status.categoryIssue||'分区回显未稳定'};
}

export async function fillCover(page,file,wait){
  await inspect(page,{action:'openCover'},true);
  await untilReady(()=>inspect(page,{action:'input',kind:'cover'}),'未找到B站封面控件',45,wait);
  await deliver(page,'cover',file,()=>{});
  await wait(600);
  await untilReady(()=>inspect(page,{action:'crop'},true),'无法确认B站封面裁剪与完成按钮',60,wait);
  await untilReady(()=>inspect(page,{action:'preview'},true),'B站封面预览未更新',60,wait);
  return {filename:file.name,bytes:file.bytes,sha256:file.sha256,ratio:'4:3',verified:true};
}
