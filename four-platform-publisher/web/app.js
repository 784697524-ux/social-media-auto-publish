const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const states={received:'平台已受理',manual:'已发布 · 本人确认',clicked:'已点击 · 未查结果',not_submitted:'未提交',uncertain:'待核实 · 勿重发',prepared:'已填表 · 待手动发布',in_progress:'执行中或中断',confirmation_required:'待本人确认',access_blocked:'访问受限',candidate:'疑似已有作品'};
const good=s=>['received','clicked','manual','prepared'].includes(s);
let info,forms={},results={},active='douyin',selected=new Set(),busy=false,pending=false,task=null,env;
let actions={};
const actionName={prepare:'仅填表',publish:'发布',restore:'恢复识别内容'};
const actionOf=p=>actions[p]||'prepare';
let seq=0,reviewing=false;
let nativeTokens={},resetToken,clearPlan,clearing=false,starting=false;
function message(text=''){$('error').textContent=text;$('error').hidden=!text;}
// A temporary URL fragment distinguishes this exact tab even when another
// Chrome window has the same folder open. No new history entry or reload.
async function api(url,data){
  if(!['/api/check','/api/review-tencent','/api/run'].includes(url)||data?.mode==='dry')
    return request(url,data);
  const tabMarker=crypto.randomUUID(),old=location.href;
  history.replaceState(history.state,'','#mc-'+tabMarker);
  try{return await request(url,{...data,tabMarker});}
  finally{if(location.hash==='#mc-'+tabMarker)history.replaceState(history.state,'',old);}
}
async function request(url,data){
  const opts=data?{method:'POST',headers:{'Content-Type':'application/json','X-Publisher':'2'},body:JSON.stringify(data)}:{};
  const r=await fetch(url,opts).catch(()=>{throw Error('本地服务未连接，请双击四平台发布 App。若有在途任务，请先查看回执。');});
  const d=await r.json();
  if(!d.ok&&!d.cancelled)throw Error(d.err||'请求失败');
  return d;
}
function safe(fn){return async(...args)=>{try{message();await fn(...args);}catch(e){message(e.message);}};}
const locked=p=>!!results[p]&&results[p].state!=='not_submitted'&&!results[p].retryToken;
const stepNames={connect:'连接创作者页',open:'检查上传入口',editor:'检查编辑页',editor_visibility:'等待抖音原页可见',file_control:'定位文件控件',
  file_transfer:'传递本地文件',file_verify:'校验原片',upload:'选择视频',fields:'填写文案',processing:'等待上传和转码',
  category:'核对分区',cover:'设置封面',verify:'核对表单',verify_fields:'核对表单',ai_declaration:'核对 AI 声明',declaration:'核对声明',
  original:'原创声明',original_verify:'核对原创',dedup:'检查既有作品',dedup_before_submit:'提交前查重',
  ready:'表单已就绪',submit:'点击提交',receipt:'等待平台回执',received:'核对受理结果'};
const aiStages={locate:'定位字段',open:'展开下拉框',menu:'关联选项列表',option:'匹配 AI 选项',choose:'选择 AI 选项',confirm:'确认选项',readback:'回读选中值',verify:'再次核对',guard:'提交前核对',conflict:'检查声明冲突'};
const stepText=item=>item.aiStep&&Object.hasOwn(aiStages,item.aiStep)?'AI 声明 · '+aiStages[item.aiStep]:item.stage?(stepNames[item.stage]||item.stage):'';
const manualNames={listed:'已提交并列出 · 审核未知',reviewing:'已受理 · 审核中',accepted:'已受理 · 审核状态未知',published:'已发布'};
const hasProtection=()=>Object.values(results).some(r=>r.protected);
let manualPlan;
function openManual(){
  const item=results[active],native=!!nativeTokens[active];
  if(busy||pending||clearing||!(item?.manualToken||native)||!info?.sha256)return;
  if($('dir').value!==info.dir)throw Error('路径已变化，请先重新识别');
  manualPlan={platform:active,scan:info.scan,native,manualToken:native?nativeTokens[active]:item.manualToken};
  $('nativeTitleRow').hidden=!native;
  $('nativeTitle').value=native?(item?.title||forms[active]?.title||''):'';
  $('manualHint').textContent=native?'此处仅登记你在原生页面独立完成的投稿。请核对账号、作品和平台状态，原自动回执保持不变。':'仅更新本地防重记录，保留原回执。请先在对应账号的作品管理中核对这条视频。';
  $('manualWork').textContent=env.labels[active]+' · '+(item?.title||info.videoName)+'\n'+info.videoName+' · '+info.sha256.slice(0,12);
  $('manualStatus').value='';$('manualAck').checked=false;$('manualSave').disabled=true;
  $('manualDialog').showModal();
}
function manualCheck(){
  $('manualSave').disabled=!$('manualAck').checked||!$('manualStatus').value||(manualPlan?.native&&!$('nativeTitle').value.trim())||pending||busy;
}
async function saveManual(){
  const plan=manualPlan,status=$('manualStatus').value;
  if(!plan||busy||pending||clearing||!$('manualAck').checked||!Object.hasOwn(manualNames,status))return;
  $('manualDialog').close();
  if(plan.scan!==info?.scan||plan.platform!==active||plan.manualToken!==(plan.native?nativeTokens[active]:results[active]?.manualToken)||$('dir').value!==info.dir)
    throw Error('作品或回执已变化，请重新核对');
  pending=true;++seq;update();
  try{
    const answer=await api('/api/confirm-manual',{...plan,status,acknowledged:true,title:$('nativeTitle').value.trim()});
    delete nativeTokens[plan.platform];
    results[plan.platform]=answer.result;
    selected.delete(plan.platform);
    $('clearResult').textContent=env.labels[plan.platform]+'已登记本人确认并锁定防重。未上传，未发起任何平台操作。';
    $('clearResult').hidden=false;
  }finally{
    pending=false;resetToken=null;update();
    try{await refresh();}catch(e){busy=true;update();throw e;}
  }
}
function declarationText(item){
  if(!item.aiRequired||item.err==='ai_declaration_unverified')return '';
  if(item.aiDeclared)return 'AI 已核对 · '+item.aiLabel;
  return item.aiAttempted===false&&item.err!=='ai_declaration_unverified'?'尚未执行 AI 声明':'AI 声明未核实';
}
const visibilityStop=item=>item?.state==='confirmation_required' && !item.manualStatus &&
  (item.stage==='editor_visibility'||(item.err==='not_submitted'&&item.detail==='请将当前发布页切至前台并保持可见，未执行输入'));
