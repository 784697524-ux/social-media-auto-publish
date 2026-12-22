import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as pause} from 'node:timers/promises';
import {ensureAi,verifyAi,guardedAiSubmit,AI_BLOCKED,aiIssue} from './ai_declaration.mjs';
import {SideBridge} from './adjacent_tab.mjs';
import {biliTitleInPage,verifyBilibiliTitle,validateFields,selectBilibiliDeclaration} from './media_fields.mjs';
import {loadOpencli} from './opencli_loader.mjs';
import {resolveContextId} from './opencli_profile.mjs';
import {expression,verifyExpression,inspect,planFiles,deliver,untilReady,fillForm,chooseCategory,fillCover} from './bilibili_form.mjs';

const UPLOAD_URL='https://member.bilibili.com/platform/upload/video/frame';
const validBV=id=>typeof id==='string'&&/^BV[a-zA-Z0-9]{10}$/.test(id);

// This read is limited to recent submissions, including pending work. A
// matching title is a candidate, never sufficient proof of our submission.
export async function recentBili(page,title){
  const posts=await page.evaluate(async()=>{
    if(location.origin!=='https://member.bilibili.com')throw Error('B站当前页面已改变');
    const resp=await fetch('/x/web/archives?status=is_pubing,pubed,not_pubed&pn=1&ps=20',{
      credentials:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(12000)
    });
    if(!resp.ok)throw Error('B站作品列表读取失败');
    const j=await resp.json();
    if(![0,'0'].includes(j?.code)||!Array.isArray(j?.data?.arc_audits))
      throw Error('B站作品列表返回异常');
    return j.data.arc_audits.map(row=>{
      const arc=row?.Archive;
      if(typeof arc?.title!=='string'||!arc.title.trim())throw Error('B站稿件信息不完整');
      return {title:arc.title.trim(),bvid:arc.bvid||'',
        status:String(arc.state_desc||arc.stateDesc||row?.state_desc||'').slice(0,60)};
    });
  });
  return {posts,matches:posts.filter(row=>row.title===title.trim())};
}

export async function declarationBeforePublish(page,label,wait=pause){
  if(!label)return false;
  for(let i=0;i<12;i++){
    if(await selectBilibiliDeclaration(page,label))return true;
    await wait(500);
  }
  throw Error('未找到唯一的B站创作声明选项');
}

function clickBili(){
  if(location.origin!=='https://member.bilibili.com')return false;
  const buttons=[...document.querySelectorAll('button,[role=button],.submit-add,.submit-btn')].filter(el=>{
    const rect=el.getBoundingClientRect();
    return rect.height>0 && rect.width>0 && el.innerText?.trim()==='立即投稿' &&
      !el.closest('[aria-disabled=true],:disabled,[class*=disabled i],[hidden],[inert],[aria-hidden=true],[role=dialog]') &&
      getComputedStyle(el).visibility==='visible'&&el.checkVisibility?.({checkOpacity:true})!==false;
  });
  if(buttons.length!==1)return false;
  buttons[0].click();
  return true;
}

function checkPlan(args){
  validateFields(args,'bilibili');
  if(args.categoryName!=null&&args.categoryName!==''){
    if(typeof args.categoryName!=='string'||args.categoryName.trim()!==args.categoryName||
       [...args.categoryName].length>64||!/[\p{L}]/u.test(args.categoryName)||/[\p{Cc}\p{Cf}]/u.test(args.categoryName))
      throw Error('请填写平台上显示的分区名称');
    if(args.tid!=null)throw Error('不能同时指定分区名称和旧分区号');
  }else if(args.tid!=null&&!/^[1-9]\d*$/.test(String(args.tid)))throw Error('请核对B站分区');
  if(args.prepareOnly!==true){
    if(!args.thumbnail)throw Error('自动投稿需要 4:3 横封面。可改用仅填表，到原页手选视频帧');
    if(!args.categoryName&&!args.tid)throw Error('请先填写平台分区名称，或改用仅填表');
  }
}

