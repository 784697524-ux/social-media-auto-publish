// Only operates on the supplied, authorized editor. No navigation or backend fallback.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

export function coverPlan(args) {
  if (args.thumbnail && args.thumbnailPortrait &&
      path.resolve(args.thumbnail) !== path.resolve(args.thumbnailPortrait))
    throw new Error('竖版封面参数冲突');
  const result = [];
  for (const [ratio, file] of [['4:3', args.thumbnailLandscape], ['3:4', args.thumbnailPortrait || args.thumbnail]]) {
    if (!file) continue;
    const data = fs.readFileSync(file);
    const png = data.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
    const jpeg = data.subarray(0, 3).toString('hex') === 'ffd8ff';
    if (!(png && /\.png$/i.test(file) || jpeg && /\.jpe?g$/i.test(file)))
      throw new Error(ratio + ' 封面格式不符，请用 JPEG 或 PNG');
    // Reject an accidental swap of the two aspect ratios before touching the editor.
    const [width, height] = imageSize(data, png);
    const [w, h] = ratio.split(':').map(Number);
    if (!width || !height || Math.abs(width * h - height * w) > Math.max(w, h))
      throw new Error(ratio + ' 封面比例不符');
    result.push({ratio, file, name:path.basename(file), bytes:data.length, sha256:sha(data),
      mime:png ? 'image/png' : 'image/jpeg', width, height});
  }
  return result;
}

function imageSize(data, png) {
  if (png && data.length >= 24 && data.toString('ascii', 12, 16) === 'IHDR')
    return [data.readUInt32BE(16), data.readUInt32BE(20)];
  for (let p = 2; !png && p + 4 <= data.length && data[p] === 255;) {
    if (data[p+1] === 255) { p++; continue; }
    const marker = data[p+1], size = data.readUInt16BE(p+2);
    if (size < 2 || p + 2 + size > data.length || marker === 0xda || marker === 0xd9) break;
    if (size >= 8 && [0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker))
      return [data.readUInt16BE(p+7), data.readUInt16BE(p+5)];
    p += 2 + size;
  }
  throw new Error('封面尺寸无法读取');
}

