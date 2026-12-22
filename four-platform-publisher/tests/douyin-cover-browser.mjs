// Run like original-browser.mjs with MC_PLAYWRIGHT pointing to the local package.
// Temporary profile, offline blank tab, no media files, account or website.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {mock} from 'node:test';
import fs from 'node:fs';
import {setDouyinCovers} from '../runtime/uploader/opencli_backend/media_fields.mjs';
import {runDouyin} from '../runtime/uploader/opencli_backend/douyin_bridge.mjs';

const {chromium}=createRequire(import.meta.url)(process.env.MC_PLAYWRIGHT||'playwright');
const browser=await chromium.launch({headless:true,args:['--disable-background-networking']});
try {
  const ctx=await browser.newContext({offline:true,serviceWorkers:'block'});
  await ctx.route('**/*',route=>route.abort());
  const tab=await ctx.newPage();
  assert.equal(tab.url(),'about:blank');
  // about:blank may lack WebCrypto. Use a local hash over the actual received bytes.
  await tab.exposeFunction('offlineSha',bytes=>Array.from(createHash('sha256').update(Buffer.from(bytes)).digest()));
  const images=await tab.evaluate(()=>{
    if (!crypto.subtle) Object.defineProperty(crypto,'subtle',{value:{
      digest:async(alg,buf)=>new Uint8Array(await window.offlineSha(Array.from(new Uint8Array(buf)))).buffer
    }});
    return [[900,1200,'red'],[1200,900,'blue']].map(([w,h,color])=>{
      const c=document.createElement('canvas'); c.width=w; c.height=h;
      const p=c.getContext('2d'); p.fillStyle=color; p.fillRect(0,0,w,h);
      return c.toDataURL().split(',')[1];
    });
  });
  const portrait='portrait-test.png',landscape='landscape-test.png';
  const assets=new Map([[portrait,Buffer.from(images[0],'base64')],[landscape,Buffer.from(images[1],'base64')]]);
  const read=fs.readFileSync;
  mock.method(fs,'readFileSync',(file,...args)=>assets.get(file)??read(file,...args));

  const evaluate=(fn,arg)=>tab.evaluate(fn,arg);
  const page={evaluate,evaluateOnce:fn=>tab.evaluate(fn),click:selector=>tab.click(selector,{timeout:1500})};
  const wait=ms=>tab.evaluate(ms=>window.tick(ms),ms);
  const setup=kind=>tab.evaluate(kind=>{
    document.body.innerHTML=`
      <style>
        button{width:100px;height:32px} img{width:100px;height:75px}
        [role=dialog]{position:fixed;left:15px;top:5px;background:white;padding:8px}
        canvas{display:block;width:300px;height:215px}
        .shield{position:fixed;inset:0;z-index:9;background:#fff}
      </style>
      <input placeholder="填写作品标题"><button id=submit>发布</button>
      <div class=coverControl-a>竖封面<img><button class=filter-a>选择竖图</button></div>
      <div class=coverControl-b>横封面<img><button class=filter-b>选择横图</button></div>`;
    const audit=window.audit=[];
    document.querySelector('#submit').onclick=()=>audit.push('unexpected-publish');
    window.tick=()=>{};
    for(const entry of document.querySelectorAll('[class*=coverControl]')) {
      const wide=entry.textContent.includes('横封面');
      const label=wide?'横':'竖',ratio=wide?'4:3':'3:4';
      const picture=entry.querySelector('img');
      let source='https://preview.invalid/'+label+'-old.png';
      // Synthetic image attributes only, no network requests.
      Object.defineProperties(picture,{
        complete:{value:true},naturalWidth:{value:wide&&kind!=='mirrored'?1440:1078},naturalHeight:{value:wide&&kind!=='mirrored'?1079:1440},
        currentSrc:{get:()=>source},src:{get:()=>source},
      });
      entry.querySelector('button').onclick=()=>{
        audit.push('open-'+label);
        const dialog=document.createElement('div'); dialog.setAttribute('role','dialog');
        dialog.innerHTML='<h3>设置 '+label+' 封面</h3><div>'+label+'封面预览（'+ratio+'）</div>'+
          '<div class="semi-upload"><div class="semi-upload-drag-area-custom">AI参考图</div><input hidden class="semi-upload-hidden-input" type="file"></div>'+
          '<div class="upload-control semi-upload"><div class="semi-upload-drag-area-main-text">上传封面</div><input hidden class="semi-upload-hidden-input" type="file" accept="image/*"></div>'+
          '<canvas></canvas><div class="state"></div><button>完成</button>';
        document.body.appendChild(dialog);
        if (kind==='wrong-editor') {
          dialog.querySelector('h3').textContent='设置竖封面';
          dialog.querySelector('div').textContent='竖封面预览（3:4）';
        }
        dialog.querySelector('input').onchange=()=>audit.push('unexpected-reference-upload');
        const button=dialog.querySelector('button'), input=dialog.querySelector('.upload-control input');
        const status=dialog.querySelector('.state'), canvas=dialog.querySelector('canvas');
        canvas.width=wide?1200:900; canvas.height=wide?900:1200;
        const paint=color=>{
          const p=canvas.getContext('2d'); p.fillStyle=color; p.fillRect(0,0,canvas.width,canvas.height);
        };
        paint('grey');
        if(kind==='new-canvas')canvas.remove();
        let elapsed=0,ready=false,saving=false,attempts=0;
        input.onchange=()=>{
          audit.push('upload-'+input.files[0].name);
          status.textContent='图片加载中'; dialog.setAttribute('aria-busy','true');
          window.tick=ms=>{
            elapsed+=ms;
            if (!ready && elapsed>=1500) {
              ready=true; dialog.removeAttribute('aria-busy'); status.textContent='';
              if (!canvas.isConnected) dialog.insertBefore(canvas,status);
              if(kind!=='unchanged-canvas')paint(wide?'blue':'red');
              if(kind==='disabled')button.className='semi-button-disabled';
              if(kind==='blocked') {
                const mask=document.createElement('div'); mask.className='shield';
                mask.onclick=()=>audit.push('unexpected-overlay'); document.body.appendChild(mask);
              }
              if(kind==='error') {
                status.textContent='图片上传失败';
                const error=document.createElement('div');error.setAttribute('role','dialog');
                error.innerHTML='上传失败，请重试<button>完成</button><button>发布</button>';
                error.onclick=()=>audit.push('unexpected-error-dialog');document.body.appendChild(error);
              }
            }
            if(kind==='busy-then-idle' && saving && attempts===1 && elapsed>=3000) {
              saving=false; button.disabled=false;status.textContent='';elapsed=0;
            }
            if(saving && elapsed>=3000) {
              audit.push('closed-'+label); dialog.remove(); saving=false; elapsed=0;
              window.tick=ms=>{
                elapsed+=ms;
                if (elapsed>=750 && !(wide && kind==='stale')) source='https://preview.invalid/'+label+'-new.png';
              };
            }
          };
        };
        button.onclick=()=>{
          if (!ready || saving || ['blocked','error','disabled','unchanged-canvas'].includes(kind)) {
            audit.push('unexpected-completion'); return;
          }
          audit.push('done-'+label);
          if(kind==='never-closes')return;
          if(kind==='busy-then-idle' && ++attempts===2 && elapsed<6000)audit.push('unexpected-early-retry');
          if(kind==='no-response') {
            if(++attempts===1){elapsed=0;return;}
            if(elapsed<6000)audit.push('unexpected-early-retry');
          }
          saving=true; elapsed=0; button.disabled=true; status.textContent='保存中';
        };
      };
    }
  },kind);

  const failures={blocked:/遮挡/,error:/失败|弹窗/,disabled:/处理|保存|按钮/,'unchanged-canvas':/画布/};
  for(const kind of ['pair','new-canvas','no-response',...Object.keys(failures),'stale','wrong-editor','never-closes','busy-then-idle','mirrored']) {
    await setup(kind);
    const pair=kind==='pair'||kind==='stale';
    const args={thumbnailLandscape:landscape,...(pair?{thumbnailPortrait:portrait}:{})};
    const run=()=>setDouyinCovers(page,args,wait);
    if(kind==='mirrored'){
      await assert.rejects(run,/预览/);
      assert.deepEqual(await tab.evaluate(()=>window.audit),['open-横','upload-'+landscape,'done-横','closed-横']);
    } else if (kind==='wrong-editor') {
      await assert.rejects(run,/对应弹窗/);
      assert.deepEqual(await tab.evaluate(()=>window.audit),['open-横']);
    } else if (kind==='never-closes') {
      await assert.rejects(run,/已点完成 2 次/);
      assert.deepEqual(await tab.evaluate(()=>window.audit),['open-横','upload-'+landscape,'done-横','done-横']);
    } else if (failures[kind]) {
      await assert.rejects(run,failures[kind]);
      assert.deepEqual(await tab.evaluate(()=>window.audit),['open-横','upload-'+landscape],kind);
    } else if (kind==='stale') {
      await assert.rejects(run,e=>{
        assert.match(e.message,/预览/);
        assert.equal(e.label,'横封面');
        assert.deepEqual(e.covers.map(r=>[r.label,r.verified]),[['竖封面',true]]);
        return true;
      });
      assert.deepEqual(await tab.evaluate(()=>window.audit),[
        'open-竖','upload-'+portrait,'done-竖','closed-竖',
        'open-横','upload-'+landscape,'done-横','closed-横',
      ]);
    } else {
      const receipts=await run();
      const labels=pair?['竖','横']:['横'];
      assert.deepEqual(receipts.map(r=>r.label),labels.map(x=>x+'封面'));
      const expected=[];
      for (const [i,label] of labels.entries()) {
        const name=label==='横'?landscape:portrait;
        const receipt=receipts[i];
        assert.equal(receipt.verified,true);
        assert.equal(receipt.confirm_attempts,['no-response','busy-then-idle'].includes(kind)?2:1);
        assert.equal(receipt.sha256,createHash('sha256').update(assets.get(name)).digest('hex'));
        assert.equal(receipt.preview,'https://preview.invalid/'+label+'-new.png');
        expected.push('open-'+label,'upload-'+name,'done-'+label);
        if (['no-response','busy-then-idle'].includes(kind))expected.push('done-'+label);
        expected.push('closed-'+label);
      }
      assert.deepEqual(await tab.evaluate(()=>window.audit),expected,kind);
    }
    assert.equal(tab.url(),'about:blank');
    console.log('PASS douyin cover',kind);
  }
  await setup('pair');
  const preparePair=()=>runDouyin(page,{
    title:'横竖封面测试',tags:[],resume:true,prepareOnly:true,thumbnailPortrait:portrait,
    thumbnailLandscape:landscape,location:{name:'测试门店'},
  },wait,{
    foreground:async()=>{},fillDouyin:async()=>({body_verified:true}),verifyDouyinText:async()=>true,
    attachLocation:async()=>{
      await tab.evaluate(()=>window.audit.push('location'));
      return {ok:true,name:'测试门店',verified:true};
    },
  });
  const prepared=await preparePair();
  assert.equal(prepared.prepared_only,true,JSON.stringify(prepared));
  assert.equal(prepared.submitted,false);
  assert.equal(prepared.fields.cover.length,2);
  assert.equal(prepared.location.verified,true);
  assert.deepEqual(await tab.evaluate(()=>window.audit),[
    'open-竖','upload-'+portrait,'done-竖','closed-竖',
    'open-横','upload-'+landscape,'done-横','closed-横','location']);
  console.log('PASS douyin cover pair → location → prepare only');

  // One dialog, two editable aspects and an unrelated AI panel that never
  // finishes generating. Only the final confirmation updates the outer form.
  for (const kind of ['joint','switch-failed','horizontal-error','stale-竖','stale-横']) {
    await setup('pair');
    await tab.evaluate(kind=>{
      const audit=window.audit;
      const [first,second]=document.querySelectorAll('[class*=coverControl]');
      const source={竖:'old',横:'old'};
      for (const [entry,label] of [[first,'竖'],[second,'横']]) {
        const picture=document.createElement('img');
        entry.querySelector('img').replaceWith(picture);
        const preview=()=>'https://preview.invalid/'+label+'-'+source[label]+'.png';
        Object.defineProperties(picture,{
          complete:{value:true},naturalWidth:{value:label==='横'?1200:900},
          naturalHeight:{value:label==='横'?900:1200},currentSrc:{get:preview},src:{get:preview},
        });
      }
      second.querySelector('button').onclick=()=>audit.push('unexpected-reopen');
      first.querySelector('button').onclick=()=>{
        audit.push('open-pair');
        const d=document.createElement('div'); d.setAttribute('role','dialog');
        d.innerHTML=`
          <aside class="ai-cover-panel" style="float:left;width:155px">
            <strong>AI 封面</strong><div class="semi-spin-spinning" aria-busy="true">生成中</div>
            <div class="semi-upload"><div class="semi-upload-drag-area-custom">参考图</div>
              <input hidden class="semi-upload-hidden-input" type="file"></div>
          </aside>
          <section style="margin-left:160px"></section>`;
        document.body.appendChild(d);
        d.querySelector('input').onchange=()=>audit.push('unexpected-reference-upload');
        const main=d.querySelector('section');
        const show=label=>{
          const wide=label==='横';
          main.innerHTML=`
            <h3>设置 ${label} 封面</h3><div>${label}封面预览（${wide?'4:3':'3:4'}）</div>
            <div class="semi-upload upload-control">
              <div class="semi-upload-drag-area-main-text">上传封面</div>
              <input hidden type="file" class="semi-upload-hidden-input" accept="image/*">
            </div>
            <canvas width="${wide?1200:900}" height="${wide?900:1200}"></canvas>
            <div class="status"></div>
            <footer><button>设置${wide?'竖':'横'}封面</button><button>完成</button></footer>`;
          const input=main.querySelector('input'), canvas=main.querySelector('canvas');
          const [change,done]=main.querySelectorAll('button'), status=main.querySelector('.status');
          const paint=color=>{
            const ctx=canvas.getContext('2d');ctx.fillStyle=color;ctx.fillRect(0,0,canvas.width,canvas.height);
          };
          paint('grey');
          let ready=false;
          input.onchange=()=>{
            audit.push('upload-'+input.files[0].name);
            status.textContent='图片加载中'; status.setAttribute('aria-busy','true');
            let elapsed=0;
            window.tick=ms=>{
              if((elapsed+=ms)<1500 || ready)return;
              if(wide && kind==='horizontal-error'){status.textContent='图片上传失败';return;}
              paint(wide?'blue':'red');
              // The main upload can still be busy after the pixels change.
              // A persistent spinner in the separate AI panel must not hide that.
              if(elapsed<4000)return;
              status.textContent='';status.removeAttribute('aria-busy');ready=true;
            };
          };
          change.onclick=()=>{
            if(!ready||wide){audit.push('unexpected-switch');return;}
            audit.push('switch');change.disabled=true;
            if(kind==='switch-failed')return;
            let elapsed=0;
            window.tick=ms=>{
              if((elapsed+=ms)<750)return;
              window.tick=()=>{};show('横');
            };
          };
          done.onclick=()=>{
            if(!ready||!wide){audit.push('unexpected-completion');return;}
            audit.push('done-pair');done.disabled=true;status.textContent='保存中';
            let elapsed=0;
            window.tick=ms=>{
              elapsed+=ms;
              if(elapsed>=2000 && d.isConnected){d.remove();audit.push('closed-pair');}
              for(const key of ['竖','横']) {
                if(elapsed<(key==='竖'?2750:4250) || kind==='stale-'+key || source[key]==='new')continue;
                source[key]='new';audit.push('preview-'+key);
              }
            };
          };
        };
        show('竖');
      };
    },kind);
    const result=await preparePair();
    const seen=await tab.evaluate(()=>window.audit);
    const expected=['open-pair','upload-'+portrait,'switch'];
    if(kind!=='switch-failed')expected.push('upload-'+landscape);
    if(kind==='joint'||kind.startsWith('stale-')){
      expected.push('done-pair','closed-pair');
      for(const label of ['竖','横'])if(kind!=='stale-'+label)expected.push('preview-'+label);
    }
    assert.equal(result.submitted,false);
    if(kind==='joint'){
      assert.equal(result.prepared_only,true,JSON.stringify({result,seen}));
      assert.equal(result.location.verified,true);
      assert.deepEqual(result.fields.cover.map(r=>[r.label,r.verified,r.preview]),[
        ['竖封面',true,'https://preview.invalid/竖-new.png'],['横封面',true,'https://preview.invalid/横-new.png']]);
      expected.push('location');
    }else{
      assert.equal(result.ok,false);
      assert.equal(result.err,'cover_unverified');
      assert.ok(!result.prepared_only);
    }
    assert.deepEqual(seen,expected,kind+' '+JSON.stringify(result));
    assert.equal(tab.url(),'about:blank');
    console.log('PASS douyin cover',kind);
  }
} finally {
  mock.restoreAll();
  await browser.close();
}
