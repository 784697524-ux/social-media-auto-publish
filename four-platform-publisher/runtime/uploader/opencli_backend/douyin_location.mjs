/**
 * 抖音挂位置（POI）：在发布编辑页绑定门店位置。
 *
 * 移植自映序 location_picker.py，改用 opencli 的 evaluate 做 DOM 查询。
 * 关键约束：位置与团购互斥，不能同时挂。
 */

const log = (m) => console.error('[poi] ' + m);

/** 仅用于回读，兼容抖音展示时的格式变化。 */
function norm(s) {
  return String(s || '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();
}

/** 关闭弹层 */
async function dismissPopovers(page) {
  await page.evaluate(() => {
    document.querySelectorAll('.shepherd-element,.shepherd-modal-overlay-container').forEach((e) => {
      try { e.remove(); } catch (err) {}
    });
    // 按 Escape 关闭下拉
    const ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true });
    document.body.dispatchEvent(ev);
  });
  await new Promise((r) => setTimeout(r, 500));
}

/** 把「添加标签」的第 index 个选择器设为指定值 */
async function selectAddTagValue(page, index, optionText) {
  // 1. 检查当前值
  const cur = await page.evaluate((args) => {
    const { idx } = args;
    const all = Array.from(document.querySelectorAll('*'));
    const label = all.find((e) => (e.textContent || '').trim() === '添加标签' && e.children.length === 0);
    if (!label) return null;
    const seen = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
    while (walker.nextNode()) {
      const el = walker.currentNode;
      if (el.classList && el.classList.contains('semi-select') && el.offsetParent !== null) {
        if (label.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) seen.push(el);
      }
    }
    const target = seen[idx - 1];
    if (!target) return null;
    return { text: (target.innerText || '').split('\n')[0].trim() };
  }, { idx: index });

  if (!cur) return false;
  if (cur.text.includes(optionText)) {
    log(`第${index}个选择器已是「${optionText}」`);
    return true;
  }

  // 2. 点击展开
  await page.evaluate((args) => {
    const { idx } = args;
    const all = Array.from(document.querySelectorAll('*'));
    const label = all.find((e) => (e.textContent || '').trim() === '添加标签' && e.children.length === 0);
    if (!label) return;
    const seen = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
    while (walker.nextNode()) {
      const el = walker.currentNode;
      if (el.classList && el.classList.contains('semi-select') && el.offsetParent !== null) {
        if (label.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) seen.push(el);
      }
    }
    const target = seen[idx - 1];
    if (target) target.click();
  }, { idx: index });
  await new Promise((r) => setTimeout(r, 800));

  // 3. 点选项
  const clicked = await page.evaluate((opt) => {
    const pools = [
      ...document.querySelectorAll('[role=option]'),
      ...document.querySelectorAll('.semi-select-option'),
      ...document.querySelectorAll('.semi-portal *'),
      ...document.querySelectorAll('.semi-popover *'),
    ];
    for (const el of pools) {
      if (el.offsetParent === null) continue;
      const t = (el.textContent || '').trim();
      if (t === opt && el.children.length === 0) {
        el.click();
        return true;
      }
    }
    return false;
  }, optionText);
  log(`选「${optionText}」: ${clicked}`);
  await new Promise((r) => setTimeout(r, 800));
  return clicked;
}