// Self-contained function, serialized into the existing editor by OpenCLI.
async function coverUI({action, ratio, key, name, mime, sha256, bytes, cropDone, title}) {
  if(location.origin+location.pathname!=='https://channels.weixin.qq.com/platform/post/create')
    throw new Error('封面编辑页已变化，未继续操作');
  const root = document.querySelector('wujie-app')?.shadowRoot ||
    document.querySelector('iframe')?.contentDocument || document;
  if(title){
    const inputs=root.querySelectorAll('input[placeholder*="短标题"]');
    if(inputs.length!==1 || inputs[0].value.trim()!==title.trim())
      throw Error('封面操作前短标题已变化，未继续操作');
  }
  const W = (root.ownerDocument || root).defaultView;
  const visible = el => {
    const box = el.getBoundingClientRect(), css = W.getComputedStyle(el);
    return box.width > 0 && box.height > 0 && css.display !== 'none' && css.visibility !== 'hidden' && css.opacity !== '0';
  };
  const all = (parent, selector) => [...parent.querySelectorAll(selector)].filter(visible);
  const text = el => (el.innerText || el.textContent || '').replace(/\s/g,'').replace(/：/g,':');
  const unique = (items, label) => {
    if (items.length > 1) throw new Error(label + '不唯一');
    return items[0];
  };
  const hex = async buf => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',buf)),
    b => b.toString(16).padStart(2,'0')).join('');
  const landscape = ratio === '4:3';
  const dlgSelector = '.weui-desktop-dialog,[role="dialog"],[role="alertdialog"],.ant-modal';
  const dialogs = all(root, dlgSelector).filter(d => !all(d, dlgSelector).length);
  const busy = el => /生成中|加载中|上传中|处理中|转码中/.test(text(el)) ||
    el.getAttribute('aria-busy') === 'true' || all(el, '[aria-busy="true"]').length > 0 ||
    all(el, '[role="progressbar"]').some(p =>
      Number(p.getAttribute('aria-valuenow') || 0) < Number(p.getAttribute('aria-valuemax') || 100));
  const findEntry = aspect => {
    const isWide = aspect === '4:3';
    const other = isWide ? '3:4' : '4:3';
    let targets = all(root, isWide ? '.horizontal-cover-wrap' : '.vertical-cover-wrap');
    if (!targets.length) targets = all(root, '[class*="cover-wrap"]').filter(el =>
      text(el).includes(aspect) && !text(el).includes(other) && !el.closest(dlgSelector));
    const entry = unique(targets, aspect + '封面入口');
    if (entry && text(entry).includes(other)) throw new Error('封面入口比例冲突');
    return entry;
  };
  if (action === 'layout') {
    if (dialogs.length) return null;
    const portrait = findEntry('3:4'), wide = findEntry('4:3');
    if (wide) return 'both';
    return portrait && !busy(portrait) && !portrait.matches(':disabled,[aria-disabled="true"]') ? 'portrait' : null;
  }
  if (dialogs.some(d=>/声明原创|同意|授权|扫码|实名|确认发表|确认发布/.test(text(d))))
    throw new Error('封面编辑出现其他弹窗，已停止');
  const crop = unique(dialogs.filter(d => text(d).includes('裁剪封面图') &&
    !d.querySelector('.single-cover-uploader-wrap')), '裁剪窗口');
  const editors = dialogs.filter(d => {
    const t = text(d);
    if (d === crop || (landscape ? /编辑个人主页卡片/.test(t) : /编辑(视频号)?动态封面/.test(t))) return false;
    return /编辑(视频号动态封面|动态封面|个人主页卡片|封面)/.test(t) ||
      !!d.querySelector('.single-cover-uploader-wrap input[type=file]');
  });
  const editor = unique(editors, '封面编辑窗口');
  if (dialogs.some(d => d !== crop && d !== editor))
    throw new Error('封面编辑出现其他弹窗，已停止');
  if (action === 'open' || action === 'preview') {
    if (dialogs.length) return null;
    const entry = findEntry(ratio);
    if (!entry || busy(entry) || entry.matches(':disabled,[aria-disabled="true"]')) return null;
    // Hash only actual previews. A changed background, icon or auto-generated
    // 9:16 frame cannot by itself confirm the requested 3:4 / 4:3 cover.
    const values = all(entry,'img').filter(i => i.complete && i.naturalWidth > 0 && i.naturalHeight > 0)
      .map(i => ({src:i.currentSrc || i.src, width:i.naturalWidth, height:i.naturalHeight}));
    for (const c of all(entry,'canvas')) {
      if (c.width && c.height) { try { values.push({src:c.toDataURL(),width:c.width,height:c.height}); } catch {} }
    }
    const images = values.filter(i => i.src && (action === 'open' ||
      Math.abs(i.width / i.height - (landscape ? 4/3 : 3/4)) <= 0.02));
    if (action === 'preview' && !images.length) return null;
    const hashes = await Promise.all([...new Set(images.map(i=>i.src))].map(s => hex(new TextEncoder().encode(s))));
    if (action === 'open') {
      if (!entry.isConnected || busy(entry) || all(root,dlgSelector).length) return null;
      entry.click();
      return {hashes:hashes.sort()};
    }
    unique(hashes, '封面预览');
    const {width,height} = images[0];
    return {hashes:hashes.sort(),width,height};
  }
  if (action === 'input' || action === 'assign') {
    if (!editor || crop) return false;
    const input = unique([...editor.querySelectorAll('.single-cover-uploader-wrap input[type=file]')], '封面文件框');
    if (!input || input.disabled) return false;
    const allowed = input.accept.toLowerCase().split(',').map(x => x.trim());
    if (input.accept && !allowed.some(type => ['image/*','*/*',mime,...(mime==='image/png'?['.png']:['.jpeg','.jpg','image/jpg'])].includes(type)))
      throw new Error('封面文件框不接受指定图片格式');
    if (action === 'input') return true;
    const file = new W.File(window[key], name, {type:mime});
    if (file.size !== bytes || await hex(await file.arrayBuffer()) !== sha256)
      throw new Error('封面传输校验失败');
    if (!input.isConnected) throw new Error('封面文件框已变更');
    const dt = new W.DataTransfer();
    dt.items.add(file);
    input.files = dt.files;
    if (input.files.length !== 1 || input.files[0].name !== name || input.files[0].size !== bytes)
      throw new Error('封面文件未写入');
    input.dispatchEvent(new W.Event('change', {bubbles:true}));
    return true;
  }
  if (action === 'save') {
    const dialog = crop || editor;
    if (!dialog || (crop && cropDone)) return null;
    if (/上传失败|上传出错|格式错误|图片不符合|尺寸不符合/.test(text(dialog)))
      throw new Error(ratio + ' 封面被拒绝');
    if (busy(dialog)) return null;
    const buttons = all(dialog,'button')
      .filter(b => b.closest(dlgSelector) === dialog && /^(确认|确定|保存)$/.test(text(b)) &&
        !b.disabled && b.getAttribute('aria-disabled') !== 'true' && !/disabled/.test(b.className));
    const btn = unique(buttons, '封面确认按钮');
    if (!btn) return null;
    btn.click();
    return crop ? 'cropped' : 'saved';
  }
  throw new Error('未知的封面操作');
}

