import {transferKuaishou} from './kuaishou_input.mjs';
import {ensureAi, verifyAi, guardedAiSubmit, AI_BLOCKED, aiIssue} from './ai_declaration.mjs';
import {SideBridge} from './adjacent_tab.mjs';
import { foreground } from './foreground.mjs';
import { validateFields, fillKuaishou, checkKuaishouText, setKuaishouCover, installSubmissionWitness, readSubmissionWitness, removeSubmissionWitness } from './media_fields.mjs';
/**
 * 快手发布桥接：通过 opencli 复用已登录 Chrome，完成上传+发布+回读链接。
 * 用法: node kuaishou_bridge.mjs <参数JSON文件>
 * 输出: 最后一行打印 RESULT:{...}
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadOpencli } from './opencli_loader.mjs';
import { resolveContextId } from './opencli_profile.mjs';

const PUBLISH_URL = 'https://cp.kuaishou.com/article/publish/video';
const out = (o) => console.log('RESULT:' + JSON.stringify(o));

function identityPrompt() {
  return [...document.querySelectorAll('iframe[src*="/pc/identity/qrcode"]')].some(el => {
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && getComputedStyle(el).visibility !== 'hidden';
  });
}

function identityResult(clicked, fields) {
  return {ok:false, err:clicked ? 'submission_uncertain' : 'identity_verification_required',
    submitted:clicked ? null : false, identity_required:true, fields,
    detail:clicked ? '快手要求本人验证。发布结果待核对，请先查看作品管理，勿重投。' :
      '快手要求本人在快手 App 完成身份验证，尚未点击发布。'};
}

export const uploadFile=transferKuaishou;

async function main() {
  const { setDaemonCommandTimeoutSeconds } = await loadOpencli();
  setDaemonCommandTimeoutSeconds(1800);
  const args = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  validateFields(args);
  const session = args.session || 'sau-kuaishou';
  const contextId = resolveContextId(args.contextId);

  const bridge = new SideBridge();
  let connected=false;
  try {
    const page = await bridge.connect({session,contextId,idleTimeout:1800000},PUBLISH_URL,{resume:args.resume,keep:args.prepareOnly});
    connected=true;
    const result = await runKuaishou(page, args);
    out(result);
    if (!result.ok) process.exitCode = 1;
  } catch (e) {
    out({receipt_version:2,ok:false, err:connected?'submission_uncertain':'connection_failed',stage:connected?'receipt':'connect',
      upload_attempted:connected||!!args.resume,ai_attempted:false,submitted:connected ? null : false, detail:String(e.message).slice(0,180)});
    process.exitCode=1;
  } finally {
    await bridge.close().catch(() => {});
  }
}

export async function runKuaishou(page, args, wait = ms => new Promise(resolve => setTimeout(resolve, ms))) {
  let stage='open',attempted=!!args.resume,aiAttempted=false,clicked=false,witness;
  let fields;
  const start=Date.now(),trace=[];
  const enter=name=>{
    stage=name;
    if(name==='upload')attempted=true;
    if(name==='ai_declaration'&&args.aiGenerated===true)aiAttempted=true;
    trace.push({stage,ms:Date.now()-start});
  };
  const finish=result=>({receipt_version:2,stage,upload_attempted:attempted,ai_attempted:aiAttempted,trace,...result});
  const stop=(err,detail,more={})=>finish({ok:false,err,detail,submitted:false,fields,...more});
  const identity=()=>finish(identityResult(clicked,fields));
  const context={title:args.title,desc:args.desc,tags:args.tags};
  const inspect=(action=false)=>{
    if(location.origin!=='https://cp.kuaishou.com')throw Error('页面已离开快手');
    const visible=el=>el.getBoundingClientRect().height>0&&getComputedStyle(el).visibility!=='hidden';
    const buttons=[...document.querySelectorAll('button,[role=button],[class*="button-primary"]')]
      .filter(el=>visible(el)&&['发布','立即发布'].includes(el.innerText?.trim()));
    const btn=buttons.length===1?buttons[0]:null;
    const texts=[...document.querySelectorAll('span,div,p')].filter(el=>!el.children.length&&visible(el)&&!el.closest('[contenteditable]')).map(el=>el.innerText?.trim()||'');
    const failed=texts.some(t=>/^(?:视频)?(?:上传|转码|处理)失败/.test(t));
    const uploading=texts.some(t=>/^(?:正在上传(?:视频)?|(?:视频)?上传(?:视频)?中|正在转码|转码中)(?:\s*[:：]?\s*\d+(?:\.\d+)?%)?[\s.…]*$/.test(t))||
      [...document.querySelectorAll('[role=progressbar]')].some(e=>visible(e)&&Number(e.getAttribute('aria-valuenow'))<Number(e.getAttribute('aria-valuemax')||100));
    const complete=texts.some(t=>/^(?:视频)?(?:上传成功|上传完成|转码完成|重新上传|更换视频|替换视频)(?:[！!]|\s+100%)?$/.test(t))||
      [...document.querySelectorAll('video')].some(v=>visible(v)&&v.readyState>0&&Number.isFinite(v.duration)&&v.duration>0);
    const editor=[...document.querySelectorAll('#work-description-edit')].filter(visible).length===1;
    const blocked=[...document.querySelectorAll('.ant-modal,[role=dialog],iframe[src*="/pc/identity/qrcode"]')].some(visible);
    const ready=editor&&!blocked&&!failed&&!uploading&&!!btn&&!btn.disabled&&btn.getAttribute('aria-disabled')!=='true'&&!/disabled/i.test(btn.className);
    if(action&&ready){
      const s=window.__sauWitness;
      if(s?.key!==action||s.armed||s.started||s.responses.length)return false;
      s.armed=true;
      btn.click();
    }
    return action?ready:{ready,complete,failed,uploading,editor,blocked};
  };
  const review=()=>page.evaluate(checkKuaishouText,{...context,cover:fields.cover});
  try {
    enter('open');
    validateFields(args);
    if(typeof page.evaluateOnce!=='function')throw Error('未提供单次写入能力');
    await foreground(page);
    if(await page.evaluate(identityPrompt))return identity();
    if(await page.evaluate(()=>document.body.innerText.includes('立即登录')))return stop('not_logged_in','请在快手原页核对登录。');
    if(!args.resume)await uploadFile(page,args.file,{stage:enter,wait});
    enter('processing');
    let stable=0,completionSeen=false;
    for(let i=0;i<480;i++){
      if(await page.evaluate(identityPrompt))return identity();
      const state=await page.evaluate(inspect);
      if(state.failed)return stop('video_upload_failed','上传或转码失败，请核对快手原页面。');
      // The submit button may require a non-empty caption. Check it again after filling.
      if(state.uploading)completionSeen=false;
      else if(state.complete)completionSeen=true;
      stable=completionSeen&&state.editor&&!state.uploading&&!state.blocked?stable+1:0;
      if(stable===2)break;
      await wait(1000);
    }
    if(stable<2)return stop('composer_timeout','未确认上传完成和编辑器就绪，请核对原页面。');
    enter('fields');
    if(args.resume){
      if(!await page.evaluate(checkKuaishouText,context))return stop('resume_mismatch','原稿内容不匹配，未修改。');
      if(args.thumbnail)return stop('cover_unverified','旧稿封面无法证明与本地图片一致，保留原稿，请在原页核对。');
      fields={...context};
    }else fields=await fillKuaishou(page,args);
    fields.video_ready=true;
    enter('cover');
    fields.cover=await setKuaishouCover(page,args.thumbnail);
    if(await page.evaluate(identityPrompt))return identity();
    enter('ai_declaration');
    const issue=await ensureAi(page,'kuaishou',args,fields,wait);
    if(issue)return finish(issue);
    enter('verify');
    let ready=0;
    for(let i=0;i<60;i++){
      if(await page.evaluate(identityPrompt))return identity();
      const state=await page.evaluate(inspect);
      if(state.failed)return stop('video_upload_failed','快手显示处理失败，未点发布。');
      ready=state.ready?ready+1:0;
      if(ready===2)break;
      await wait(500);
    }
    if(ready!==2)return stop('publish_button_unavailable','处理未结束或未找到唯一可用的发布按钮，请核对原页面。');
    if(!await review())return stop('fields_changed','标题、正文、话题或封面已变化，未提交。');
    const changed=await verifyAi(page,'kuaishou',args,fields);
    if(changed)return finish(changed);
    if(args.prepareOnly)return finish({ok:true,stage:'ready',prepared_only:true,submitted:false,accepted:false,fields});
    await foreground(page);
    witness=await installSubmissionWitness(page);
    const click='('+checkKuaishouText.toString()+')('+JSON.stringify({...context,cover:fields.cover})+') && ('+inspect.toString()+')('+JSON.stringify(witness)+')';
    enter('submit');
    clicked=true;
    const sent=args.aiGenerated===true
      ?await guardedAiSubmit(page,'kuaishou',args,click)
      :await page.evaluateOnce(click);
    if(sent===AI_BLOCKED)return finish(aiIssue(fields));
    if(sent===false)return stop('publish_failed','发布前表单变化，未触发提交。');
    if(sent!==true)throw Error('发布点击未返回明确结果');
    enter('receipt');
    let confirmed=false,response;
    const confirm=key=>{
      const visible=e=>e.getBoundingClientRect().height>0&&getComputedStyle(e).visibility!=='hidden';
      const s=window.__sauWitness;
      if(location.origin!=='https://cp.kuaishou.com'||s?.key!==key||s.started||s.responses.length||!s.armed)return false;
      if([...document.querySelectorAll('iframe[src*="/pc/identity/qrcode"]')].some(visible))return false;
      const dialogs=[...document.querySelectorAll('.ant-modal-confirm-centered')].filter(visible);
      if(!dialogs.length)return false;
      if(dialogs.length!==1||!/确认发布|确定发布|立即发布/.test(dialogs[0].innerText)||
         /原创|声明|协议|授权|同意|条款|扫码|实名|验证/.test(dialogs[0].innerText))return 'manual';
      const buttons=[...dialogs[0].querySelectorAll('button.ant-btn-primary:not(:disabled):not([aria-disabled=true])')].filter(visible);
      if(buttons.length!==1||!['确认','确定','发布','确认发布','立即发布'].includes(buttons[0].innerText.trim()))return 'manual';
      buttons[0].click();
      return true;
    };
    for(let i=0;i<100;i++){
      const receipt=await readSubmissionWitness(page,witness);
      if(!receipt||receipt.started>1||receipt.responses.length>1)throw Error('快手投稿回执丢失或不唯一');
      if(await page.evaluate(identityPrompt))return identity();
      if(receipt.started===1&&receipt.responses.length===1){response=receipt.responses[0];break;}
      if(!confirmed&&!receipt.started){
        const onScreen=await page.evaluate(()=>[...document.querySelectorAll('.ant-modal-confirm-centered')].some(el=>el.getBoundingClientRect().height>0));
        if(onScreen){
          const expr='('+confirm.toString()+')('+JSON.stringify(witness)+')';
          // AI controls behind a dialog may be hidden. If their state is
          // unknown, leave the dialog for manual review.
          confirmed=args.aiGenerated===true?await guardedAiSubmit(page,'kuaishou',args,expr):await page.evaluateOnce(expr);
          if(typeof confirmed!=='boolean')throw Error('二次确认需本人核对，未自动确认');
        }
      }
      await wait(1000);
    }
    if(!response||response.method!=='POST'||!Number.isInteger(response.status)||response.status<200||response.status>=300||
       !Number.isInteger(response.result))throw Error('未获得明确的快手投稿响应');
    const proof=await readSubmissionWitness(page,witness);
    if(proof?.started!==1||proof.responses.length!==1)throw Error('本次回执存在冲突');
    if(response.result!==1)return finish({ok:false,err:'platform_rejected',clicked:true,submitted:null,accepted:false,fields,
      submission_response:response,detail:'快手未受理，返回码 '+response.result+'，请先核对原稿。'});
    const workId=response.workId||'';
    return finish({ok:true,stage:'received',clicked:true,accepted:true,submitted:true,fields,
      submission_response:response,work_id:workId,url:workId?'https://www.kuaishou.com/short-video/'+workId:'',
      platform_status:workId?'投稿已受理，审核状态未知':'投稿已受理，未返回作品编号，审核状态未知'});
  }catch(error){
    const message=String(error.message||error).slice(0,145);
    if(clicked)return finish({ok:false,err:'submission_uncertain',clicked:true,submitted:null,fields,
      detail:message+'。请核对作品管理，勿重复提交。'});
    if(await page.evaluate(identityPrompt).catch(()=>false))return identity();
    if(error.preserve)return stop('existing_draft',message,{confirmation_required:true});
    return stop(attempted?'editor_failed':stage==='file_control'?'upload_control_missing':'file_transfer_failed',
      message+(attempted?'。已保留现场，请先核对原页。':'。未触发上传。'));
  }finally{
    if(witness)await removeSubmissionWitness(page,witness).catch(()=>{});
  }
}

if (process.argv[1] && fs.existsSync(process.argv[1]) &&
    pathToFileURL(fs.realpathSync(process.argv[1])).href === import.meta.url) await main();
