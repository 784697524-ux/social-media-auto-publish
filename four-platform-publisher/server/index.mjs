import {publisherAnchor} from '../runtime/uploader/opencli_backend/adjacent_tab.mjs';
import {checkLogins,loginPages} from '../runtime/uploader/opencli_backend/check_bridge.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {PLATFORM_RULES} from './scan.mjs';
import {localScan,scanning,stopScan} from './local-scan.mjs';
import {preview,checkMedia,addCover} from './media.mjs';
import {buildPayload,launch,checkEnv,digest,receipts,PLATFORM_ORDER,PLATFORM_LABEL,
  resetSnapshot,archiveJob,stopWorker,confirmManual,nativeTokens} from './publish.mjs';

const ROOT=fileURLToPath(new URL('../',import.meta.url));
const VERSION='2.6.0';
const accountLinks=Object.fromEntries(PLATFORM_ORDER.map(p=>[p,loginPages[p][0]]));
const STATE=process.env.MC_STATE_DIR||ROOT;
const WEB=path.join(ROOT,'web');
const PREFERRED_PORT=Number(process.env.MC_PORT||51800);
const run=promisify(execFile);
const scans=new Map(),history=new Map();
const mime={'/index.html':'text/html','/app.js':'text/javascript','/style.css':'text/css'};
const environment=checkEnv();
let busy=null;
const controls=new WeakMap();
let exiting=false;
async function readBody(req){
  let body='';
  req.setEncoding('utf8');
  for await(const chunk of req){
    body+=chunk;
    if(body.length>128000)throw Error('请求过大');
  }
  return JSON.parse(body||'{}');
}
const server=http.createServer(async(req,res)=>{
  function json(data,status=200){
    res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});
    res.end(JSON.stringify(data));
  }
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'");
  const host='127.0.0.1:'+server.address().port;
  if(req.headers.host!==host||(req.headers.origin&&req.headers.origin!=='http://'+host)||
    (req.method==='POST'&&(!/^application\/json\b/i.test(req.headers['content-type']||'')||req.headers['x-publisher']!=='2'))){
    return json({ok:false,err:'请从新版应用发起请求，旧页面请刷新'},403);
  }
  try{
    const url=new URL(req.url,'http://'+host),route=url.pathname;
    if(exiting)return json({ok:false,err:'服务正在停止'},503);
    if(['GET','HEAD'].includes(req.method)&&['/api/cover','/api/video'].includes(route)){
      return preview(req,res,scans.get(url.searchParams.get('scan')),route==='/api/video'?undefined:url.searchParams.get('i'));
    }
    if(req.method==='GET'){
      if(route==='/api/health')return json({ok:true,version:VERSION,pid:process.pid,running:!!busy||scanning()});
      if(route==='/api/env')return json({ok:true,env:environment,rules:PLATFORM_RULES,order:PLATFORM_ORDER,labels:PLATFORM_LABEL,accountLinks});
      if(route==='/api/status'){
        const key=url.searchParams.get('key');
        const task=history.get(key);
        const results=key?receipts(key):{};
        const resetToken=key&&!Object.values(results).some(r=>r.resetBlocked)?resetSnapshot(key,task).token:undefined;
        return json({ok:true,version:VERSION,busy:!!busy,task,resetToken,results,nativeTokens:key?nativeTokens(key,results):{}});
      }
      const file=route==='/'?'/index.html':route;
      if(Object.hasOwn(mime,file)){
        res.setHeader('Content-Type',mime[file]+'; charset=utf-8');
        return res.end(fs.readFileSync(path.join(WEB,file)));
      }
    }
    if(req.method!=='POST')return json({ok:false,err:'地址无效'},404);
    const body=await readBody(req);
    if(route==='/api/scan'){
      const dir=String(body.dir||'').trim().replace(/^["']|["']$/g,'');
      if(scanning())return json({ok:false,err:'正在识别另一份素材，请稍候'},409);
      if(body.video!=null&&typeof body.video!=='string')throw Error('请选择已识别的成片');
      const info=await localScan(dir,body.video);
      info.scan=randomUUID();
      if(scans.size>=50)scans.delete(scans.keys().next().value);
      scans.set(info.scan,info);
      return json({ok:true,info});
    }
    if(route==='/api/reset'){
      const info=scans.get(body.scan),key=info?.sha256;
      if(!key)throw Error('请先重新识别要清空的视频');
      const {platforms}=body,task=history.get(key);
      if(!Array.isArray(platforms)||![1,PLATFORM_ORDER.length].includes(platforms.length)||
         new Set(platforms).size!==platforms.length||platforms.some(p=>!PLATFORM_ORDER.includes(p)))
        throw Error('请指定一个平台或全部四个平台');
      if(busy&&busy!==task)return json({ok:false,err:'有其他操作正在运行，未清空'},409);
      if(Object.values(receipts(key)).some(r=>r.resetBlocked))
        return json({ok:false,err:'本地回执不完整或归属不明，请先核对，未清空'},409);
      const current=receipts(key);
      if(platforms.some(p=>current[p]?.protected))
        return json({ok:false,err:'包含本人确认过的作品，不能清空。可单独处理其他平台。'},409);
      const snapshot=resetSnapshot(key,task);
      const changed=()=>json({ok:false,err:'任务状态已改变，请核对后再清空'},409);
      if(snapshot.token!==body.resetToken)return changed();
      const stopping=!!task?.running;
      if(stopping&&(busy!==task||!controls.has(task)||platforms.length!==PLATFORM_ORDER.length))
        return json({ok:false,err:'运行中的任务需整批停止后清空'},409);
      busy='reset';
      try{
        if(stopping){
          await stopWorker(controls.get(task));
          task.running=false;
          task.logs.push('已停止本地任务，已发给平台的请求无法撤回。');
        }
        if(await digest(info.video)!==key)throw Error('原片已改变，未清空记录，请重新识别');
        if(resetSnapshot(key,task).summary!==snapshot.summary)return changed();
        const result=await archiveJob(key,platforms,snapshot.summary);
        if(task&&task.targets.some(p=>platforms.includes(p)))history.delete(key);
        return json({ok:true,...result,stopped:stopping});
      }finally{
        busy=task?.running?task:null;
      }
    }
    if(busy)return json({ok:false,err:'另一个任务正在运行，请等待结束'},409);
    if(route==='/api/confirm-manual'){
      const info=scans.get(body.scan),key=info?.sha256;
      const {platform,status,manualToken}=body;
      if(!key||body.acknowledged!==true||!PLATFORM_ORDER.includes(platform)||typeof manualToken!=='string'||
         req.headers.origin!=='http://'+host)return json({ok:false,err:'请先识别视频并核对平台作品'},400);
      const native=body.native===true;
      if(native&&typeof body.title!=='string')return json({ok:false,err:'请确认平台作品名称'},400);
      if(!manualToken||(native?nativeTokens(key)[platform]:receipts(key)[platform]?.manualToken)!==manualToken)
        return json({ok:false,err:'待确认的原回执已变化，请重新核对'},409);
      busy='manual';
      try{
        if(await digest(info.video)!==key)throw Error('原片已改变，请重新识别');
        const result=await confirmManual(key,platform,status,manualToken,native?body.title:null);
        const task=history.get(key);
        if(task&&!task.running&&task.targets.includes(platform))
          task.logs.push(PLATFORM_LABEL[platform]+' · 已追加本人确认，以上为原自动操作记录。');
        return json({ok:true,result});
      }finally{busy=null;}
    }
    if(route==='/api/pick'||route==='/api/pick-cover'){
      const cover=route==='/api/pick-cover',info=scans.get(body.scan);
      if(cover&&(!info||typeof body.wide!=='boolean'))throw Error('请选择素材和封面比例');
      const script=cover?'POSIX path of (choose file of type {"public.png", "public.jpeg"} with prompt "选择'+
        (body.wide?'4:3 横':'3:4 竖')+'封面，仅本次使用")':'POSIX path of (choose folder with prompt "选择素材文件夹")';
      try{
        const {stdout}=await run('/usr/bin/osascript',['-e',script],{timeout:120000});
        if(cover){
          const i=addCover(info,stdout.trim(),body.wide);
          return json({ok:true,i,cover:info.covers[i]});
        }
        return json({ok:true,dir:stdout.trim()});
      }catch(e){if(e.stderr?.includes('-128'))return json({ok:false,cancelled:true});throw e;}
    }
    if(!environment.ok)throw Error(environment.problems.join('，'));
    const anchor=()=>publisherAnchor('http://'+host,body.tabMarker);
    if(route==='/api/check'){
      busy='check';
      try{
        const accounts={};
        const status=await checkLogins(PLATFORM_ORDER,await anchor(),accounts);
        return json({ok:true,status,accounts,checkedAt:Date.now()});
      }finally{busy=null;}
    }
    if(route==='/api/review-tencent'){
      const info=scans.get(body.scan);
      if(!info?.sha256||!receipts(info.sha256).tencent?.canReview)throw Error('请重新识别并核对视频号回执');
      busy='review';
      try{
        await launch({mode:'review',video:info.video,sha256:info.sha256},()=>{},await anchor());
        return json({ok:true,results:receipts(info.sha256)});
      }finally{busy=null;}
    }
    if(route==='/api/run'){
      const info=scans.get(body.scan);
      if(!info)throw Error('识别记录已过期，请重新识别');
      const payload=buildPayload(info,body);
      checkMedia(info,body.targets);
      const key=info.sha256;
      const task={id:randomUUID(),mode:payload.mode,targets:Object.keys(payload.targets),running:true,logs:[]};
      const control={cancelled:false};
      controls.set(task,control);
      history.set(key,task);
      busy=task;
      let opener;
      try{
        if(payload.mode!=='dry')opener=await anchor();
        checkMedia(info,body.targets);
      }
      catch(error){
        if(!control.cancelled){
          task.running=false;task.logs.push(error.message);
          if(busy===task)busy=null;
          throw error;
        }
      }
      if(control.cancelled)return json({ok:true,cancelled:true});
      json({ok:true,id:task.id},202);
      control.finished=launch(payload,line=>task.logs.push(line),opener,control).then(result=>{
        if(control.cancelled)return;
        task.passed=result.passed;
        task.logs.push(payload.mode==='dry'?(result.passed?'离线检查通过，未上传，未核实账号与线上声明':'离线检查未通过，未上传'):
          result.passed?'本次操作结束，请查看各平台回执':'部分平台未完成，请查看平台详情');
      }).catch(e=>{
        if(!control.cancelled){task.error=e.message;task.logs.push(e.message);}
      }).finally(()=>{task.running=false;if(busy===task)busy=null;});
      return;
    }
    return json({ok:false,err:'旧版接口已停用，请刷新页面'},404);
  }catch(e){return json({ok:false,err:e.message},400);}
});
let tryPort = PREFERRED_PORT;
let tries = 0;
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE' && tries < 20) {
    tries++; tryPort++;
    setTimeout(() => server.listen(tryPort, '127.0.0.1'), 100);
  } else {
    console.error('启动失败:', e.message);
    process.exit(1);
  }
});