// The editor may re-render during uploads, archive reads or declaration
// selection. Re-read in the same browser turn as the sole submit action.
export function submitBiliOnce(page,args,expected){
  if(args.prepareOnly)throw Error('仅填表任务不能投稿');
  checkPlan(args);
  if(!args.file||!expected?.video||!expected.cover||!expected.label||expected.categoryName!==args.categoryName||
     expected.tid!==args.tid||expected.desc!==(args.desc||'')||JSON.stringify(expected.tags)!==JSON.stringify(args.tags))
    throw Error('缺少B站当次编辑页证据');
  const title=expression(biliTitleInPage,{title:args.title});
  const form=verifyExpression(expected,true);
  const submit='(state=>state===true?('+clickBili.toString()+')():state)('+
    '(t=>t===true?'+form+':t)('+title+'))';
  return args.aiGenerated===true?guardedAiSubmit(page,'bilibili',args,submit):page.evaluateOnce(submit);
}

function notice(){
  if(location.origin!=='https://member.bilibili.com')return {issue:'提交后网页已跳转，请核对稿件'};
  const visible=e=>e.getBoundingClientRect().height>0 && e.getBoundingClientRect().width>0 &&
    getComputedStyle(e).visibility==='visible' && !e.closest('[hidden],[inert],[aria-hidden=true],[contenteditable],.ql-editor,#tag-container,textarea');
  const nodes=[...document.querySelectorAll('[role=alert],[role=status],[role=dialog],[class*=toast],[class*=success],.bcc-modal-wrap,h1,h2,h3')].filter(visible);
  if(nodes.some(n=>/请添加创作声明|审核不通过|投稿失败|提交失败|验证码|安全验证|二次确认/.test(n.innerText)))
    return {issue:'B站提示错误或需要进一步确认，请在原页核对'};
  const success=nodes.filter(n=>/^(?:稿件投递成功|投稿成功|稿件提交成功)(?:[！!。\s]|$)/.test(n.innerText?.trim()));
  if(!success.length){
    if(nodes.some(n=>n.matches('[role=dialog],.bcc-modal-wrap')))return {issue:'投稿后出现弹窗，未继续点击'};
    return null;
  }
  const ids=new Set(success.flatMap(n=>[...n.querySelectorAll('a[href]')]
    .map(a=>a.href.match(/\/video\/(BV[a-zA-Z0-9]{10})(?:[/?#]|$)/)?.[1]).filter(Boolean)));
  if(ids.size>1)return {issue:'成功提示关联了多个 BV 号'};
  return {seen:true,bvid:[...ids][0]||null};
}

async function confirmReceipt(page,title,known,wait){
  const signal=await untilReady(()=>page.evaluate(notice),'未确认本次投稿成功提示',120,wait);
  if(signal.issue)throw Error(signal.issue);
  for(let i=0;i<21;i++){
    await wait(3000);
    const {matches}=await recentBili(page,title);
    if(matches.length>1)throw Error('B站出现多个同名稿件，需核实');
    if(!matches.length)continue;
    const {bvid,status}=matches[0];
    if(/草稿|删除|下架|退回|退稿|失败|拒绝|不通过|未通过|驳回|锁定/.test(status))
      throw Error('B站列表显示未通过、草稿或其他异常状态');
    if(!validBV(bvid))continue;
    if(known.has(bvid)||signal.bvid&&signal.bvid!==bvid)throw Error('BV 号已存在或与本次回执不一致');
    return {ok:true,stage:'received',accepted:true,submitted:true,clicked:true,verified_in_list:true,
      platform_status:status||'已受理，审核状态待核实',
      submission_response:{success:true,kind:'success_notice_and_new_bvid',bvid},
      bvid,url:'https://www.bilibili.com/video/'+bvid};
  }
  throw Error('未读到唯一新增的有效 BV 号');
}

const shortError=e=>String(e?.message||'B站操作未完成').replace(/https?:\/\/\S+/g,'[链接]').slice(0,150);

// Same entry point for the local bridge and the network-disabled DOM fixture.
export async function runBilibili(page,args,wait=pause){
  let stage='file_verify',fields,uploaded=false,attempted=!!args.resume,aiAttempted=false;
  let submitting=false,clicked=false;
  const result=data=>({receipt_version:2,stage,upload_attempted:attempted,uploaded,ai_attempted:aiAttempted,fields,...data});
  const blocked=(err,detail)=>result({ok:false,submitted:false,err,detail,confirmation_required:attempted});
  const candidate=(row)=>result({ok:false,submitted:false,err:'existing_work_requires_review',
    candidate_bvid:validBV(row.bvid)?row.bvid:undefined,detail:'B站已有同名作品，请先核对，未再次投稿'});
  try{
    checkPlan(args);
    if(typeof page.evaluateOnce!=='function')throw Error('当前 OpenCLI 不支持单次写入');
    if(!args.creationDeclaration&&!args.aiGenerated)throw Error('请先选择B站创作声明');
    if(args.aiGenerated===true && (args.creationDeclaration&&!['含AI生成内容','含有AI生成内容'].includes(args.creationDeclaration)||
        args.autoOriginal||args.requireOriginal||args.directIfOffered||args.reviewedRetry))
      throw Error('B站 AI 作品声明冲突');
    const {video,cover}=planFiles(args);
    const expected={video:video.sha256,cover:cover?.sha256,tags:args.tags,desc:args.desc||'',tid:args.tid,
      categoryName:args.categoryName,label:args.creationDeclaration};
    let categoryRead;
    const manual=(categoryIssue,aiIssue=null)=>{
      const steps=[];
      if(!cover)steps.push('在B站原页选择推荐的横向视频帧或补充 4:3 横封面');
      if(categoryIssue)steps.push(categoryIssue+(args.categoryName?'，请在原页核对分区「'+args.categoryName+'」':''));
      if(aiIssue){
        fields=aiIssue.fields;
        steps.push('完成分区选择后请再次核对 AI 声明');
      }
      stage=!cover?'cover':'category';
      return blocked(!cover?'cover_requires_manual':'category_unverified','工具未投稿。'+steps.join('。')+'。保留原页，勿重传。');
    };
    stage='file_control';
    if(await page.evaluate(notice))return blocked('existing_submission_requires_review','检测到已有投稿回执或弹窗，未继续操作');
    if(!args.resume){
      await untilReady(()=>inspect(page,{action:'input',kind:'video'}),'未找到B站视频文件控件',60,wait);
    }
    stage='dedup';
    const baseline=await recentBili(page,args.title);
    if(baseline.matches.length)return candidate(baseline.matches[0]);
    const known=new Set(baseline.posts.map(p=>p.bvid).filter(Boolean));
    if(!args.resume){
      stage='file_transfer';
      await deliver(page,'video',video,()=>{attempted=true;stage='upload';});
      stage='upload';
      await untilReady(()=>inspect(page,{action:'uploaded',expected}),'未能核对B站上传完成和标题控件',360,wait);
      uploaded=true;
      stage='fields';
      fields={...await fillForm(page,args,wait),video_sha256:expected.video,requested_tid:args.tid,
        requested_category:args.categoryName||undefined,cover_pending:!cover};
      stage='cover';
      if(cover)fields.cover=await fillCover(page,cover,wait);
      if(!args.aiGenerated){
        stage='declaration';
        await declarationBeforePublish(page,args.creationDeclaration,wait);
        fields.creation_declaration=args.creationDeclaration;
      }else{
        stage='ai_declaration';
        aiAttempted=true;
        const issue=await ensureAi(page,'bilibili',args,fields,wait);
        if(issue)return result(issue);
        expected.label=fields.creation_declaration=fields.ai_label;
      }
      if(args.categoryName){
        stage='category';
        categoryRead=await chooseCategory(page,expected,wait);
        fields.actual_category=categoryRead.category;
        fields.category_verified=!!categoryRead.validCategory;
      }
    }else{
      // Never edit or overwrite a pre-existing draft when resuming. Only the
      // exact editor previously prepared by this bridge can be continued.
      stage='verify_fields';
      fields=await page.evaluate(()=>window.__mcBili?.prepared||null);
      if(!fields||fields.video_sha256!==video.sha256||fields.cover?.sha256!==cover?.sha256||
        fields.requested_category!==(args.categoryName||undefined)||fields.requested_tid!==args.tid||
        !!fields.ai_declared!==!!args.aiGenerated||fields.title!==args.title)
        return blocked('resume_unverified','未找到与本次原片、封面和声明一致的待提交表单，保留原页');
      uploaded=true;
      if(args.aiGenerated)expected.label=fields.ai_label;
    }
    stage='verify_fields';
    await verifyBilibiliTitle(page,args.title);
    if(args.aiGenerated){
      aiAttempted=true;
      const issue=await verifyAi(page,'bilibili',args,fields);
      // A still-open category portal also prevents an independent AI read.
      // Do not attribute the first failure to the declaration picker.
      if(issue&&categoryRead&&!categoryRead.validCategory)return manual(categoryRead.categoryIssue,issue);
      if(issue)return result(issue);
    }
    const verified=await inspect(page,{action:'verify',expected});
    if(!verified?.verified)throw Error('B站表单状态未确认');
    Object.assign(fields,{body_verified:true,fields_verified:true,actual_tid:verified.tid,tid_verified:verified.validTid});
    const categoryOk=verified.validCategory&&(!categoryRead||categoryRead.validCategory);
    if(args.categoryName)Object.assign(fields,{actual_category:verified.category,category_verified:categoryOk});
    if(!cover||!categoryOk)return manual(categoryOk?'':categoryRead?.categoryIssue||verified.categoryIssue||'分区未核实');
    if(args.prepareOnly){
      const saved=await page.evaluateOnce(expression(data=>{
        if(!window.__mcBili||window.__mcBili.submissionAttempted)return false;
        window.__mcBili.prepared=data;return true;
      },fields));
      if(saved!==true)throw Error('B站待确认表单已改变');
      return result({ok:true,stage:'ready',prepared_only:true,submitted:false,
        detail:'已填表并核对分区，未投稿'});
    }
    stage='dedup_before_submit';
    const fresh=await recentBili(page,args.title);
    if(fresh.matches.length)return candidate(fresh.matches[0]);
    for(const p of fresh.posts)if(p.bvid)known.add(p.bvid);
    if(await page.evaluate(notice))return blocked('existing_submission_requires_review','提交前检测到已有回执或弹窗，未投稿');
    stage='submit';
    submitting=true;
    const click=await submitBiliOnce(page,args,expected);
    if(click===AI_BLOCKED)return result(aiIssue(fields));
    if(click?.titleError)return blocked('title_unverified',click.titleError+'，未投稿');
    if(click?.validCategory===false){
      stage='category';
      if(args.categoryName)Object.assign(fields,{actual_category:click.category,category_verified:false});
      else fields.tid_verified=false;
      return blocked('category_unverified',click.issue+'，工具未投稿，请核对原页');
    }
    if(click?.issue)return blocked('fields_unverified',click.issue+'，未投稿');
    if(click===false)return blocked('publish_button_unavailable','B站投稿按钮不可用，未提交，请核对原稿');
    if(click!==true)throw Error('未收到投稿按钮响应');
    clicked=true;
    stage='receipt';
    return result(await confirmReceipt(page,args.title,known,wait));
  }catch(e){
    const detail=shortError(e);
    if(submitting)return result({ok:false,submitted:null,clicked:clicked?true:null,err:'submission_uncertain',
      detail:detail+'。投稿结果不确定，请核对稿件管理，勿重投。'});
    if(e.existing)return blocked('existing_submission_requires_review',detail+'。未投稿。');
    const err=e.code==='title_unverified'?e.code:({
      file_control:'input_not_found',file_transfer:'file_transfer_failed',upload:'upload_failed',
      fields:'fields_unverified',category:'category_unverified',cover:'cover_unverified',declaration:'declaration_unverified',verify_fields:'fields_unverified'
    }[stage]||'preflight_failed');
    return blocked(err,detail+(attempted?'。未投稿，请核对原页，勿重复上传。':'。本次未上传。'));
  }
}

async function main(){
  const bridge=new SideBridge();
  let result,args;
  try{
    args=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
    checkPlan(args);
    const {setDaemonCommandTimeoutSeconds}=await loadOpencli();
    setDaemonCommandTimeoutSeconds(1800);
    const page=await bridge.connect({session:args.session||'sau-bilibili',
      contextId:resolveContextId(args.contextId),idleTimeout:1800000},UPLOAD_URL,{resume:args.resume,keep:args.prepareOnly});
    result=await runBilibili(page,args);
  }catch(e){
    result={receipt_version:2,ok:false,stage:'connect',err:'connection_failed',submitted:false,
      upload_attempted:!!args?.resume,ai_attempted:false,detail:shortError(e)};
  }finally{
    await bridge.close().catch(()=>{});
  }
  console.log('RESULT:'+JSON.stringify(result));
  if(!result.ok)process.exitCode=1;
}

if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url)await main();
