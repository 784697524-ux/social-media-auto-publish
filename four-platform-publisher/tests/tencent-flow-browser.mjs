import {replayReceipt} from './receipt-replay.mjs';
// Run: MC_PLAYWRIGHT=<local Playwright module> node tests/tencent-flow-browser.mjs
// Real bridge, disposable blank DOM. No OpenCLI daemon, account, network or platform writes.
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {runTencent} from '../runtime/uploader/opencli_backend/tencent_bridge.mjs';
import {coverPlan} from '../runtime/uploader/opencli_backend/tencent_covers.mjs';
import {buildEvaluateExpression} from '../vendor/opencli/dist/src/browser/utils.js';

const {chromium}=createRequire(import.meta.url)(process.env.MC_PLAYWRIGHT||'playwright');
const browser=await chromium.launch({headless:true,args:['--disable-background-networking']});
const dir=mkdtempSync(join(tmpdir(),'wx-flow-'));
try {
  const args={file:join(dir,'fake.mp4'),thumbnail:join(dir,'fake.png'),aiGenerated:true,
    title:'模拟上传测试内容',desc:'模拟情景，单据为剧情设定。',tags:['模拟','剧情'],duration:30};
  // Inert marker bytes, parsed only as file metadata and by the fixture.
  writeFileSync(args.file,Buffer.alloc(270000,42));
  const image=Buffer.alloc(24);
  image.write('89504e470d0a1a0a',0,'hex');image.write('IHDR',12);
  image.writeUInt32BE(1080,16);image.writeUInt32BE(1440,20);
  writeFileSync(args.thumbnail,image);
  const plan=coverPlan(args);
  const requests=[];
  const context=await browser.newContext({offline:true,serviceWorkers:'block'});
  await context.route('**/*',r=>{requests.push(r.request().url());return r.abort();});
  const tab=await context.newPage();
  await tab.exposeFunction('offlineSha',bytes=>[...createHash('sha256').update(Buffer.from(bytes)).digest()]);
  const evaluate=(fn,...params)=>{
    if(fn.toString().includes('document.visibilityState'))return true; // Never use OS foreground automation.
    return tab.evaluate(code=>{
      if(document.URL!=='about:blank')throw Error('No navigation allowed');
      const crypto={subtle:{digest:async(_algo,b)=>Uint8Array.from(await offlineSha([...new Uint8Array(b)])).buffer}};
      return Function('location','fetch','crypto','return ('+code+')')(window.fixtureLocation,window.fixtureList,crypto);
    },buildEvaluateExpression(fn,params));
  };
  const page={
    evaluate,evaluateOnce:evaluate,
    goto:async url=>{
      assert.equal(url,'https://channels.weixin.qq.com/platform/post/create');
      await tab.evaluate(()=>{window.fixtureLocation.pathname='/platform/post/create';window.openEditor();});
    },
    insertText:text=>tab.keyboard.insertText(text),
    pressKey:key=>tab.keyboard.press(key),
  };
  const delay=async()=>{};
  const poll=async(fn,label)=>{
    for(let n=0;n<10;n++){
      const value=await fn();
      if(value)return value;
    }
    throw Error('未验证通过 '+label);
  };
  const setup=kind=>tab.evaluate(({kind,args})=>{
    document.body.innerHTML='<wujie-app></wujie-app>';
    const root=window.root=document.querySelector('wujie-app').attachShadow({mode:'open'});
    root.innerHTML='<div class="finder-nickname">模拟账号</div>';
    window.fixtureLocation={href:'about:blank',origin:'https://channels.weixin.qq.com',pathname:'/platform/post/list'};
    const audit=window.audit={read:0,upload:0,portrait:0,ai:0,original:0,submit:0,confirm:0};
    const post={objectId:'wx-fixture',createTime:123,status:'审核中',
      desc:{media:[{videoPlayLen:30}],shortTitle:[{shortTitle:args.title}],description:args.desc+' #模拟 #剧情'}};
    let received=false;
    window.fixtureList=async(path,opt)=>{
      if(!path.startsWith('/cgi-bin/mmfinderassistant-bin/post/post_list?')||opt.method!=='POST'||
          JSON.parse(opt.body).currentPage!==1)throw Error('unexpected request');
      audit.read++;
      const list=[{objectId:'before',title:'原有视频'}];
      const legacy={objectId:'0',createTime:1652456800,desc:{media:[{videoPlayLen:91}],shortTitle:[{shortTitle:'旧活动拍摄纪实'}]}};
      if(kind==='empty')list.length=0;
      if(kind.startsWith('export-')){
        // Same duration as this draft, different episode. Both IDs are synthetic.
        list.push({...legacy,objectId:'export/'+'Ab_-9'.repeat(10),
          desc:{...legacy.desc,media:[{videoPlayLen:30}],description:'#早期 #门店'}});
        post.objectId='export/'+'AZ_-5'.repeat(10);
        if(kind==='export-duplicate')list.push(post);
      }
      if(['legacy-prepare','legacy-new','legacy-changed','legacy-vanished'].includes(kind)){
        if(kind==='legacy-changed'&&audit.read>1)legacy.desc.media[0].videoPlayLen=72;
        if(kind!=='legacy-vanished'||!received)list.push(legacy);
      }
      if(kind==='legacy-duplicate'||(kind==='legacy-late'&&audit.read>1))list.push({...post,objectId:'0'});
      if(kind==='legacy-body')list.push({...legacy,desc:{...legacy.desc,description:args.desc}});
      if(kind==='legacy-draft')list.push({...legacy,status:'草稿',desc:{...legacy.desc,media:[{videoPlayLen:30}]}});
      if(kind==='legacy-missing')list.push({objectId:'0',title:'只有短标题的历史稿'});
      if(kind==='legacy-gap')return {ok:true,json:async()=>({data:{totalCount:3,list:[...list,legacy],continueFlag:false}})};
      if(received&&kind==='legacy-receipt')post.objectId='0';
      if(kind==='duplicate' || (kind==='late-duplicate'&&audit.read>1) || received)list.push(post);
      if(received&&kind==='ambiguous')list.push({...post,objectId:'another'});
      if(received&&kind==='rejected')post.status='审核未通过';
      if(received&&kind==='wrong-duration')post.desc.media[0].videoPlayLen=90;
      if(received&&kind==='other-account')root.querySelector('.finder-nickname').innerText='另一个账号';
      return {ok:true,json:async()=>({data:{totalCount:list.length,list,continueFlag:false}})};
    };
    window.openEditor=()=>{
      const div=document.createElement('div');
      div.innerHTML='<input hidden type="file" accept="video/*" id="video">'+
        '<div class="form-item"><input placeholder="短标题"></div>'+
        '<div class="form-item"><div class="input-editor" contenteditable="true" style="height:60px;width:400px"></div></div>'+
        '<div class="media-status-content"></div><div class="vertical-cover-wrap">个人主页卡片 3:4</div>'+
        '<div class="form-item"><span>视频标注</span><button id="ai">选择视频标注</button></div>'+
        '<label><input id="original" type="checkbox">声明原创</label><button id="publish">发表</button>';
      root.append(div);
      const one=s=>root.querySelector(s);
      const ed=one('.input-editor'),ai=one('#ai'),box=one('#original'),cover=one('.vertical-cover-wrap');
      if(kind==='draft')one('[placeholder]').value='原有草稿';
      one('#video').onchange=e=>{
        if(e.target.files[0].size!==270000)throw Error('bad fake upload bytes');
        audit.upload++;
        const status=one('.media-status-content');
        if(kind!=='missing-proof')status.innerText=kind==='upload-fail'?'视频上传失败':'视频上传完成';
        if(kind==='stalled')status.innerHTML='<div style="height:12px" role="progressbar" aria-valuenow="39"></div>';
      };
      ed.onkeydown=e=>{
        if(e.code!=='Space'||kind==='plain-tags')return;
        e.preventDefault();
        const last=ed.lastChild;
        if(last?.nodeType!==3)return;
        const match=last.data.match(/#([\p{L}\p{N}]+)$/u);
        if(!match)return;
        last.data=last.data.slice(0,-match[0].length);
        const chip=document.createElement('span');
        chip.dataset.topic=match[1];chip.contentEditable='false';chip.textContent=match[0];
        ed.append(chip,document.createTextNode(' '));
        const range=document.createRange();range.selectNodeContents(ed);range.collapse(false);
        getSelection().removeAllRanges();getSelection().addRange(range);
      };
      cover.onclick=()=>{
        const dialog=document.createElement('div');
        dialog.className='weui-desktop-dialog';
        dialog.innerHTML='编辑个人主页卡片<div class="single-cover-uploader-wrap"><input type="file" accept="image/png"></div><button disabled>确认</button>';
        const save=dialog.querySelector('button');
        dialog.querySelector('input').onchange=e=>{
          if(e.target.files[0].size!==24)throw Error('bad fake cover');
          audit.portrait++;
          save.disabled=false;
        };
        save.onclick=()=>{
          dialog.remove();
          cover.innerHTML=kind==='wrong-cover'?'<canvas width="4" height="3"></canvas>':'<canvas width="3" height="4"></canvas>';
        };
        root.append(dialog);
      };
      if(kind==='offer')ai.previousElementSibling.innerHTML='视频<span>标注</span><i></i>：';
      if(kind==='preselected-original')box.checked=true;
      box.onchange=()=>audit.original++;
      if(kind==='missing-ai')ai.remove();
      ai.onclick=()=>{
        const menu=document.createElement('div');
        menu.setAttribute('role','listbox');
        menu.innerHTML='<div role="option">含AI生成内容</div>';
        menu.firstChild.onclick=()=>{
          if(kind==='offer')ai.innerHTML='<span>含AI生成内容</span><i></i>';
          else ai.textContent='含AI生成内容';
          audit.ai++;menu.remove();
          if(kind==='cover-reset')cover.innerHTML='';
        };
        ai.parentNode.append(menu);
      };
      one('#publish').click=()=>{
        audit.submit++;
        if(['offer','terms','reset-ai','reset-original','mystery'].includes(kind)){
          const modal=document.createElement('div');
          modal.className='weui-desktop-dialog';
          modal.innerHTML='声明原创的视频有机会获得广告分成'+(kind==='terms'?'原创声明须知':'')+
            '<button>声明原创</button><button id="direct">直接发表</button>';
          if(kind==='mystery')modal.innerHTML='需补充材料<button id="direct">继续发表</button>';
          if(kind==='reset-ai')ai.textContent='选择视频标注';
          if(kind==='reset-original')box.checked=true;
          modal.querySelector('#direct').click=()=>{audit.confirm++;received=true;modal.remove();};
          root.append(modal);
        } else if(kind!=='no-receipt')received=true;
        if(kind==='lost-ack')throw Error('lost one-shot acknowledgment');
      };
    };
  },{kind,args});

  const scenarios={
    ready:'ready',received:'received',offer:'received','lost-ack':'received',
    'export-prepare':'ready','export-new':'received','export-duplicate':'dedup',
    empty:'ready','legacy-prepare':'ready','legacy-new':'received',
    'legacy-duplicate':'dedup','legacy-body':'dedup','legacy-draft':'dedup',
    'legacy-missing':'dedup','legacy-gap':'dedup','legacy-late':'dedup_before_submit',
    'legacy-changed':'dedup_before_submit','legacy-receipt':'receipt','legacy-vanished':'receipt',
    draft:'upload',duplicate:'dedup','late-duplicate':'dedup_before_submit',
    'upload-fail':'upload','missing-proof':'processing',stalled:'processing',
    'wrong-cover':'cover','cover-reset':'verify_fields','plain-tags':'verify_fields',
    'missing-ai':'ai_declaration','preselected-original':'ai_declaration',
    terms:'confirmation_required','reset-ai':'confirmation_required','reset-original':'confirmation_required',
    mystery:'confirmation_required','no-receipt':'receipt',ambiguous:'receipt',
    rejected:'receipt','wrong-duration':'receipt','other-account':'receipt',
  };
  for(const [kind,stage] of Object.entries(scenarios)){
    await setup(kind);
    const phases=[];
    const result=await runTencent(page,{...args,prepareOnly:stage==='ready'||stage==='dedup'},plan,
      {step:s=>phases.push(s)},{poll,delay});
    const stats=await tab.evaluate(()=>window.audit);
    const msg=JSON.stringify({kind,stats,phases,result});
    assert.equal(result.stage,stage,msg);
    assert.equal(result.ok,['ready','received'].includes(stage),msg);
    assert.equal(!!result.accepted,stage==='received',msg);
    assert.equal(result.submitted,stage==='received'?true:['receipt','confirmation_required'].includes(stage)?null:false,msg);
    assert.equal(stats.submit,['receipt','confirmation_required','received'].includes(stage)?1:0,msg);
    assert.equal(stats.confirm,kind==='offer'?1:0,msg);
    assert.equal(stats.original,0,msg);
    assert.equal(stats.upload,kind==='draft'||stage==='dedup'?0:1,msg);
    if(stage==='dedup'){
      assert.deepEqual(phases,['dedup'],msg);
      assert.equal(await tab.evaluate(()=>window.fixtureLocation.pathname),'/platform/post/list',msg);
      assert.equal(stats.ai,0,msg);
      assert.match(result.detail,/未上传，未提交.*视频管理.*草稿箱/);
      assert.equal(result.dedup_checks[0].outcome,['legacy-missing','legacy-gap'].includes(kind)?'incomplete':'candidate',msg);
      assert.ok(!result.candidate_work_ids?.includes('0'));
    }
    if(stage==='dedup_before_submit'){
      assert.match(result.detail,/已上传，未提交/);
      assert.equal(result.dedup_checks.length,2,msg);
      assert.equal(result.dedup_checks[1].outcome,kind==='legacy-changed'?'incomplete':'candidate',msg);
    }
    if(kind.startsWith('export-')){
      assert.equal(result.dedup_checks[0].excluded,0,msg);
      if(kind==='export-duplicate'){
        assert.deepEqual(result.candidate_work_ids,['export/'+'AZ_-5'.repeat(10)],msg);
      } else {
        assert.equal(result.dedup_checks[0].checked,2,msg);
      }
      await replayReceipt('tencent',result,stage==='ready'?'prepared':stage==='dedup'?'candidate':'received');
    }
    if(kind==='legacy-prepare'||kind==='legacy-new'){
      assert.deepEqual(result.dedup_checks[0],{stage:'dedup',outcome:'clear',pages:1,checked:2,excluded:1});
      assert.equal(msg.includes('旧活动拍摄纪实'),false);
    }
    if(kind==='legacy-receipt'||kind==='legacy-vanished'){
      assert.equal(result.err,'submission_uncertain',msg);
      assert.equal(result.object_id,undefined,msg);
    }
    assert.equal(result.upload_attempted,stats.upload===1,msg);
    assert.equal(result.ai_attempted,phases.includes('ai_declaration'),msg);
    if(kind==='draft')assert.equal(await tab.evaluate(()=>root.querySelector('[placeholder]').value),'原有草稿');
    if(kind==='legacy-duplicate')await replayReceipt('tencent',result,'candidate');
    if(kind==='legacy-missing')await replayReceipt('tencent',result,'confirmation_required');
    if(kind==='legacy-receipt')await replayReceipt('tencent',result,'uncertain');
    if(kind==='ready'||kind==='received')await replayReceipt('tencent',result,kind==='ready'?'prepared':'received');
    if(result.ok){
      assert.equal(stats.portrait,1,msg);assert.equal(stats.ai,1,msg);
      assert.equal(result.fields.upload_verified,true,msg);
      assert.equal(result.fields.covers[0].preview_verified,true,msg);
      assert.equal(result.fields.verified_account,'模拟账号',msg);
      assert.equal(result.fields.title,args.title,msg);
      assert.deepEqual(result.fields.topics,args.tags,msg);
      assert.equal(result.fields.ai_declared,true,msg);
      assert.equal(result.fields.ai_label,'含AI生成内容',msg);
      if(stage==='ready')assert.equal(result.prepared_only,true,msg);
      else{
        assert.equal(result.verified_in_list,true,msg);
        assert.equal(result.platform_status,'审核中',msg);
        assert.equal(result.object_id,kind==='export-new'?'export/'+'AZ_-5'.repeat(10):'wx-fixture',msg);
        if(kind==='export-new')assert.equal(result.url,'https://channels.weixin.qq.com/platform/post/export%2F'+'AZ_-5'.repeat(10));
        assert.equal(result.published,undefined,msg);
      }
    }
    assert.equal(tab.url(),'about:blank');
    console.log('PASS',kind,stage);
  }
  assert.deepEqual(requests,[]);
  console.log('PASS',Object.keys(scenarios).length,'isolated Tencent bridge flows, zero external requests');
} finally {
  await browser.close();
  rmSync(dir,{recursive:true,force:true});
}