/** 打开位置搜索框 */
async function openLocationSearch(page) {
  // 只展开地理位置，不依赖下拉框在页面上的序号。
  const opened = await page.evaluate(() => {
    const all = Array.from(document.querySelectorAll('*'));
    const label = all.find((e) => (e.textContent || '').trim() === '添加标签' && e.children.length === 0);
    if (!label) return { ok: false, err: 'no label' };
    const seen = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
    while (walker.nextNode()) {
      const el = walker.currentNode;
      if (el.classList && el.classList.contains('semi-select') && el.offsetParent !== null) {
        if (label.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) seen.push(el);
      }
    }
    // 优先找文本为「输入地理位置」的 select（第 2 个通常就是）
    const locSelect = seen.find(el => (el.innerText || '').includes('输入地理位置'));
    if (locSelect) { locSelect.click(); return { ok: true, via: 'location-select' }; }
    // 回退：找位置输入框
    const inp = Array.from(document.querySelectorAll('input')).find((i) => {
      const ph = i.placeholder || '';
      return /输入城市\+位置名称搜索|输入相关位置|输入地理位置/.test(ph) && i.offsetParent !== null;
    });
    if (inp) { inp.click(); return { ok: true, via: 'input' }; }
    return { ok: false, err: 'no location trigger' };
  });
  log('打开位置搜索: ' + JSON.stringify(opened));
  if (!opened.ok) throw new Error(opened.err);
  await new Promise((r) => setTimeout(r, 1500));
  return opened.via;
}

/** 切换到「国内」tab（全国搜索） */
async function switchDomestic(page) {
  const r = await page.evaluate(() => {
    // tab 通常是「本地 / 国内 / 国际」
    const cands = Array.from(document.querySelectorAll('*')).filter((e) => {
      const t = (e.textContent || '').trim();
      return t === '国内' && e.offsetParent !== null && e.children.length === 0;
    });
    if (!cands.length) return { ok: false, err: 'no domestic tab' };
    // 取最内层的那个
    const tab = cands[cands.length - 1];
    const before = tab.className || '';
    tab.click();
    return { ok: true, before: String(before).slice(0, 60) };
  });
  log('切换国内: ' + JSON.stringify(r));
  await new Promise((res) => setTimeout(res, 1500));

  // 验证是否切到国内（检查 tab 的选中态）
  const verified = await page.evaluate(() => {
    const tabs = Array.from(document.querySelectorAll('*')).filter((e) => {
      const t = (e.textContent || '').trim();
      return ['本地', '国内', '国际'].includes(t) && e.offsetParent !== null && e.children.length === 0;
    });
    return tabs.map((t) => ({
      name: (t.textContent || '').trim(),
      cls: String(t.className || '').slice(0, 80),
      active: /active|selected|checked/i.test(String(t.className || '')),
    }));
  });
  log('tab 状态: ' + JSON.stringify(verified));
  const domestic = verified.find((t) => t.name === '国内');
  return !!(domestic && domestic.active) || r.ok;
}

/** 输入搜索词并等待候选 */
async function typeLocationQuery(page, query) {
  // 找可见的位置输入框
  const typed = await page.evaluate((kw) => {
    // 先找「输入地理位置」select 内部的 input
    const all = Array.from(document.querySelectorAll('*'));
    const label = all.find(e => (e.textContent || '').trim() === '添加标签' && e.children.length === 0);
    let selInput = null;
    if (label) {
      const seen = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
      while (walker.nextNode()) {
        const el = walker.currentNode;
        if (el.classList && el.classList.contains('semi-select') && el.offsetParent !== null) {
          if (label.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) seen.push(el);
        }
      }
      const locSel = seen.find(el => (el.innerText || '').includes('输入地理位置'));
      if (locSel) selInput = locSel.querySelector('input');
    }
    const panel = '.semi-select-dropdown,.semi-popover,[role=listbox]';
    const inputs = Array.from(document.querySelectorAll('input')).filter(i => i.offsetParent !== null);
    const named = inputs.filter(i => /输入城市\+位置名称搜索|输入相关位置|输入地理位置|搜索位置|位置名称/.test(i.placeholder));
    const search = inputs.filter(i => /搜索/.test(i.placeholder) && i.closest?.(panel));
    const active = document.activeElement;
    const input = inputs.includes(selInput) ? selInput : named.length === 1 ? named[0]
      : search.length === 1 ? search[0] : inputs.includes(active) && active.closest?.(panel) ? active : null;
    if (!input) return {ok:false};
    input.focus();
    // 指向本次实际输入的控件，防止标题与店名相同时跟错下拉菜单。
    for (const el of inputs) el.removeAttribute?.('data-mc-poi-input');
    input.setAttribute?.('data-mc-poi-input','');
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, kw);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return {ok:true, val:input.value};
  }, query);
  log(`输入「${query}」: ` + JSON.stringify(typed));
  if (!typed.ok) return false;
  await new Promise((r) => setTimeout(r, 3000));
  return true;
}