function progressText(item){
  if(visibilityStop(item))return '已找到标题框，未开始填文案和封面。视频传输结果请看原页';
  if(item.manualStatus==='listed'&&item.listedAt)return '管理页时间 '+item.listedAt.slice(0,16).replace('T',' ');
  if(item.requestedCategory||item.actualCategory||item.coverPending){
    return [item.requestedCategory?'指定分区 '+item.requestedCategory:'',item.actualCategory?'页面分区 '+item.actualCategory:'',
      item.categoryVerified?'分区已核实':'分区待核对',item.coverPending?'请在原页选横向视频帧':''].filter(Boolean).join(' · ');
  }
  if(item.stage==='dedup'&&item.uploadAttempted===false)return '未上传，未提交。请核对作品管理和草稿箱，勿直接重发';
  if(item.manualStatus==='published'&&item.reportedAt)
    return (item.source==='operator'?'代核实的平台时间 ':'本人核对的平台时间 ')+item.reportedAt.slice(0,16).replace('T',' ')+' · '+item.durationSeconds+' 秒';
  if(item.state==='not_submitted'&&item.uploadAttempted===false)return '未触发上传，可重试';
  if(item.err==='ai_declaration_unverified')return '请核对原页，勿重传';
  if(item.state==='confirmation_required'&&item.uploadAttempted===true)return '已尝试上传，未提交，请核对原页';
  if(item.state==='received')return '审核和可见性以平台为准';
  return '';
}
const statusLabel=p=>results[p]?.manualStatus?manualNames[results[p].manualStatus]+(results[p].source==='operator'?' · 人工核实（代用户操作）':' · 本人确认'):
  p==='douyin'&&visibilityStop(results[p])?'未提交 · 编辑页在后台':
  results[p]?.stage==='dedup'&&results[p]?.uploadAttempted===false?'未上传 · 查重待核实':
  results[p]?.state==='confirmation_required'&&results[p]?.err==='cover_requires_manual'?'未提交 · 待选横封面':
  results[p]?.state==='confirmation_required'&&results[p]?.err==='category_unverified'?'未提交 · 待核对分区':
  results[p]?.state==='received'&&results[p]?.platformStatus==='审核中'?'已受理 · 审核中':results[p]?.err==='ai_declaration_unverified'&&results[p]?.state==='confirmation_required'?'AI 未核实 · 工具未提交':results[p]?.retryToken?'已查重 · 可继续':results[p]?.originalEntry==='absent'&&results[p]?.canReview?'无原创入口 · 未发表':results[p]?.canReview?'原创确认中断':states[results[p]?.state]||'待操作';