server.listen(tryPort, '127.0.0.1', () => {
  const port = server.address().port;
  console.log('MC_PORT=' + port);
  console.log('READY http://127.0.0.1:' + port);

  // 自己写端口文件，供 launcher 判断服务是否在跑
  try {
    fs.writeFileSync(path.join(STATE, '.port'), String(port));
    fs.writeFileSync(path.join(STATE, '.pid'), String(process.pid));
  } catch (e) {
    console.error('写端口文件失败:', e.message);
  }
});

// 退出时清理
function cleanup() {
  try { if(fs.readFileSync(path.join(STATE, ".pid"), "utf8") !== String(process.pid))return; } catch {return;}
  try { fs.unlinkSync(path.join(STATE, '.port')); } catch { }
  try { fs.unlinkSync(path.join(STATE, '.pid')); } catch { }
}
async function shutdown(){
  if(exiting)return;
  exiting=true;
  stopScan();
  server.close();
  const control=controls.get(busy);
  if(control)await stopWorker(control).catch(e=>console.error(e.message));
  // Allow a pending reset to finish archiving while its Python lock is held.
  while(busy==='reset'||busy==='manual')await new Promise(resolve=>setTimeout(resolve,40));
  cleanup();process.exit(0);
}
process.on('SIGTERM',shutdown);
process.on('SIGINT',shutdown);
process.on('exit', cleanup);
