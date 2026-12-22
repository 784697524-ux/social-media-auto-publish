// Transfer bytes to a single, empty control on this editor. No browser file
// path command, file picker, clipboard or replay of a possibly dispatched change.
import fs from 'node:fs/promises';
import {basename,extname} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';

const formats = {'.mp4':'video/mp4','.mov':'video/quicktime','.m4v':'video/x-m4v',
  '.webm':'video/webm','.avi':'video/x-msvideo','.mkv':'video/x-matroska',
  '.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg'};
const chunkSize = 192*1024;
const once = (page,fn,value) => page.evaluateOnce('('+fn.toString()+')('+JSON.stringify(value)+')');

function reserve({key,cover}){
  if(location.origin!=='https://cp.kuaishou.com')return 'origin';
  const isNewEditor=()=>{
    const url=new URL(location.href);
    return url.origin==='https://cp.kuaishou.com'&&/^\/article\/publish\/video\/?$/.test(url.pathname)&&
      !url.hash&&![...url.searchParams.keys()].some(k=>/draft|edit|videoId|photoId|workId/i.test(k));
  };
  if(!cover&&!isNewEditor())return 'occupied';
  const visible=e=>e.getBoundingClientRect().height>0 && getComputedStyle(e).visibility!=='hidden';
  const crop=()=>[...document.querySelectorAll('.ant-modal')].filter(el=>visible(el)&&el.innerText.includes('封面截取'));
  const modal=cover?crop():[];
  if(cover && modal.length!==1)return 'modal';
  const candidates=()=>[...(modal[0]||document).querySelectorAll('input[type=file]')].filter(el=>{
    if(el.disabled||el.closest('[inert], [aria-disabled=true]'))return false;
    const accept=(el.accept||'').trim().toLowerCase();
    if(!accept)return cover || !!el.closest('[class*="_upload-btn"],div.progress-div');
    return accept.split(',').some(s=>cover?/^(image\/|\.(png|jpe?g)$)/.test(s.trim())
      :/^(video\/|\.(mp4|mov|m4v|avi|mkv|webm|flv|wmv|mpeg|mpg)$)/.test(s.trim()));
  });
  const occupied=()=>!cover && (!isNewEditor()||
    [...document.querySelectorAll('#work-description-edit')].some(e=>e.textContent.replace(/[\s\u200b]/g,'')||
      visible(e)&&document.querySelector('video[src],video source[src]'))||
    [...document.querySelectorAll('span,div,p,button')].some(e=>!e.children.length&&visible(e)&&
      /^(?:视频)?(?:上传成功|上传完成|转码完成|重新上传|更换视频|替换视频|上传中)$/.test(e.innerText?.trim())));
  if(occupied())return 'occupied';
  const inputs=candidates();
  if(!inputs.length)return 'missing';
  if(inputs.length!==1)return 'multiple';
  const input=inputs[0];
  if(input.files?.length)return 'occupied';
  if(window[key])return 'ready';
  const valid=()=>input.isConnected && !occupied() && !input.files?.length &&
    (!cover||crop().length===1&&crop()[0]===modal[0]) &&
    candidates().length===1 && candidates()[0]===input &&
    ![...document.querySelectorAll('iframe[src*="/pc/identity/qrcode"]')].some(visible);
  window[key]={input,parts:[],valid};
  return 'ready';
}

async function verify({key,name,type,bytes,hash,count}){
  const state=window[key];
  if(!state?.valid()||state.parts.length!==count)return false;
  const file=new File(state.parts,name,{type});
  if(file.size!==bytes)return false;
  const digest=await crypto.subtle.digest('SHA-256',await file.arrayBuffer());
  if(Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('')!==hash)return false;
  if(!state.valid())return false;
  state.file=file;
  return true;
}

function send(key){
  const state=window[key];
  if(!state?.file||state.dispatched||!state.valid())return false;
  const {file,input}=state;
  const dt=new DataTransfer();
  dt.items.add(file);
  input.files=dt.files;
  if(input.files.length!==1||input.files[0].size!==file.size||input.files[0].name!==file.name)return false;
  state.dispatched=true;
  input.dispatchEvent(new Event('change',{bubbles:true}));
  return true;
}

export async function transferKuaishou(page,filename,{cover=false,stage=()=>{},wait=ms=>new Promise(r=>setTimeout(r,ms))}={}){
  if(typeof page.evaluateOnce!=='function')throw Error('缺少单次写入能力');
  const key='sau-ks-'+randomUUID(), name=basename(filename),type=formats[extname(name).toLowerCase()];
  if(!type?.startsWith(cover?'image/':'video/'))throw Error('文件类型不支持');
  const handle=await fs.open(filename,'r');
  try{
    const stat=await handle.stat();
    if(!stat.isFile()||!stat.size)throw Error('文件为空或不可读');
    stage('file_control');
    let status;
    for(let i=0;i<100;i++){
      status=await page.evaluate(reserve,{key,cover});
      if(!['missing','modal'].includes(status))break;
      await wait(300);
    }
    if(status==='occupied')throw Object.assign(Error('检测到原稿或已有文件，未覆盖'),{preserve:true});
    if(status!=='ready')throw Error(({multiple:'文件控件不唯一',origin:'当前页面已离开快手',modal:'未找到唯一封面弹窗'})[status]||'未找到可用文件控件');
    stage('file_transfer');
    const digest=createHash('sha256');
    let offset=0,count=0;
    const buf=Buffer.alloc(chunkSize);
    while(offset<stat.size){
      const {bytesRead}=await handle.read(buf,0,Math.min(buf.length,stat.size-offset),offset);
      if(!bytesRead)throw Error('读取文件时长度发生变化');
      const part=buf.subarray(0,bytesRead);
      digest.update(part);
      const length=await page.evaluate(({key,index,b64})=>{
        const state=window[key];
        if(!state?.input.isConnected)return -1;
        // Repeated evaluation of one block must not duplicate bytes.
        const raw=atob(b64),block=new Uint8Array(raw.length);
        for(let i=0;i<raw.length;i++)block[i]=raw.charCodeAt(i);
        state.parts[index]=block;
        return block.byteLength;
      },{key,index:count,b64:part.toString('base64')});
      if(length!==bytesRead)throw Error('文件分块接收不完整');
      count++;
      offset+=bytesRead;
    }
    stage('file_verify');
    const hash=digest.digest('hex');
    const end=await fs.stat(filename);
    if(end.dev!==stat.dev||end.ino!==stat.ino||end.size!==stat.size||end.mtimeMs!==stat.mtimeMs||
       await page.evaluate(verify,{key,name,type,bytes:offset,hash,count})!==true)
      throw Error('文件指纹或目标控件已变化');
    stage('upload');
    if(await once(page,send,key)!==true)throw Error('文件选择未获得明确响应，请核对原页面');
    return {ok:true,filename:name,bytes:offset,sha256:hash};
  }finally{
    await handle.close();
    await page.evaluate(key=>{delete window[key];return true;},key).catch(()=>{});
  }
}