/** 在同一轮 DOM 查询中按抖音原顺序选店。仅连续两次匹配同一行时点击。 */
function locationCandidate({query, previous, first}) {
  const inputs = Array.from(document.querySelectorAll('input')).filter(el =>
    el.offsetParent !== null && String(el.value || '').trim() === query);
  const input = inputs.find(el => el.hasAttribute?.('data-mc-poi-input')) ||
    inputs.find(el => /地理位置|位置名称|输入相关位置|搜索位置/.test(el.placeholder));
  if (!input) return null;
  const control = input.closest?.('[aria-controls],[aria-owns]');
  const listId = control?.getAttribute('aria-controls') || control?.getAttribute('aria-owns');
  const panel = '.semi-select-dropdown,.semi-popover,[role=listbox]';
  let root = (listId && document.getElementById(listId)) || input.closest?.(panel);
  if (!root && input.hasAttribute?.('data-mc-poi-input') &&
      input.closest?.('.semi-select-open.semi-select-filterable')) {
    // 新版在独立 portal 中显示城市栏和门店。输入框没有 aria-controls，也没有国内标签。
    const menus = [...document.querySelectorAll('.semi-popover [role=listbox],.semi-select-dropdown [role=listbox]')]
      .filter(list=>list.getClientRects().length && !list.closest('[aria-hidden=true],[hidden],[inert]') &&
        getComputedStyle(list).visibility==='visible' &&
        list.querySelector('[role=option] [class*="address-"], .semi-select-option [class*="location-"]'));
    if (menus.length!==1) return null;
    root=menus[0];
  }
  if (!root) {
    // 有些版本把列表挂在页面底部，输入框与弹层不在同一棵子树。
    const tabs = Array.from(document.querySelectorAll('*')).filter(el =>
      !el.children.length && el.textContent.trim() === '国内' && el.offsetParent !== null);
    const menus = new Set(tabs.map(el => el.closest(panel + ',.semi-portal')).filter(Boolean));
    if (menus.size !== 1) return null;
    [root] = menus;
  }
  const visible = el => el.offsetParent !== null && !el.hidden &&
    !el.closest?.('[hidden],[aria-hidden="true"],[inert]') &&
    !['hidden','collapse'].includes(el.ownerDocument?.defaultView?.getComputedStyle(el).visibility);
  const enabled = el => !el.disabled && el.getAttribute?.('aria-disabled') !== 'true' &&
    !/disabled/.test(String(el.className || '')) && !el.closest?.('[aria-disabled="true"]');
  if (root.getAttribute?.('aria-busy') === 'true' ||
      Array.from(root.querySelectorAll('[aria-busy="true"],.semi-spin-spinning')).some(visible)) return null;

  const selector = '.semi-select-option,[role=option]';
  let rows = Array.from(root.querySelectorAll(selector)).filter(visible);
  if (!rows.length) {
    // 旧版自绘菜单没有 option 标记，只接受最内层的多行地点行，跳过整个列表及标签栏。
    const multiline = el => (el.innerText || '').trim().includes('\n');
    rows = Array.from(root.querySelectorAll('.semi-popover *, .semi-portal *'))
      .filter(el => visible(el) && multiline(el) && !Array.from(el.children).some(multiline));
  }
  const candidates = [];
  for (const el of rows) {
    if (!enabled(el) || el.querySelector?.(selector)) continue;
    const raw = (el.innerText || '').trim();
    const [line, ...detail] = raw.split('\n').map(l => l.trim()).filter(Boolean);
    const name=el.querySelector?.('[class^="name-"]')?.innerText?.trim()||line;
    const address=el.querySelector?.('[class^="address-"]')?.innerText?.trim()||detail.join(' ');
    if (!name || /^(本地|国内|国际|为你推荐|搜索结果|附近位置|历史记录|搜索历史|清空|加载中|搜索中|正在搜索|暂无(?:相关)?(?:位置|结果|数据)|无匹配结果|未找到相关位置)[：:….\s]*$/.test(name)) continue;
    candidates.push({el, name, address, raw:name+'\n'+address});
  }
  const exact = candidates.find(row => row.name === query);
  const choice = first ? candidates[0] : exact || candidates[0];
  if (!choice) return null;
  const match = choice===exact ? 'exact' : 'first_result';
  const {name, address, raw} = choice;
  const clicked = previous?.raw === raw && previous?.match === match;
  if (clicked) {
    input.removeAttribute?.('data-mc-poi-input');
    choice.el.click();
  }
  return {name, address, raw, match, clicked};
}

