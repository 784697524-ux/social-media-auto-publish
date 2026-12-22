// Isolated editor fixture, no OpenCLI or live requests. MC_TEST_DOUYIN_DIR
// optionally supplies only the scanned copy and images. Video bytes are fake.
import assert from 'node:assert/strict';
import {createRequire,syncBuiltinESMExports} from 'node:module';
import {createHash} from 'node:crypto';
import {mock} from 'node:test';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {scanFolder} from '../server/scan.mjs';

const {chromium}=createRequire(import.meta.url)(process.env.MC_PLAYWRIGHT||'playwright');
const browser=await chromium.launch({headless:true,args:['--disable-background-networking']});
try {
  const ctx=await browser.newContext({offline:true,serviceWorkers:'block'});
  const url='https://creator.douyin.com/creator-micro/content/post/video';
  await ctx.route('**/*',route=>route.request().url()===url
    ? route.fulfill({contentType:'text/html',body:'<!doctype html><body></body>'})
    : route.abort());
  const tab=await ctx.newPage();
  await tab.goto(url);
  const dir=process.env.MC_TEST_DOUYIN_DIR;
  const fields=dir?scanFolder(dir).platforms.douyin:{
    title:'两张封面与五个话题',desc:'独立正文\n第二段',tags:['童装','亲子微短剧','测试','江阴','新年'],
    cover:'portrait.png',landscape:'landscape.png'
  };
  const {title,desc,tags,cover,landscape}=fields;
  assert.ok(title && tags.length<=5 && cover && landscape);
  const file='offline-video.mp4',assets=new Map([[file,Buffer.alloc(270000)]]);
  if(!dir){
    const images=await tab.evaluate(()=>[[900,1200,'red'],[1200,900,'blue']].map(([w,h,color])=>{
      const c=document.createElement('canvas'); c.width=w; c.height=h;
      const p=c.getContext('2d'); p.fillStyle=color; p.fillRect(0,0,w,h);
      return c.toDataURL().split(',')[1];
    }));
    [cover,landscape].forEach((key,i)=>assets.set(key,Buffer.from(images[i],'base64')));
  }
  const read=fs.readFileSync;
  mock.method(fs,'readFileSync',(file,...args)=>assets.get(file)??read(file,...args));
  // Never invoke AppleScript, even when running against pre-fix code.
  mock.method(childProcess,'execFile',()=>{throw Error('offline: external processes disabled')});
  syncBuiltinESMExports();
  const {runDouyin}=await import('../runtime/uploader/opencli_backend/douyin_bridge.mjs');

  const {revealDouyinEditor}=await import('../runtime/uploader/opencli_backend/adjacent_tab.mjs');
  const evaluate=(fn,arg)=>tab.evaluate(fn,arg);
  const bound={id:35,windowId:27,url,active:false};
  const chrome=async(method,id,arg)=>{
    if(method==='windows.get'&&id===27)return {id:27,type:'normal',focused:true,state:'normal'};
    if(method==='tabs.get'&&id===35)return {...bound};
    if(method==='tabs.update'&&id===35&&arg.active===true){
      bound.active=true;
      await evaluate(()=>{window.audit.push('reveal');window.occluded=false;});
      return {...bound};
    }
    throw Error('Unexpected simulated Chrome method '+method);
  };
  const page={evaluate,evaluateOnce:evaluate,click:s=>tab.click(s,{timeout:1500}),
    pressKey:key=>tab.keyboard.press(key),
    insertText:text=>tab.keyboard.insertText(text),
    revealEditor:()=>revealDouyinEditor(chrome,bound)};
  const mount=()=>evaluate(()=>{
    document.body.innerHTML=`
      <style>
        button{width:100px;height:32px} img{width:100px;height:75px}
        [role=dialog]{position:fixed;left:15px;top:5px;background:white;padding:8px}
        canvas{display:block;width:300px;height:215px}
        [contenteditable]{min-height:40px;white-space:pre-wrap}
      </style>
      <input type=file accept="video/*"><button id=submit>发布</button>
      <div class=coverControl-a>竖封面<img><button class=filter-a>选择竖图</button></div>
      <div class=coverControl-b>横封面<img><button class=filter-b>选择横图</button></div>`;
    const audit=window.audit=[];
    document.querySelector('#submit').onclick=()=>audit.push('unexpected-publish');
    Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>window.occluded?'hidden':'visible'});
    const video=document.querySelector('input[type=file]');
    video.onchange=()=>{
      audit.push(video.files[0].name);
      window.occluded=true;
      video.outerHTML='<input placeholder="填写作品标题"><div contenteditable=true data-slate-editor=true></div><div class=mention-suggest-mount-dom></div>';
      const title=document.querySelector('input[placeholder]');
      title.oninput=()=>audit.push('title:'+title.value);
      const editor=document.querySelector('[contenteditable]'), mount=document.querySelector('.mention-suggest-mount-dom');
      editor.oninput=()=>{
        const node=getSelection().anchorNode;
        const tag=node?.nodeValue?.match(/#([^#\s]+)$/u)?.[1];
        if(!tag)return;
        const choice=document.createElement('button');
        choice.className='tag-hash-view-name';choice.textContent='#'+tag;
        choice.onclick=()=>{
          const mention=document.createElement('span');
          mention.dataset.mention='#';mention.contentEditable='false';mention.textContent='#'+tag;
          node.nodeValue=node.nodeValue.slice(0,-tag.length-1);
          node.after(mention,document.createTextNode(' '));mount.replaceChildren();
          audit.push('#'+tag);
        };
        mount.replaceChildren(choice);
      };
    };
    // Same independent cover controls as douyin-cover-browser, but draw
    // the actual received File and verify its digest for each orientation.
    for(const entry of document.querySelectorAll('[class*=coverControl]')){
      const wide=entry.textContent.includes('横封面'),label=wide?'横':'竖';
      const picture=entry.querySelector('img');
      let source='https://preview.invalid/'+label+'-old.png';
      Object.defineProperties(picture,{
        complete:{value:true},naturalWidth:{value:wide?1200:900},naturalHeight:{value:wide?900:1200},
        currentSrc:{get:()=>source},src:{get:()=>source}
      });
      entry.querySelector('button').onclick=()=>{
        const dialog=document.createElement('div'); dialog.setAttribute('role','dialog');
        dialog.innerHTML='<h3>设置 '+label+' 封面</h3><div>'+label+'封面预览</div>'+
          '<div class="semi-upload"><div class="semi-upload-drag-area-custom">AI参考图</div><input hidden class="semi-upload-hidden-input" type="file"></div>'+
          '<div class="upload-control semi-upload"><div class="semi-upload-drag-area-main-text">上传封面</div><input hidden class="semi-upload-hidden-input" type="file" accept="image/*"></div>'+
          '<canvas></canvas><button>完成</button>';
        document.body.appendChild(dialog);
        const canvas=dialog.querySelector('canvas'),button=dialog.querySelector('button');
        const input=dialog.querySelector('.upload-control input');
        canvas.width=wide?1200:900;canvas.height=wide?900:1200;
        button.disabled=true;
        input.onchange=async()=>{
          const bitmap=await createImageBitmap(input.files[0]);
          if(Math.abs(bitmap.width/bitmap.height-canvas.width/canvas.height)>.03)return;
          canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height);
          bitmap.close();audit.push(input.files[0].name);button.disabled=false;
        };
        button.onclick=()=>{
          audit.push('done-'+label);dialog.remove();source='https://preview.invalid/'+label+'-new.png';
        };
      };
    }
  });
  const args={file,title,desc,tags,thumbnailPortrait:cover,thumbnailLandscape:landscape,prepareOnly:true};
  await mount();
  const result=await runDouyin(page,args,()=>tab.waitForTimeout(12));
  const audit=await evaluate(()=>window.audit);
  assert.equal(result.ok,true,JSON.stringify({result,audit}));
  assert.equal(result.prepared_only,true);assert.equal(result.submitted,false);
  assert.equal(result.fields.title,title);assert.equal(result.fields.body_verified,true);
  assert.deepEqual(result.fields.tags,tags);
  assert.deepEqual(audit,[file,'reveal','title:'+title,...tags.map(t=>'#'+t),
    path.basename(cover),'done-竖',path.basename(landscape),'done-横']);
  assert.deepEqual(result.fields.cover.map(c=>[c.verified,c.sha256]),[cover,landscape].map(p=>
    [true,createHash('sha256').update(fs.readFileSync(p)).digest('hex')]));
  // A successful reveal command alone must never authorize input or retries.
  await mount();
  const stillHidden=await runDouyin({...page,revealEditor:()=>evaluate(()=>{
    window.audit.push('reveal');return true;
  })},args,async()=>{});
  assert.equal(stillHidden.err,'editor_not_visible');
  assert.equal(stillHidden.stage,'editor_visibility');
  assert.equal(stillHidden.submitted,false);
  assert.equal(stillHidden.confirmation_required,true);
  assert.deepEqual(await evaluate(()=>window.audit),[file,'reveal']);
  assert.equal(await evaluate(()=>document.querySelector('input[placeholder]').value),'');
  assert.equal(await evaluate(()=>document.querySelector('[contenteditable]').innerText),'');
  assert.equal(childProcess.execFile.mock.calls.length,0);
  console.log('PASS douyin-fields-browser (offline, synthetic video, prepare only)',JSON.stringify(audit));
} finally {
  mock.restoreAll();syncBuiltinESMExports();await browser.close();
}