const originalModes={
  auto:{label:'必须声明原创后发表',hint:'仅用于有权声明原创的作品。编辑页没有原创入口时会停止。'},
  direct:{label:'直接发表，不声明原创',hint:'无需原创入口。若弹出可选原创提示，程序会选择「直接发表」。'},
  ask:{label:'遇到原创选择弹窗时暂停',hint:'会点击「发表」。如果平台没有弹窗，作品可能直接发出。'}
};
function openClear(){
  if($('clearJobs').disabled)return;
  if($('dir').value!==info.dir)throw Error('路径已改变，请先重新识别');
  // Freeze the choice and snapshot. Background status polls must not silently
  // replace the task the user just agreed to stop.
  clearPlan={scan:info.scan,platform:active,resetToken,running:!!task?.running};
  $('clearVideo').textContent=info.dir.split('/').filter(Boolean).pop()+' / '+info.videoName;
  $('clearStates').innerHTML=env.order.map(p=>{
    const label=task?.running&&task.targets.includes(p)&&!results[p]?'任务进行中':statusLabel(p);
    return '<div><b>'+esc(env.labels[p])+'</b><span>'+esc(label)+'</span></div>';
  }).join('');
  $('clearWarning').textContent=clearPlan.running?
    '将停止这条视频的当前任务，清空四个平台的本地状态。已经发给平台的请求无法撤回。':
    '清空后会解除所选范围的防重复发布保护，其他视频不受影响。';
  $('clearAll').hidden=hasProtection();
  if(hasProtection())$('clearWarning').textContent='已人工核实的作品受保护，不能清空。请切到需要处理的其他平台，单独清空对应记录。';
  $('clearOne').hidden=clearPlan.running||!results[active]||!!results[active]?.protected;
  $('clearOne').textContent='仅清空'+env.labels[active];
  $('clearAll').textContent=clearPlan.running?'停止并清空四个平台':'清空四个平台';
  $('clearDialog').showModal();
}
async function clearJobs(all){
  const plan=clearPlan;
  if(!plan||clearing||(!all&&plan.running)||(all?hasProtection():results[plan.platform]?.protected))return;
  $('clearDialog').close();
  clearPlan=null;
  if(plan.scan!==info?.scan||plan.resetToken!==resetToken||$('dir').value!==info.dir)
    throw Error('任务状态已改变，请重新核对后再清空');
  const platforms=all?env.order:[plan.platform];
  clearing=true;++seq;update();
  $('clearResult').hidden=true;
  try{
    const result=await api('/api/reset',{scan:plan.scan,platforms,resetToken:plan.resetToken});
    selected.clear();actions={};
    $('clearResult').textContent=(result.stopped?'任务已停止。':'')+
      '已清空'+(all?'本视频四个平台':env.labels[plan.platform])+'的本地状态。'+
      (result.archive?'原记录已备份。':'')+'未重新上传或发布。';
    $('clearResult').hidden=false;
  }finally{
    try{await refresh();}finally{clearing=false;update();}
  }
}
async function reviewTencent(){
  if(busy||pending||!info?.video)return;
  if($('dir').value!==info.dir)throw Error('路径已改变，请先重新识别');
  reviewing=pending=true;update();
  try{
    await api('/api/review-tencent',{scan:info.scan});
  }finally{
    reviewing=pending=false;
    await refresh();
    if(results.tencent?.retryToken&&!selected.size)selected.add('tencent');
    update();
  }
}
let loginSnapshot=null,ai=false;
const labelAI={douyin:'自主声明 · 内容由 AI 生成',kuaishou:'作者声明 · 内容为 AI 生成',tencent:'视频标注 · 含 AI 生成内容',bilibili:'创作声明 · 含 AI 生成内容'};
const splitTags=value=>String(value||'').split(/[\s#＃,，、]+/u).filter(Boolean);
const showTags=tags=>tags?.map(t=>'#'+t).join(' ')||'';
const basename=file=>file?.split('/').pop()||'';
const relative=file=>file?.startsWith(info.root+'/')?file.slice(info.root.length+1):basename(file);
function accountText(p){
  const status=loginSnapshot?.status?.[p];
  if(!status)return '未检查登录，账号未核实';
  if(status!=='valid')return status==='invalid'?'待登录':'登录状态未核实';
  const name=loginSnapshot.accounts?.[p];
  const time=loginSnapshot.checkedAt?new Date(loginSnapshot.checkedAt).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):'';
  return (name?'已登录 · '+name:'已登录，账号未核实')+(time?'（'+time+' 检查）':'');
}
function accountLink(p){
  const url=env.accountLinks?.[p];
  return url?'<a target="_blank" rel="noopener noreferrer" href="'+esc(url)+'">核对账号 ↗</a>':'';
}
function renderLogin(){
  $('login').innerHTML='<div class="accountList">'+env.order.map(p=>'<article><b>'+esc(env.labels[p])+'</b>'+accountLink(p)+
    '<span>'+esc(accountText(p))+'</span></article>').join('')+'</div><p>名称来自上次检查时的创作者页面。切换账号后请重新检查。</p>';
}
function mediaOverview(){
  const {dir,root,isPackage,video,videos,scan:token}=info;
  $('packageName').textContent=isPackage?'资料包 · '+basename(root)+(dir!==root?'　已关联同级素材':''):'素材文件夹 · '+basename(dir);
  $('video').innerHTML=videos.length>1?'<select id="videos" aria-label="选择视频"><option value="" disabled '+(!video?'selected':'')+'>请选择要发布的成片</option>'+
    videos.map(v=>'<option value="'+esc(v)+'" '+(v===video?'selected':'')+'>'+esc(relative(v))+'</option>').join('')+'</select>':
    esc(video?relative(video):'未找到可用成片');
  if($('videos'))$('videos').onchange=safe(e=>scan(info.dir,e.target.value));
  const parts=[video?(info.videoSize/1048576).toFixed(1)+' MB':'未选视频',
    info.covers.length+' 张封面候选',info.isPackage?'匹配 '+Object.values(info.platforms).filter(p=>p.copyFile).length+' 个平台文案':
      (info.copies?.length??Number(!!info.copyName))+' 份文案候选'];
  if(info.sha256)parts.push('原片指纹 '+info.sha256.slice(0,12));
  $('metadata').textContent=parts.join(' · ');
  $('previewNote').textContent='';
  $('player').innerHTML=video?'<video controls playsinline preload="metadata" aria-label="本地成片预览"></video>':'';
  const movie=$('player').querySelector('video');
  $('previewBox').hidden=$('enlarge').hidden=!movie;
  if(movie){
    $('enlarge').onclick=()=>{
      movie.pause();
      $('movieName').textContent=info.videoName;
      const large=$('largeMovie');
      large.src=movie.src;
      large.currentTime=movie.currentTime;
      $('movieDialog').showModal();
    };
    $('movieDialog').onclose=()=>{
      const large=$('largeMovie');
      large.pause();
      if(large.readyState&&movie.readyState)movie.currentTime=large.currentTime;
      large.removeAttribute('src');large.load();
    };
    movie.onloadedmetadata=()=>{
      if(info?.scan===token&&Number.isFinite(movie.duration))
        $('metadata').textContent=[movie.videoWidth+'×'+movie.videoHeight,movie.duration.toFixed(1)+' 秒',...parts].join(' · ');
    };
    movie.onerror=()=>{if(info?.scan===token)$('previewNote').textContent='此视频暂时无法在浏览器预览，请先在本机核对文件。';};
    movie.src='/api/video?scan='+encodeURIComponent(token);
  }
  $('warnings').textContent=info.warnings.join('\n');
  $('scanDetails').hidden=!info.warnings.length;
  $('scanDetails').open=!video;
  $('aiToggle').checked=ai;
  renderAINote();
}
function renderAINote(){
  const context=info.financialFiction?'金额和单据均为剧情设定，非真实案例。':info.fictional?'情景演示，非真实案例。':'';
  $('aiNote').textContent=ai?context+'四端均需核对 AI 标注，不启用原创声明。':'选中后，所有目标平台都需核实 AI 生成声明。';
}
function setAI(value){
  ai=!!info.aiGenerated||value;
  $('aiToggle').checked=ai;
  renderAINote();
  if(forms.tencent)forms.tencent.extra.originalChoice='ask';
  if(forms.bilibili)forms.bilibili.extra.declaration=ai?'含AI生成内容':'';
  editor();
}
$('aiToggle').onchange=e=>setAI(e.target.checked);

function needs(p,mode='publish'){
  const f=forms[p], r=env.rules[p], issues=[];
  if(!f||!info.video)return ['请选择成片'];
  if(!/[^\p{White_Space}\p{Cf}]/u.test(f.title))issues.push('需填写标题');
  else if([...f.title].length>r.titleMax)issues.push('标题超出 '+([...f.title].length-r.titleMax)+' 字');
  else if([...f.title.trim()].length<r.titleMin)issues.push('标题至少 '+r.titleMin+' 字');
  else if(p==='bilibili'){
    if(/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}]/u.test(f.title))issues.push('标题不能含换行或控制字符');
  }else if(/[^\p{L}\p{N} ]/u.test(f.title))issues.push('标题需去掉标点');
  if(info.isPackage&&ai&&!f.desc.trim())issues.push('需填写正文');
  if(f.desc.length>r.descMax)issues.push('正文过长');
  if(/[#＃]\S/.test(f.desc))issues.push('请将话题放入话题栏');
  const tags=splitTags(f.tags);
  if(tags.length>(r.tagsMax||5))issues.push('话题最多 5 个，请删去多余话题');
  else if(new Set(tags).size!==tags.length||tags.some(t=>/[^\p{L}\p{N}]/u.test(t)))issues.push('请核对话题');
  if(r.cover?.optional===false&&!f.cover&&(p!=='bilibili'||mode==='publish'))issues.push(p==='bilibili'?'缺 4:3 横封面，可仅填表后在原页选横向视频帧':'缺 3:4 竖封面，请另选竖封面');
  if(f.extra.mount==='location'&&!f.extra.location?.trim())issues.push('需填写位置名称');
  if(p==='bilibili'){
    const name=f.extra.categoryName?.trim();
    if(!name&&mode==='publish')issues.push('请填分区名称，或仅填表后在原页选择');
    if(name&&(!/\p{L}/u.test(name)||[...name].length>40||/[\p{Cc}\p{Cf}]/u.test(name)))issues.push('请填写分区名称，最多 40 字');
  }
  if(p==='bilibili'&&!ai&&!f.extra.declaration)issues.push('请选择创作声明');
  return issues;
}
function sourceData(p){
  return info.copies?.find(c=>c.file===forms[p].copyFile)?.byPlatform[p];
}
function copyControls(p){
  if(!info.copies)return '';
  const f=forms[p], src=sourceData(p), choices=info.copies.filter(c=>c.platforms.includes(p));
  const lines=src?[src.originalTitle,src.desc,src.originalTags.map(t=>'#'+t).join(' ')].filter(Boolean):[];
  return '<div class="copySource"><label for="copyChoice">文案来源</label>'+
    '<select id="copyChoice"><option value="">手动填写</option>'+
    choices.map(c=>'<option value="'+esc(c.file)+'" '+(f.copyFile===c.file?'selected':'')+'>'+esc(relative(c.file))+(c.manualOnly?'（手选）':'')+'</option>').join('')+'</select>'+
    (src?'<details><summary>核对原稿 · '+src.originalTags.length+' 个话题</summary><div>'+esc(lines.join('\n'))+'</div></details>':
      '<p class="attention">'+(choices.length?'请选择合适的文案，或直接填写下方字段。':'没有对应文案，请手动填写。')+'</p>')+'</div>';
}
function changeCopy(p,file){
  const f=forms[p], source=info.copies.find(c=>c.file===file)?.byPlatform[p];
  const prev=sourceData(p);
  if(file&&(!source||results[p]?.canReview))return;
  if(file&&[f.title,f.desc,f.tags].some(Boolean)&&(f.title!==prev?.title||f.desc!==prev?.desc||f.tags!==showTags(prev?.tags))&&
    !confirm('换用新稿会替换当前平台的标题、正文和话题，是否继续？')){
    $('copyChoice').value=f.copyFile||'';return;
  }
  f.copyFile=file||null;
  if(source)Object.assign(f,{title:source.title,desc:source.desc,tags:showTags(source.tags)});
  editor();
}
function tagOptions(p){
  const tags=sourceData(p)?.originalTags||[];
  if(!tags.length)return '';
  return '<div class="tagChoices">'+tags.map(t=>'<button data-tag="'+esc(t)+'">#'+esc(t)+'</button>').join('')+
    '</div><p>点击上方话题可添加或取消。</p>';
}
function declarations(p){
  if(!ai)return '';
  const note=p==='tencent'?'不勾选原创或同意原创协议。':p==='bilibili'?'自制或转载等版权类别请另行核对。':'';
  return '<div class="aiRule"><b>'+labelAI[p]+'</b><p>仅填表和发布均会尝试选择。无法核实则停在原页。'+note+'</p></div>';
}
function updateSummary(){
  const list=env.order.filter(p=>results[p]);
  const el=$('receiptSummary');
  el.hidden=!list.length;
  const html=list.map(p=>{
    const item=results[p];
    const parts=[item.title,item.protected?'防重已锁定':'',stepText(item),progressText(item),declarationText(item),
      item.id?'作品编号 '+item.id:'',item.platformStatus?String(item.platformStatus):''].filter(Boolean);
    return '<article><b>'+esc(env.labels[p])+' · '+esc(statusLabel(p))+'</b><span>'+esc(parts.join(' · '))+'</span><button class="inspectResult" data-receipt="'+p+'">'+(item.protected?'查看核实依据':'查看详情与处理方式')+'</button></article>';
  }).join('');
  if(el.dataset.rendered!==html){el.innerHTML=html;el.dataset.rendered=html;}
}
$('receiptSummary').onclick=e=>{
  const p=e.target.closest('[data-receipt]')?.dataset.receipt;
  if(!p||!results[p]||busy||pending||clearing)return;
  active=p;editor();
  $('receipt').scrollIntoView({block:'center'});
};
async function pickCover(wide){
  const p=active,scan=info.scan;
  if(locked(p)||busy||pending)return;
  pending=true;update();
  try{
    const response=await api('/api/pick-cover',{scan,wide});
    if(response.cancelled||info.scan!==scan)return;
    info.covers[response.i]=response.cover;
    forms[p][wide&&p==='douyin'?'landscape':'cover']=response.cover.file;
    $('metadata').textContent=$('metadata').textContent.replace(/\d+ 张封面候选/,info.covers.length+' 张封面候选');
    editor();
  }finally{pending=false;update();}
}

function imgOptions(value,wide){
  const list=info.covers.map((c,i)=>({...c,i})).filter(c=>Math.abs(wide?c.w*3-c.h*4:c.w*4-c.h*3)<=4);
  const opt=list.find(c=>c.file===value);
  const label=wide?'横封面':'竖封面',ratio=wide?'4:3':'3:4';
  const required=env.rules[active].cover?.optional===false;
  const url=opt?'/api/cover?scan='+info.scan+'&i='+opt.i:'';
  return '<figure><label>'+label+' '+ratio+' <span class="hint">'+(active==='bilibili'?'仅自动投稿必需':required?'必需':'可选')+'</span></label>'+
    (opt?'<a href="'+url+'" target="_blank" rel="noopener noreferrer" title="查看原图"><img alt="封面预览" src="'+url+'"></a>':
      '<div class="noCover '+(required?'required':'')+'">'+(list.length?'请选择封面':'未找到 '+ratio+' '+label)+'</div>')+
    '<select aria-label="'+label+'" data-field="'+(wide&&active==='douyin'?'landscape':'cover')+'"><option value="">未选用</option>'+
    list.map(c=>'<option value="'+esc(c.file)+'" '+(c.file===value?'selected':'')+'>'+esc(c.manual?'手选 · '+c.name:relative(c.file))+' · '+c.w+'×'+c.h+'</option>').join('')+'</select>'+
    (opt?.manual?'<p>'+esc(opt.file)+'</p>':'')+'<button class="pickCover" data-wide="'+wide+'">另选'+label+'</button></figure>';
}

const input=(k,label,placeholder='')=>'<div><label for="'+k+'">'+label+'</label><input id="'+k+'" data-extra="'+k+'" value="'+esc(forms[active].extra[k])+'" placeholder="'+esc(placeholder)+'"></div>';
function menu(k,label,options){
  return '<div><label for="'+k+'">'+label+'</label><select id="'+k+'" data-extra="'+k+'">'+Object.entries(options).map(([v,name])=>'<option value="'+esc(v)+'" '+(forms[active].extra[k]===v?'selected':'')+'>'+esc(name)+'</option>').join('')+'</select></div>';
}
function extras(p){
  const e=forms[p].extra;
  if(ai&&p==='tencent')return '';
  const category=()=>input('categoryName','分区名称 <span class="hint">使用平台显示的名称，投稿前核对已选值</span>','例如 人工智能');
  if(ai&&p==='bilibili')return category();
  if(p==='tencent')e.originalChoice??='ask';
  if(p==='bilibili')return menu('declaration','创作声明',{'':'请按实际内容选择',...Object.fromEntries(['含AI生成内容','含虚构演绎内容','内容含营销信息','个人观点，仅供参考','内容为转载','内容无需标注'].map(v=>[v,v]))})+
    category();
  if(p==='tencent')return menu('originalChoice','视频号发表方式',Object.fromEntries(Object.entries(originalModes).map(([k,v])=>[k,v.label])))+
    '<p class="hint" id="originalHint">'+esc(originalModes[e.originalChoice].hint)+' 仅填表不会声明原创或发表。</p>';
  if(p!=='douyin')return '';
  let html=menu('mount','抖音挂载',{'none':'普通发布，不挂载','location':'挂位置','product':'挂团购'});
  if(e.mount==='location')html+=input('location','位置名称','填写抖音上的门店全名')+
    '<p class="hint">自动选中抖音搜索结果的第一条可用位置，选中后核对名称。</p>';
  if(e.mount==='product')html+=input('productId','商品 ID','10 至 24 位数字')+input('productSearch','搜索关键词','含中文')+input('productPrice','团购价')+input('productStores','适用门店数')+input('promotionTitle','推广标题','最多10字');
  return html;
}
function editor(){
  const p=active, form=forms[p],rule=env.rules[p];
  $('editor').innerHTML=`<div id="platformAccount" class="platformIdentity"></div><div id="receipt"></div><button id="manualOpen" hidden>已在平台提交？登记结果</button><button id="review" hidden></button><div class="grid"><div class="fields">
    ${copyControls(p)}
    <div><label for="title">标题 <span class="hint">${rule.titleMin} 至 ${rule.titleMax} ${p==='bilibili'?'字 · 可用标点':'字 · 仅文字、数字、空格'}</span><span id="length" class="hint"></span></label><input id="title" data-field="title" value="${esc(form.title)}"></div>
    <div><label for="desc">正文 <span class="hint">最多 ${rule.descMax} 字</span></label><textarea id="desc" data-field="desc">${esc(form.desc)}</textarea>${ai&&info.fictional?'<button id="insertDisclosure">补入剧情说明</button>':''}</div>
    <div><label for="tags">话题 <span class="hint">最多 5 个，输入 # 添加</span><span class="hint" id="tagCount"></span></label><input placeholder="#童装 #江阴" id="tags" data-field="tags" value="${esc(form.tags)}">${tagOptions(p)}</div>
    ${declarations(p)}
    ${extras(p)}</div><div class="covers">${imgOptions(form.cover,p==='bilibili')}${p==='douyin'?imgOptions(form.landscape,true):''}</div></div>
    <div id="needs" role="status"></div><fieldset class="operation"><legend>${env.labels[p]}操作</legend>
    <div class="choices">${[['onePrep','prepare','仅填表到'+env.labels[p]],['onePub','publish','发布到'+env.labels[p]],['reset','restore','恢复识别内容']].map(([id,value,label])=>
      `<label><input type="radio" id="${id}" name="action" value="${value}">${label}</label>`).join('')}</div>
    <p id="actionHint"></p></fieldset>`;
  $('editor').oninput=event=>{
    const el=event.target,k=el.dataset.extra,f=el.dataset.field;
    if(el.id==='copyChoice'){changeCopy(p,el.value);return;}
    if(k==='declaration'&&el.value==='含AI生成内容'&&!ai){setAI(true);return;}
    if(k==='mount')form.extra={mount:el.value};
    else if(k)form.extra[k]=el.type==='checkbox'?el.checked:el.value;
    if(k==='originalChoice')$('originalHint').textContent=originalModes[el.value].hint+' 仅填表不会声明原创或发表。';
    if(f)form[f]=el.value;
    if(k==='mount'||f==='landscape'||f==='cover')editor();
    else update();
  };
  $('tags').onblur=()=>{
    form.tags=showTags(splitTags(form.tags));
    $('tags').value=form.tags;
    update();
  };
  if($('insertDisclosure'))$('insertDisclosure').onclick=()=>{
    const note=info.financialFiction?'本视频为 AI 生成的情景短剧，金额和单据均为剧情设定，非真实客户案例。':'本视频为 AI 生成的情景演示，非真实案例。';
    if(!form.desc.includes(note))form.desc=[note,form.desc].filter(Boolean).join('\n');
    $('desc').value=form.desc;update();
  };
  for(const el of document.querySelectorAll('.pickCover'))el.onclick=safe(()=>pickCover(el.dataset.wide==='true'));
  for(const el of document.querySelectorAll('.tagChoices button'))el.onclick=()=>{
    const tags=new Set(splitTags(form.tags)),tag=el.dataset.tag;
    if(tags.has(tag))tags.delete(tag);
    else if(tags.size<(rule.tagsMax||5))tags.add(tag);
    else{message('已选 '+(rule.tagsMax||5)+' 个话题，请先取消一个再添加。');return;}
    message();form.tags=showTags([...tags]);$('tags').value=form.tags;update();
  };
  for(const img of document.querySelectorAll('#editor img'))img.onerror=()=>{
    const note=document.createElement('span');note.className='coverError';note.textContent='无法预览，请重新选择封面';img.replaceWith(note);
  };
  $('manualOpen').onclick=safe(openManual);
  $('review').onclick=safe(reviewTencent);
  for(const option of document.querySelectorAll('.operation input'))option.onclick=()=>{
    if(option.disabled)return;
    message();actions[p]=option.value;selected.add(p);update();
  };
  update();
}
function update(){
  const blocked=busy||pending||clearing;
  for(const id of ['dir','pick','scan','check'])$(id).disabled=blocked;
  if(!info||!forms[active]||!$('platformAccount'))return;
  $('busy').textContent=clearing?'正在停止任务并备份本地记录…':reviewing?'正在核对视频号作品，不会上传或发表':busy?(task?.mode==='dry'&&task.running?'本地离线检查中，不会上传':'任务执行中，请保持右侧平台标签页可见'):'点击平台名称编辑，选择操作后统一执行';
  $('clearJobs').textContent=clearing?'正在清空…':task?.running?'停止并清空发布状态':'清空发布状态';
  $('clearJobs').disabled=clearing||(hasProtection()&&(!!task?.running||!Object.values(results).some(r=>!r.protected)))||!info.sha256||!resetToken||(!task&&!Object.keys(results).length)||
    (pending&&!starting)||(busy&&!task?.running);
  $('aiToggle').disabled=!!info.aiGenerated||blocked;
  const identity=$('platformAccount'),account=esc(env.labels[active]+' · '+accountText(active))+accountLink(active);
  if(identity.dataset.rendered!==account){identity.innerHTML=account;identity.dataset.rendered=account;}
  const length=[...forms[active].title].length;
  $('tagCount').textContent=splitTags(forms[active].tags).length+' / 5';
  $('length').textContent=length+' / '+env.rules[active].titleMax;
  $('length').className=length>env.rules[active].titleMax?'hint attention':'hint';
  for(const el of document.querySelectorAll('.tagChoices button'))el.setAttribute('aria-pressed',String(splitTags(forms[active].tags).includes(el.dataset.tag)));
  const tabs=env.order.map(p=>{
    const state=results[p]?.state;
    const missing=!state&&info.isPackage?needs(p,'prepare'):[];
    if(!state&&p==='bilibili'&&!missing.length&&needs(p).length)missing.push('可仅填表 · 原页补齐');
    const label=task?.running&&task.targets.includes(p)?(task.mode==='dry'?'离线检查中':'任务进行中')+(state?' · '+statusLabel(p):''):
      state?statusLabel(p):missing.length?missing.join(' · '):info.isPackage?'素材就绪 · 未提交':'待操作';
    return `<div class="tab ${active===p?'on':''}"><input aria-label="选择${env.labels[p]}" type="checkbox" data-select="${p}" ${selected.has(p)?'checked':''} ${locked(p)||blocked?'disabled':''}><button data-tab="${p}">${env.labels[p]}<span class="${good(state)&&state!=='clicked'?'ok':state||missing.length?'warn':''}">${selected.has(p)&&!blocked?actionName[actionOf(p)]:label}</span></button></div>`;
  }).join('');
  if($('tabs').dataset.rendered!==tabs){$('tabs').innerHTML=tabs;$('tabs').dataset.rendered=tabs;}
  updateSummary();
  const item=results[active], rb=$('receipt');
  if(rb){
    rb.className=item&&(!good(item.state)||item.state==='clicked')?'warn':'';
    const explanation=item?.err==='ai_declaration_unverified'
      ? item.aiReason||'未核实选中值，请检查原页面。如已提交，请登记结果。'
      : item?.detail||item?.err||'';
    rb.innerHTML=item?'<b>'+esc(statusLabel(active))+'</b>　'+esc(explanation)+(item.original?' · 提交前已核对原创勾选':'')+
     [stepText(item),progressText(item),declarationText(item),item.platformStatus].filter(Boolean).map(s=>' · '+esc(s)).join('')+
     (item.id?' '+esc(item.id):'')+(/^https:\/\/(?:www\.bilibili\.com|channels\.weixin\.qq\.com|www\.kuaishou\.com)\//.test(item.url)?'　<a target="_blank" rel="noopener noreferrer" href="'+esc(item.url)+'">查看作品 ↗</a>':''):'';
  }
  if(rb&&item?.err==='ai_declaration_unverified'&&Array.isArray(item.aiTrace)){
    const steps=item.aiTrace.filter(s=>Object.hasOwn(aiStages,s)).map(s=>aiStages[s]);
    if(steps.length>1){
      const trail=document.createElement('div');trail.className='hint';
      trail.textContent='声明操作记录　'+steps.join(' → ');rb.append(trail);
    }
  }
  if(rb&&item&&!item.protected&&!item.globalConflict&&item.state==='confirmation_required'){
    const action=document.createElement('div');action.className='nextStep';
    action.textContent=item.uploadAttempted===false
      ? '已在原生页投稿可直接登记。仅在确认未提交且无同稿后，才可用「清空发布状态」单独解锁本平台。'
      : '先在原编辑页核对并补齐。若已在平台提交，请在下方登记结果，勿重新上传。';
    rb.append(action);
    if((active==='douyin' && (visibilityStop(item)||['fields','cover','editor','verify_fields'].includes(item.stage))) ||
       (active==='tencent' && item.stage==='dedup' && item.uploadAttempted===false))assistOriginal(rb,item,active);
  }
  if(item?.manualStatus&&rb){
    const note=item.priorStage?' · 原工具停在'+(stepNames[item.priorStage]||item.priorStage)+
      (item.priorDetail?'（'+item.priorDetail+'）':'')+(item.priorUploadAttempted===false?'，未上传':'')+(item.priorAiAttempted===false?'，未执行 AI 声明':''):
      item.kind==='native'?' · 在原生页面独立完成，无自动投稿回执':'';
    const meta=document.createElement('div');meta.className='hint';
    meta.textContent='登记时间 '+new Date(item.recordedAt*1000).toLocaleString('zh-CN')+note+' · 未核验平台实时状态';
    rb.append(meta);
    if(item.kind==='native'){
      const hint=document.createElement('div');hint.className='nextStep';
      hint.textContent='平台作品标题为「'+item.title+'」。下方为资料包识别内容，仅供参考。';
      rb.append(hint);
    }
  }
  $('manualOpen').hidden=!(item?.manualToken||nativeTokens[active])||!!item?.globalConflict;
  $('manualOpen').textContent=nativeTokens[active]?'已在原生页投稿？登记结果':'已在平台提交？登记结果';
  $('review').hidden=ai||!item?.canReview;
  $('review').textContent=reviewing?'正在核对作品…':item?.retryToken?'重新核对作品':'核对视频号作品';
  document.querySelectorAll('#editor input,#editor select,#editor button,#editor textarea,#video select').forEach(el=>{
    const exception=el.closest('#receipt .copyRepair')||el.closest('#video')||el.id==='review'||el.id==='manualOpen'||(el.id==='originalChoice'&&item?.canReview);
    el.disabled=blocked||(!exception&&locked(active))||(['title','copyChoice'].includes(el.id)&&!!item?.canReview);
  });
  const issuesFor=p=>actionOf(p)==='restore'?[]:needs(p,actionOf(p));
  const problems=needs(active);
  $('needs').textContent=locked(active)||actionOf(active)==='restore'?'':problems.join(' · ');
  if(needs(active,'prepare').length||!info.video)$('onePrep').disabled=true;
  if(problems.length||!info.video)$('onePub').disabled=true;
  for(const option of document.querySelectorAll('.operation input'))
    option.checked=selected.has(active)&&option.value===actionOf(active);
  $('actionHint').textContent=locked(active)?'已有回执，已锁定。请先核对原稿。':!selected.has(active)?'选择一项会勾选本平台，点击下方「执行」后才开始。':{
    prepare:'上传并填写，停在平台编辑页，不会点击发布。',
    publish:'点击执行会自动发布。未核实的内容会停在编辑页。',
    restore:'恢复本平台最初识别的文案、封面及设置，不上传、不删除回执。'
  }[actionOf(active)];
  if($('insertDisclosure'))$('insertDisclosure').hidden=!!forms[active].desc.trim();
  const chosen=env.order.filter(p=>selected.has(p));
  const remote=chosen.filter(p=>actionOf(p)!=='restore');
  const missing=chosen.filter(p=>issuesFor(p).length);
  $('batchNeeds').textContent=missing.map(p=>env.labels[p]+' · '+issuesFor(p).join('，')).join('　');
  $('count').textContent='已选 '+chosen.length+' 个平台';
  $('scope').textContent=chosen.map(p=>env.labels[p]+' · '+actionName[actionOf(p)]).join('　｜　')||
    (env.order.some(locked)?'已有回执的平台已锁定，请核对原稿，勿重复上传':'选择平台操作，或勾选平台默认仅填表');
  const mixed=remote.includes('tencent')&&results.tencent?.retryToken&&remote.length>1;
  if(mixed)$('batchNeeds').textContent='恢复视频号任务时请单独操作';
  $('scope').classList.toggle('attention',remote.some(p=>actionOf(p)==='publish'));
  $('execute').disabled=blocked||!chosen.length||!!missing.length||!!mixed||!info.video;
  $('dry').disabled=blocked||!info.video;
  $('dry').textContent=selected.size?'离线检查':'四端离线检查';
  $('progress').hidden=!task;
  $('logs').textContent=task?.logs.join('\n')||'正在校验素材…';
}
// Local-only helpers: never operate the creator tab, discard a receipt, or
// imply that rescanned copy is what the platform saved.
function assistOriginal(rb,item,p){
  const form=forms[p], scan=info.scan;
  const box=document.createElement('div');box.className='copyRepair';
  const hint=document.createElement('div');hint.className='hint';
  const title=item.title||form.title;
  hint.textContent='回执标题「'+title+'」。正文、话题和封面取自当前资料，请核对。复制封面路径后，在选图窗口按 ⌘⇧G 粘贴。';
  const buttons=document.createElement('div');
  const copy=(label,value)=>{
    if(!value)return;
    const el=document.createElement('button');el.type='button';el.className='copyLocal';el.textContent='复制'+label;
    el.onclick=safe(async()=>{
      if(info?.scan!==scan||$('dir').value!==info.dir||active!==p)throw Error('素材已变化，请重新识别');
      try{await navigator.clipboard.writeText(value);}
      catch{throw Error('无法自动复制，请手动复制 '+value);}
      el.textContent='已复制'+label;
    });
    buttons.append(el);
  };
  copy('标题',title);
  copy('正文和话题',[form.desc||(p==='douyin'?title:''),splitTags(form.tags).map(t=>'#'+t).join(' ')].filter(Boolean).join(' '));
  for(const [label,file] of [['竖封面路径',form.cover],['横封面路径',form.landscape]]){
    if(file&&info.covers.some(c=>c.file===file))copy(label,file);
  }
  box.append(hint,buttons);rb.append(box);
}
function initial(p){
  const {title,desc,tags,cover,landscape}=info.platforms[p];
  return {copyFile:info.platforms[p].copyFile||null,title:results[p]?.canReview?results[p].title:title,desc,tags:showTags(tags),cover,landscape,extra:p==='bilibili'?{categoryName:'',declaration:ai?'含AI生成内容':''}:p==='douyin'?{mount:'none'}:p==='tencent'?{originalChoice:ai?'ask':'auto'}:{}};
}
async function refresh(init=false){
  const n=++seq, key=info?.sha256;
  const d=await api('/api/status?key='+(key||''));
  if(n!==seq||info?.sha256!==key)return;
  if(d.version!==document.querySelector('header small').textContent){
    resetToken=null;busy=true;update();message('本地程序已更新。请保留未保存的文字，另开本地工作台并重新识别素材。');return;
  }
  results=d.results;nativeTokens=d.nativeTokens||{};task=d.task;busy=d.busy;resetToken=d.resetToken;
  if(ai&&results.tencent?.canReview){
    delete results.tencent.retryToken;delete results.tencent.canReview;
    results.tencent.detail='已有原创任务回执。AI 生成稿不能沿用该重试，请先核对原稿。';
  }
  if(init){
    // Returning to an interrupted video must not preselect unrelated platforms.
    actions={};selected=new Set();
    if(!selected.size&&results.tencent?.retryToken)selected.add('tencent');
  }
  for(const p of selected)if(locked(p)){selected.delete(p);delete actions[p];}
  if(init){
    active=env.order.find(p=>results[p]?.canReview)||env.order.find(p=>results[p]&&!good(results[p].state))||[...selected][0]||'douyin';
    forms=Object.fromEntries(env.order.map(p=>[p,initial(p)]));
    editor();
  }else update();
}
async function scan(dir,video){
  if(pending||busy||clearing||$('clearDialog').open||$('manualDialog').open||$('movieDialog').open)return;
  $('clearResult').hidden=true;
  pending=true;$('scan').textContent='正在识别…';update();
  $('player').querySelector('video')?.pause();
  try{
    const d=await api('/api/scan',{dir,video});
    info=d.info;
    $('dir').value=info.dir;
    ai=info.aiGenerated===true;
    mediaOverview();
    await refresh(true);
    $('overview').hidden=$('workspace').hidden=false;$('empty').hidden=true;
    history.replaceState(null,'','/?dir='+encodeURIComponent(info.dir)+(video?'&video='+encodeURIComponent(video):''));
  }catch(e){
    info=null;$('player').replaceChildren();$('overview').hidden=$('workspace').hidden=true;$('empty').hidden=false;throw e;
  }finally{pending=false;$('scan').textContent='识别素材';update();}
}
async function start(mode,platforms){
  if(pending||busy||clearing||!info.video||!platforms.length)return;
  if($('dir').value!==info.dir)throw Error('路径已改变，请先重新识别');
  const restoring=mode==='dry'?[]:platforms.filter(p=>actionOf(p)==='restore');
  platforms=platforms.filter(p=>!restoring.includes(p));
  const modes=new Set(platforms.map(actionOf));
  if(mode!=='dry')mode=modes.size>1?'mixed':actionOf(platforms[0]);
  const targets={};
  const retryToken=mode!=='dry'&&platforms.includes('tencent')?results.tencent?.retryToken:undefined;
  if(retryToken&&platforms.length!==1)throw Error('恢复视频号时请单独操作');
  for(const p of platforms){
    const action=mode==='dry'?'dry':actionOf(p);
    const form=forms[p],extra=form.extra;
    if(mode!=='dry'&&locked(p))throw Error(env.labels[p]+'已有回执');
    if([...form.title].length>env.rules[p].titleMax)
      throw Error(env.labels[p]+'标题超过'+env.rules[p].titleMax+'字，请缩短后再操作');
    if(p==='douyin'){
      if(extra.mount==='location'&&!extra.location?.trim())throw Error('请填写位置名称');
      if(extra.mount==='product'&&!['productId','productSearch','productPrice','productStores','promotionTitle'].every(k=>extra[k]?.trim()))throw Error('请填写全部团购信息');
    }
    const tags=form.tags.split(/[\s#＃,，、]+/u).filter(Boolean);
    if((info.isPackage||p==='bilibili'||mode!=='dry')&&needs(p,action).length)throw Error(env.labels[p]+' · '+needs(p,action).join('，'));
    targets[p]={...form,tags,...(mode==='mixed'?{action}:{})};
  }
  if(mode!=='dry'){
    for(const p of restoring){forms[p]=initial(p);selected.delete(p);delete actions[p];}
    if(restoring.length){
      editor();
      $('clearResult').textContent=restoring.map(p=>env.labels[p]).join('、')+'已恢复识别内容，未上传。';
      $('clearResult').hidden=false;
    }
    if(!platforms.length)return;
  }
  if(!restoring.length)$('clearResult').hidden=true;
  starting=pending=true;resetToken=null;update();
  try{await api('/api/run',{scan:info.scan,mode,targets,retryToken,aiGenerated:ai});}
  finally{starting=pending=false;if(!clearing)await refresh();update();}
}
$('tabs').onclick=e=>{
  const p=e.target.closest('[data-tab]')?.dataset.tab;
  if(p){message();active=p;editor();}
};
$('tabs').onchange=e=>{
  const p=e.target.dataset.select;
  if(!p)return;
  message();
  if(e.target.checked)selected.add(p);else {selected.delete(p);delete actions[p];}
  update();
};
$('clearJobs').onclick=safe(openClear);
$('manualCancel').onclick=()=>$('manualDialog').close();
$('manualDialog').onclose=()=>{manualPlan=null;};
$('nativeTitle').oninput=manualCheck;
$('manualStatus').onchange=$('manualAck').onchange=manualCheck;
$('manualSave').onclick=safe(saveManual);
$('clearCancel').onclick=()=>$('clearDialog').close();
$('clearDialog').onclose=()=>{clearPlan=null;};
$('clearOne').onclick=safe(()=>clearJobs(false));
$('clearAll').onclick=safe(()=>clearJobs(true));
$('dry').onclick=safe(()=>start('dry',selected.size?[...selected]:env.order));
$('execute').onclick=safe(()=>start('execute',env.order.filter(p=>selected.has(p))));
$('scan').onclick=safe(()=>scan($('dir').value));
$('dir').onkeydown=e=>{if(e.key==='Enter')$('scan').click();};
$('pick').onclick=safe(async()=>{const d=await api('/api/pick',{});if(d.dir)await scan(d.dir);});
$('check').onclick=safe(async()=>{
  loginSnapshot=null;pending=true;update();$('login').hidden=false;$('login').textContent='正在右侧标签页逐个平台检查…';
  try{
    loginSnapshot=await api('/api/check',{});
    renderLogin();
  }catch(e){$('login').textContent='登录检测已停止';throw e;}finally{pending=false;update();}
});
window.ondragover=e=>e.preventDefault();
window.ondrop=safe(async e=>{
  e.preventDefault();
  const v=e.dataTransfer.getData('text/uri-list')||e.dataTransfer.getData('text/plain');
  if(v.startsWith('file://'))await scan(decodeURIComponent(new URL(v).pathname));
  else if(v.startsWith('/'))await scan(v);
  else $('pick').click();
});
await safe(async()=>{
  env=await api('/api/env');
  if(!env.env.ok)message(env.env.problems.join('，'));
  const q=new URLSearchParams(location.search);
  if(q.get('dir'))await scan(q.get('dir'),q.get('video'));
  setInterval(async()=>{
    if((pending&&!starting)||clearing)return;
    try{await refresh();}catch(e){busy=true;update();message(e.message);}
  },2000);
})();