async function chooseLocation(page, query, first) {
  let previous = null;
  for (let attempt = 0; attempt < 24; attempt++) {
    const arg = {query, previous, first};
    // 一旦可能产生点击，禁止浏览器桥在通信不确定时自动重放。
    const result = previous && typeof page.evaluateOnce === 'function'
      ? await page.evaluateOnce('(' + locationCandidate.toString() + ')(' + JSON.stringify(arg) + ')')
      : await page.evaluate(locationCandidate, arg);
    if (result?.clicked) return result;
    previous = result;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error('位置「' + query + '」未找到可用候选或结果仍在变化');
}

/** 回读已选位置 */
async function verifyLocation(page, expectedName) {
  const r = await page.evaluate(() => {
    const all = Array.from(document.querySelectorAll('*'));
    const label = all.find((e) => (e.textContent || '').trim() === '添加标签' && e.children.length === 0);
    if (!label) return { ok: false, err: 'no label' };
    const seen = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
    while (walker.nextNode()) {
      const el = walker.currentNode;
      if (el.classList && el.classList.contains('semi-select') && el.offsetParent !== null) {
        if (label.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) seen.push(el);
      }
    }
    const labels = seen.map((s) => {
      if (s.getAttribute?.('aria-expanded') === 'true' || s.querySelector?.('[aria-expanded="true"]')) return '';
      return (s.innerText || '').split('\n')[0].trim();
    });
    return { ok: true, labels };
  });
  if (!r.ok) throw new Error(r.err);

  const n = norm(expectedName);
  const kind = r.labels.indexOf('位置');
  if (kind < 0) {
    throw new Error(`回读失败：标签区无「位置」，实际=${r.labels.join('/')}`);
  }
  const selected = r.labels[kind + 1];
  if (norm(selected) !== n) throw new Error('回读失败：已选位置与搜索结果不一致');
  return { ok:true, selected, labels:r.labels };
}

/** 只用填写的位置全名搜索。地址仅用于回执，不影响选店。 */
export async function attachLocation(page, loc, {order}={}) {
  const name = typeof loc?.name === 'string' ? loc.name.trim() : '';
  if (!name) throw new Error('位置名称不能为空');
  log('开始挂位置: ' + name);
  await dismissPopovers(page);
  if (!await selectAddTagValue(page, 1, '位置')) throw new Error('无法把添加标签切到「位置」');
  await openLocationSearch(page);
  log('国内 tab: ' + await switchDomestic(page));
  await new Promise(resolve => setTimeout(resolve, 800));
  if (!await typeLocationQuery(page, name)) throw new Error('未找到位置搜索框');
  const chosen = await chooseLocation(page, name, order==='first');
  log('选中候选: ' + chosen.name + ' (' + chosen.match + ')');
  await new Promise(resolve => setTimeout(resolve, 2000));
  const verify = await verifyLocation(page, chosen.name);
  log('回读: ' + JSON.stringify(verify));
  return {ok:true, name:chosen.name, address:chosen.address, match:chosen.match, verified:true};
}