// A shared pair can adapt to the portrait-only form. An explicit pair is binding.
export async function selectTencentCovers(page, plan, auto, {sleep=delay}={}) {
  if (auto !== true || !plan.some(p=>p.ratio==='4:3') || !plan.some(p=>p.ratio==='3:4')) return plan;
  let stable = 0;
  for (let n=0; n<30; n++) {
    const layout = await page.evaluate(coverUI,{action:'layout'});
    if (layout === 'both') return plan;
    stable = layout === 'portrait' ? stable+1 : 0;
    if (stable >= 6) return plan.filter(p=>p.ratio==='3:4');
    await sleep(500);
  }
  return plan;
}

export async function setTencentCovers(page, plan, {sleep=delay, attempts=80, title}={}) {
  const results = [];
  for (const spec of plan) {
    const {ratio, file, ...info} = spec;
    const key = '__cover_' + randomUUID().replaceAll('-','');
    const ui = (action,extra={}) => {
      const arg = {action,ratio,key,title,...extra};
      if (['open','assign','save'].includes(action) && typeof page.evaluateOnce === 'function')
        return page.evaluateOnce(`(${coverUI.toString()})(${JSON.stringify(arg)})`);
      return page.evaluate(coverUI,arg);
    };
    const poll = async (fn, stage) => {
      for (let n=0; n<attempts; n++) {
        const result = await fn();
        if (result) return result;
        await sleep(500);
      }
      throw new Error(ratio + ' 封面未验证 ' + stage);
    };
    const data = fs.readFileSync(file);
    if (sha(data) !== info.sha256) throw new Error('封面文件在准备后发生变化');
    let before = await poll(() => ui('open'), '编辑入口');
    let waits = 0, opens = 1;
    await poll(async () => {
      if (await ui('input',{mime:info.mime})) return true;
      // The first click can be ignored while the server finishes processing.
      // Reopen only if no dialog is visible. Never retry file assignment or save.
      if (++waits % 24 === 0 && opens < 3) {
        const again = await ui('open');
        if (again) { before = again; opens++; }
      }
      return false;
    }, '图片上传控件');
    await page.evaluate(k => {
      if(location.origin+location.pathname!=='https://channels.weixin.qq.com/platform/post/create')
        throw new Error('封面编辑页已变化');
      window[k]=[];return true;
    },key);
    try {
      for (let offset=0; offset<data.length; offset+=65536) {
        await page.evaluate(({key,index,b64}) => {
          if (location.origin+location.pathname!=='https://channels.weixin.qq.com/platform/post/create' ||
              !Array.isArray(window[key])) throw new Error('上传窗口已失效');
          window[key][index] = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
          return true;
        }, {key,index:offset/65536,b64:data.subarray(offset,offset+65536).toString('base64')});
      }
      if (!await ui('assign',info)) throw new Error('未写入指定封面');
    } finally {
      await page.evaluate(k => {delete window[k]; return true;}, key);
    }
    await sleep(1200);
    let cropDone=false;
    await poll(async() => {
      const state = await ui('save',{cropDone});
      if (state === 'cropped') cropDone = true;
      return state === 'saved';
    }, '裁剪或保存');
    let last = '';
    const preview = await poll(async () => {
      const now = await ui('preview');
      const hashes = now?.hashes || [];
      const changed = hashes.some(h => !before.hashes.includes(h));
      const signature = JSON.stringify([hashes,now?.width,now?.height]);
      const stable = changed && last === signature;
      last = signature;
      return stable ? now : null;
    }, '保存后预览未更新、比例不符或弹窗未关闭');
    results.push({ratio,...info,preview:preview.hashes,preview_width:preview.width,
      preview_height:preview.height,preview_verified:true});
  }
  return results;
}

export async function verifyTencentCovers(page, plan, covers) {
  if (plan.length !== covers.length) throw new Error('封面数量不一致');
  for (const spec of plan) {
    const record = covers.find(c => c.ratio === spec.ratio);
    const current = await page.evaluate(coverUI,{action:'preview',ratio:spec.ratio});
    if (!record?.preview_verified || record.sha256 !== spec.sha256 || !current?.hashes?.length ||
        current.width !== record.preview_width || current.height !== record.preview_height ||
        current.hashes.join(',') !== record.preview.join(','))
      throw new Error(spec.ratio + ' 封面被重置或预览失效');
  }
}
