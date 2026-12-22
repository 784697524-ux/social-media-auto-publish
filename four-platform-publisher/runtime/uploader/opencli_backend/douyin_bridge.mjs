import {ensureAi, verifyAi, guardedAiSubmit, AI_BLOCKED, aiIssue} from './ai_declaration.mjs';
import {SideBridge} from './adjacent_tab.mjs';
import { foregroundDouyin as foreground } from './foreground.mjs';
import { validateFields, fillDouyin, setDouyinCovers, verifyDouyinText } from './media_fields.mjs';
/**
 * 抖音发布桥接：通过 opencli 复用已登录的 Chrome，上传并单次点击发布。
 *
 * 用法:
 *   node douyin_bridge.mjs <参数JSON文件>
 *
 * 参数 JSON:
 *   { file, title, desc, tags[], thumbnail?, session, contextId }
 *
 * 输出: 最后一行打印 RESULT:{...} 供 Python 解析
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { attachProduct } from './douyin_product_tag.mjs';
import { attachLocation } from './douyin_location.mjs';
import { loadOpencli } from './opencli_loader.mjs';
import { resolveContextId } from './opencli_profile.mjs';

const UPLOAD_URL = 'https://creator.douyin.com/creator-micro/content/upload';
const CHUNK = 256 * 1024;

function out(obj) {
  console.log('RESULT:' + JSON.stringify(obj));
}

function log(msg) {
  console.error('[bridge] ' + msg);
}

// OpenCLI evaluate() can repeat a function when navigation interrupts its
// acknowledgement. Use evaluateOnce for this action and never repeat a click.
function clickPublish() {
  if (location.origin!=='https://creator.douyin.com') return false;
  const buttons = [...document.querySelectorAll('button')].filter(b=>{
    const box = b.getBoundingClientRect();
    return box.height>0 && box.width>0 && (b.textContent || '').trim()==='发布';
  });
  if (buttons.length!==1) return false;
  const button=buttons[0];
  if (button.disabled || button.getAttribute('aria-disabled')==='true') return false;
  button.click();
  return true;
}

async function uploadFile(page, filePath) {
  const buf = fs.readFileSync(filePath);
  const name = filePath.split('/').pop();
  const total = Math.ceil(buf.length / CHUNK);
  log(`上传 ${name} (${buf.length} 字节, ${total} 块)`);

  await page.evaluate(() => {
    window.__U = { parts: [] };
    window.__push = (b64) => {
      const bin = atob(b64);
      const u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      window.__U.parts.push(u8);
      return window.__U.parts.length;
    };
    return 1;
  });

  for (let i = 0; i < total; i++) {
    const slice = buf.subarray(i * CHUNK, Math.min((i + 1) * CHUNK, buf.length));
    await page.evaluate((b) => window.__push(b), slice.toString('base64'));
    if ((i + 1) % 20 === 0) log(`  ${i + 1}/${total}`);
  }

  const res = await page.evaluate((args) => {
    const inp = document.querySelector(args.sel);
    if (!inp) return { ok: false, err: 'no file input' };
    const f = new File(window.__U.parts, args.name, { type: args.type });
    const dt = new DataTransfer();
    dt.items.add(f);
    inp.files = dt.files;
    inp.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, bytes: f.size, name: f.name };
  }, {
    sel: 'input[type="file"]',
    name,
    type: name.endsWith('.mp4') ? 'video/mp4' : 'image/jpeg',
  });

  log('注入结果: ' + JSON.stringify(res));
  return res;
}

export async function runDouyin(page, args, wait = ms => new Promise(resolve=>setTimeout(resolve,ms)), overrides = {}) {
  const ui = {foreground, fillDouyin, setDouyinCovers, verifyDouyinText, attachProduct, attachLocation, ...overrides};
  let attempted=false, fields;
  const stopped=(stage,err,detail)=>({ok:false,submitted:false,err,stage,confirmation_required:true,
    upload_attempted:!args.resume,ai_attempted:false,fields,
    detail:detail+'。未点击发布，请在原抖音编辑页核对，勿重复上传。'});
  try {
    validateFields(args,'douyin');
    if (!args.prepareOnly && typeof page.evaluateOnce!=='function') throw new Error('当前 OpenCLI 不支持单次发布');
    const hasProduct = args.product && args.product.id;
    const suppliedName = typeof args.location==='string' ? args.location : args.location?.name;
    const locationName = typeof suppliedName==='string' ? suppliedName.trim() : '';
    if(args.location!=null && !locationName)
      return {ok:false, submitted:false, err:'location_missing', detail:'请填写位置名称'};
    const hasLocation = !!locationName;
    if (hasProduct && hasLocation)
      return {ok:false, submitted:false, err:'product_location_conflict', detail:'抖音不支持同时挂位置和团购，请二选一'};

    if (!args.resume) {
      // Wait just for the upload control. No login, risk or work-list probe.
      for(let i=0;i<120;i++){
        if(await page.evaluate(()=>!!document.querySelector('input[type=file]')))break;
        if(i===119)return {ok:false,submitted:false,err:'upload_control_missing',detail:'未出现上传入口，请查看原标签页'};
        await wait(250);
      }
      const up = await uploadFile(page,args.file);
      if (!up.ok) return {ok:false,submitted:false,err:'upload_failed',detail:up.err};
    }
    let composerReady = false;
    for (let i = 0; i < 120; i++) {
      composerReady = await page.evaluate(()=>Array.from(document.querySelectorAll('input')).some(el=>
        (el.placeholder || '').includes('作品标题')));
      if (composerReady) break;
      await wait(1000);
    }
    if (!composerReady) return stopped('editor','composer_timeout','未检测到作品标题框，尚未填写文案和封面');
    try{
      await ui.foreground(page,wait);
    }catch(e){
      const code=['editor_not_visible','editor_changed','editor_not_ready'].includes(e.code)?e.code:'editor_unavailable';
      return stopped(code==='editor_not_visible'?'editor_visibility':'editor',code,
        String(e.message||e).slice(0,80)+'。尚未填写标题、正文、话题和封面');
    }
    try{
      fields=await ui.fillDouyin(page,args);
    }catch(e){
      return stopped('fields','fields_unverified','文案未核实，封面尚未开始。'+String(e.message||e).slice(0,90));
    }
    try {
      const cover = await ui.setDouyinCovers(page,args,wait);
      fields = {...fields,cover};
    } catch (e) {
      // The video is already in the editor. A failed cover is not a reason
      // to upload the video again, nor to continue to the publish button.
      const next=hasLocation?'位置还未处理。':hasProduct && !args.prepareOnly?'团购还未处理。':'';
      return {ok:false,submitted:false,err:'cover_unverified',stage:'cover',
        confirmation_required:true,confirmation_kind:'douyin_cover',
        fields:{...fields,cover:e.covers||[],pending_cover:e.label},
        detail:'未点击发布。'+next+'请在原抖音页核对，勿重复上传。'+String(e.message||e).slice(0,140)};
    }
    try{await ui.verifyDouyinText(page,args);}
    catch(e){return stopped('verify_fields','fields_unverified','设置封面后文案回读失败。'+String(e.message||e).slice(0,90));}

    let productResult = null, locationResult = null;
    // 仅填表时按用户选择填写位置，仍然不挂团购。
    if (hasProduct && !args.prepareOnly) {
      try {
        productResult = await ui.attachProduct(page, args.product, {timeout:10000});
      } catch (e) {
        return {ok:false,submitted:false,err:'product_tag_failed',detail:e.message.slice(0,300),fields};
      }
    }
    if (hasLocation) {
      const loc = {name:locationName};
      try {
        locationResult = await ui.attachLocation(page, loc, {order:'first'});
        if (locationResult?.verified !== true || locationResult.ok === false ||
            typeof locationResult.name !== 'string' || !locationResult.name.trim()) {
          throw new Error('未能从抖音位置栏确认已选门店');
        }
      } catch (e) {
        return {ok:false,submitted:false,err:'location_tag_failed',fields,
          detail:'位置未确认，请在原抖音页核对，勿重复上传。'+String(e?.message || e).slice(0,155)};
      }
    }

    const issue=await ensureAi(page,'douyin',args,fields,wait);
    if(issue)return {...issue,location:locationResult};
    if(productResult || hasLocation || args.aiGenerated===true)await ui.verifyDouyinText(page,args);
    if (args.prepareOnly) {
      const changed=await verifyAi(page,'douyin',args,fields);
      if(changed)return {...changed,location:locationResult};
      return {ok:true,prepared_only:true,submitted:false,fields,
        ...(locationResult ? {location:locationResult} : {})};
    }
    attempted=true;
    const clicked=args.aiGenerated===true
      ? await guardedAiSubmit(page,'douyin',args,'('+clickPublish.toString()+')()')
      : await page.evaluateOnce(clickPublish);
    if(clicked===AI_BLOCKED)return {...aiIssue(fields),location:locationResult};
    if (clicked===false) return {ok:false,submitted:false,err:'publish_click_failed',fields};
    if (clicked!==true) throw new Error('未确认发布按钮的点击结果');

    // A click is not an acceptance receipt. Never open or read the works list.
    const sent={clicked:true,fields,product:productResult,location:locationResult};
    for(let i=0;i<5;i++){
      await wait(250);
      const msg=await page.evaluate(()=>{
        if(location.origin!=='https://creator.douyin.com' ||
          !/^\/creator-micro\/content\/(post|upload)(\/|$)/.test(location.pathname))return 'left';
        const text=document.body.innerText;
        if(/接收短信验证码|选择其他验证方式|为确保是本人操作/.test(text))return 'manual';
        if([...document.querySelectorAll('[role=alert],.semi-toast')].some(el=>/发布失败|上传失败/.test(el.innerText)))return 'failed';
        return '';
      });
      if(msg==='left') break;
      if(msg==='manual')return {...sent,ok:false,submitted:null,err:'submission_uncertain',
        identity_required:true,detail:'请在原标签页完成本人验证，不要再次点击发布'};
      if(msg==='failed')return {...sent,ok:false,submitted:null,err:'submission_uncertain',detail:'平台提示失败，保留原任务，勿重发'};
    }
    return {...sent,ok:true,submitted:null,stage:'clicked',note:'已点击发布，未查询作品列表或审核结果'};
  } catch (e) {
    return {ok:false,submitted:attempted?null:false,err:attempted?'submission_uncertain':'not_submitted',
      detail:String(e.message || e).slice(0,200)+(attempted?'，已保留现场，勿重复发布':''),fields};
  }
}

async function main() {
  let bridge,result;
  try {
    const args = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
    validateFields(args,'douyin');
    const {setDaemonCommandTimeoutSeconds} = await loadOpencli();
    setDaemonCommandTimeoutSeconds(1800);
    bridge = new SideBridge();
    const page = await bridge.connect({
      session:args.session || 'sau-douyin',contextId:resolveContextId(args.contextId),
      idleTimeout:1800000,
    },UPLOAD_URL,{resume:args.resume,keep:args.prepareOnly});
    result = await runDouyin(page,args);
  } catch (e) {
    result={ok:false,submitted:false,err:'not_submitted',detail:String(e.message || e).slice(0,200)};
  } finally {
    if (bridge) {try {await bridge.close();} catch {}}
  }
  out(result);
  if (!result.ok) process.exitCode=1;
}
if (process.argv[1] && import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href) await main();
