/**
 * 抖音团购挂载：在发布编辑页绑定精确的团购商品。
 *
 * 移植自映序 douyin_product_tag.py，改用 opencli 的 evaluate 做 DOM 查询。
 * 保留原有的三重核验：商品 ID、售价、门店数。
 */

const log = (m) => console.error('[tag] ' + m);

/** 校验商品清单字段 */
export function validateProduct(p) {
  const need = ['id', 'title', 'search', 'price', 'stores', 'promotion_title'];
  if (!p || typeof p !== 'object') throw new Error('product 必须是对象');
  for (const k of need) {
    if (!(k in p)) throw new Error(`product 缺少字段: ${k}`);
  }
  if (!/^[0-9]{10,24}$/.test(String(p.id))) throw new Error('product.id 必须是 10-24 位数字');
  for (const k of ['search', 'price', 'promotion_title']) {
    if (typeof p[k] !== 'string' || !p[k].trim()) throw new Error(`product.${k} 必须是非空字符串`);
  }
  // title 可为空：为空时用 search 词匹配唯一候选，并在运行时回填
  if (!/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,2})?$/.test(p.price)) throw new Error('product.price 必须是十进制价格');
  if (!Number.isInteger(p.stores) || p.stores < 1) throw new Error('product.stores 必须是正整数');
  if (p.promotion_title.length > 10) throw new Error('团购推广标题不得超过 10 字');
  if (p.promotion_title.includes(p.id)) throw new Error('推广标题不得含商品 ID');
  return p;
}

/** 在编辑页挂载团购商品 */
export async function attachProduct(page, product, options = {}) {
  const timeout = options.timeout || 7000;
  validateProduct(product);
  log(`准备挂载: ${product.title} (ID ${product.id}, ¥${product.price}, ${product.stores}家店)`);

  // 1. 找到「添加标签」区域的选择器
  const step1 = await page.evaluate(() => {
    // 找包含「添加标签」文字的表单项
    const findLabelRow = () => {
      const all = Array.from(document.querySelectorAll('*'));
      for (const el of all) {
        const t = (el.textContent || '').trim();
        if (t === '添加标签' && el.children.length === 0) {
          // 从它的父级往上找，找到包含 semi-select 的容器
          let p = el.parentElement;
          for (let i = 0; i < 4 && p; i++) {
            const sel = p.querySelector('.semi-select');
            if (sel) return sel;
            p = p.parentElement;
          }
        }
      }
      return null;
    };
    const sel = findLabelRow();
    if (!sel) return { ok: false, err: '找不到添加标签区' };
    const text = (sel.innerText || '').split('\n')[0].trim();
    return { ok: true, text };
  });
  log('标签区: ' + JSON.stringify(step1));
  if (!step1.ok) throw new Error(step1.err);

  // 2. 若当前不是「团购」，切换过去
  if (step1.text !== '团购') {
    await page.evaluate(() => {
      const sel = (() => {
        const all = Array.from(document.querySelectorAll('*'));
        for (const el of all) {
          const t = (el.textContent || '').trim();
          if (t === '添加标签' && el.children.length === 0) {
            let p = el.parentElement;
            for (let i = 0; i < 4 && p; i++) {
              const s = p.querySelector('.semi-select');
              if (s) return s;
              p = p.parentElement;
            }
          }
        }
        return null;
      })();
      if (sel) sel.click();
    });
    await new Promise((r) => setTimeout(r, 1200));

    const picked = await page.evaluate(() => {
      const opts = Array.from(document.querySelectorAll('.semi-select-option, [role=option], li'));
      const target = opts.find((o) => (o.textContent || '').trim() === '团购' && o.offsetParent !== null);
      if (target) { target.click(); return true; }
      return false;
    });
    log('切换到团购: ' + picked);
    if (!picked) throw new Error('无法切换到团购标签');
    await new Promise((r) => setTimeout(r, 1500));
  }

  // 3. 点开商品选择器
  const opened = await page.evaluate(() => {
    const el = Array.from(document.querySelectorAll('*'))
      .find((e) => (e.textContent || '').trim() === '请选择团购商品' && e.offsetParent !== null && e.children.length === 0);
    if (el) { el.click(); return true; }
    return false;
  });
  log('打开商品选择器: ' + opened);
  if (!opened) throw new Error('找不到「请选择团购商品」入口');
  await new Promise((r) => setTimeout(r, 2000));

  // 4. 搜索商品（先用 search 词，失败再用 id）
  const searchOnce = async (keyword) => {
    // 诊断：列出所有可见输入框
    const diag = await page.evaluate(() => {
      return Array.from(document.querySelectorAll('input')).filter((i) => i.offsetParent !== null).map((i) => {
        const r = i.getBoundingClientRect();
        return { ph: (i.placeholder || '').slice(0, 20), val: (i.value || '').slice(0, 15), w: Math.round(r.width), x: Math.round(r.x), y: Math.round(r.y) };
      }).filter((x) => x.w > 50);
    });
    log('可见输入框: ' + JSON.stringify(diag).slice(0, 400));

    // 主动找团购搜索输入框（不依赖 activeElement）
    const typed = await page.evaluate((kw) => {
      let inp = null;

      // 方案 1（最可靠）：semi-input 且宽度在 300-400 之间（商品搜索框）
      const byWidth = Array.from(document.querySelectorAll('input.semi-input')).filter((i) => {
        if (i.offsetParent === null) return false;
        const w = i.getBoundingClientRect().width;
        return w > 300 && w < 400;
      });
      if (byWidth.length) inp = byWidth[0];

      // 方案 2：找「请选择团购商品」附近的 input
      if (!inp) {
        const hint = Array.from(document.querySelectorAll('*'))
          .find((e) => (e.textContent || '').trim() === '请选择团购商品' && e.children.length === 0);
        if (hint) {
          let p = hint.parentElement;
          for (let i = 0; i < 4 && p; i++) {
            const f = p.querySelector('input');
            if (f && f.offsetParent !== null && f.getBoundingClientRect().width > 100) { inp = f; break; }
            p = p.parentElement;
          }
        }
      }

      // 方案 3：弹层内第一个可见 input
      if (!inp) {
        const popup = document.querySelector('.semi-popover, .semi-portal, [role=listbox]');
        const inPopup = popup ? Array.from(popup.querySelectorAll('input')).filter((i) => i.offsetParent !== null) : [];
        if (inPopup.length) inp = inPopup[0];
      }

      if (!inp) return { ok: false, err: 'no input' };
      inp.focus();
      inp.click();
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(inp, kw);
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.dispatchEvent(new Event('change', { bubbles: true }));
      // 部分组件需要 keyup 才触发搜索
      inp.dispatchEvent(new KeyboardEvent('keyup', { key: 'a', bubbles: true }));
      return { ok: true, val: inp.value, ph: inp.placeholder };
    }, keyword);
    log(`输入搜索词「${keyword}」: ` + JSON.stringify(typed));
    // 轮询等待搜索结果出现
    for (let i = 0; i < 15; i++) {
      await new Promise((r) => setTimeout(r, 800));
      const n = await page.evaluate(() => {
        const cards = Array.from(document.querySelectorAll('[class*="spu-item"]')).filter((e) => e.offsetParent !== null);
        const inp = Array.from(document.querySelectorAll('input.semi-input'))
          .find((x) => x.offsetParent !== null && Math.round(x.getBoundingClientRect().width) > 300 && Math.round(x.getBoundingClientRect().width) < 400);
        return { cards: cards.length, inputVal: inp ? inp.value : '' };
      });
      if (n.cards > 0 && n.inputVal) { log(`搜索就绪: ${n.cards} 个卡片, 输入框="${n.inputVal}"`); break; }
      if (i === 14) log(`搜索超时: ${n.cards} 个卡片, 输入框="${n.inputVal}"`);
    }

    // 统计候选数量（按商品卡片计，不依赖标题）
    return await page.evaluate((kw) => {
      const cards = Array.from(document.querySelectorAll('[class*="spu-item"]')).filter((e) => e.offsetParent !== null);
      if (cards.length) {
        return {
          count: cards.length,
          cards: cards.slice(0, 5).map((c) => (c.innerText || '').slice(0, 80)),
        };
      }
      // 回退：统计选项
      const opts = Array.from(document.querySelectorAll('[role=option], .semi-select-option'))
        .filter((e) => e.offsetParent !== null);
      return { count: opts.length, cards: opts.slice(0, 5).map((o) => (o.innerText || '').slice(0, 80)) };
    }, keyword);
  };

  // 4.5 执行搜索
  let found = await searchOnce(product.search);
  log(`搜索「${product.search}」→ ${found.count} 个候选`);
  if (found.count === 0) {
    found = await searchOnce(product.id);
    log(`搜索 ID → ${found.count} 个候选`);
  }
  if (found.count === 0) {
    throw new Error(`团购搜索无结果（关键词「${product.search}」和 ID 均未返回商品）`);
  }
  await new Promise((r) => setTimeout(r, 1500));

  // title 为空时，从页面回填实际标题（用 fiber 读，与后续校验同源）
  if (!product.title) {
    const cards = await page.evaluate(() => {
      const list = Array.from(document.querySelectorAll('[class*="spu-item"]')).filter((e) => e.offsetParent !== null);
      return list.map((c) => {
        let title = '', id = '', price = null, stores = null;
        try {
          const key = Object.keys(c).find((k) => k.startsWith('__reactFiber'));
          if (key) {
            let fiber = c[key];
            for (let d = 0; fiber && d < 6; fiber = fiber.return, d++) {
              const data = fiber.memoizedProps?.data;
              if (!data) continue;
              const t = data.spu_name || data.spuName || data.title || data.name;
              if (!t) continue;
              title = String(t);
              const rid = data.spu_id ?? data.spuId ?? data.product_id ?? data.productId ?? data.id;
              if (rid != null) id = String(rid);
              price = data.actualPrice ?? data.price ?? null;
              stores = data.poiCount ?? data.poi_count ?? null;
              break;
            }
          }
        } catch (e) {}
        if (!title) {
          title = (c.innerText || '').split('\n')[0].trim();
        }
        return { title, id, price, stores };
      }).filter((x) => x.title);
    });

    log(`搜索返回 ${cards.length} 个商品`);
    if (!cards.length) throw new Error('搜索无结果');

    // 优先按 ID 精确匹配
    let picked = cards.find((c) => c.id === String(product.id));
    if (!picked) {
      // 退回按 search 词匹配标题
      picked = cards.find((c) => c.title.includes(product.search));
    }
    if (!picked) {
      log('候选列表: ' + JSON.stringify(cards.slice(0, 5)));
      throw new Error(`未找到 ID ${product.id} 或标题含「${product.search}」的商品`);
    }
    product.title = picked.title;
    log(`回填: ${picked.title} (ID ${picked.id}, ¥${picked.price}, ${picked.stores}家店)`);

    // 校验 ID
    if (picked.id && picked.id !== String(product.id)) {
      throw new Error(`商品 ID 不符：页面 ${picked.id}，期望 ${product.id}`);
    }
    // 校验价格
    if (picked.price != null && Number(picked.price) !== Number(product.price)) {
      throw new Error(`商品价格不符：页面 ¥${picked.price}，期望 ¥${product.price}`);
    }
    // 校验门店数
    if (picked.stores != null && Number(picked.stores) !== Number(product.stores)) {
      throw new Error(`商品门店数不符：页面 ${picked.stores}，期望 ${product.stores}`);
    }
  }

  // 5. 校验候选卡片的 ID / 价格 / 门店数
  const evidence = await page.evaluate((args) => {
    const { title, price, stores } = args;
    const node = Array.from(document.querySelectorAll('*'))
      .find((e) => (e.textContent || '').trim() === title && e.offsetParent !== null && e.children.length === 0);
    if (!node) return { ok: false, err: '候选消失' };

    // 向上找卡片容器
    let card = node;
    for (let i = 0; i < 5 && card; i++) {
      if ((card.textContent || '').includes(title) && (card.textContent || '').length > title.length + 5) break;
      card = card.parentElement;
    }
    const cardText = card ? (card.textContent || '') : '';

    // 从 React fiber 读结构化数据
    const ids = [];
    let optPrice = null, optStores = null;
    try {
      const row = node.closest('[class*="spu-item"]') || card;
      if (row) {
        const key = Object.keys(row).find((k) => k.startsWith('__reactFiber'));
        if (key) {
          let fiber = row[key];
          for (let d = 0; fiber && d < 6; fiber = fiber.return, d++) {
            const data = fiber.memoizedProps?.data;
            if (!data) continue;
            const names = [data.spu_name, data.spuName, data.title, data.name];
            if (!names.includes(title)) continue;
            const rawId = data.spu_id ?? data.spuId ?? data.product_id ?? data.productId ?? data.id;
            if (rawId != null) ids.push(String(rawId));
            optPrice = data.actualPrice ?? null;
            optStores = data.poiCount ?? data.poi_count ?? null;
          }
        }
      }
    } catch (e) {}

    // 从 DOM 属性读 ID
    for (let n = node, i = 0; n && i < 4; n = n.parentElement, i++) {
      for (const attr of ['data-product-id', 'data-goods-id', 'data-deal-id', 'data-spu-id']) {
        if (n.hasAttribute && n.hasAttribute(attr)) ids.push(n.getAttribute(attr));
      }
    }

    // 价格：¥ 符号后的数字
    const prices = [...cardText.matchAll(/[¥￥]\s*([0-9]+(?:\.[0-9]+)?)/g)].map((m) => m[1]);
    // 门店数：N家门店 / N家店
    const storeMatches = [...cardText.matchAll(/(?<![0-9])([0-9]+)\s*(?:家(?:适用)?门店|家店|店)(?:通用|可用|适用)?/g)].map((m) => Number(m[1]));

    return { ok: true, ids, prices, storeMatches, optPrice, optStores, cardText: cardText.slice(0, 200) };
  }, { title: product.title, price: product.price, stores: product.stores });

  log('候选证据: ' + JSON.stringify(evidence).slice(0, 300));
  if (!evidence.ok) throw new Error(evidence.err || '读取候选失败');

  // ID 校验
  const idSet = new Set(evidence.ids.filter((x) => /^[0-9]{10,24}$/.test(x)));
  if (idSet.size && !idSet.has(String(product.id))) {
    throw new Error(`候选商品 ID 不符：页面 ${[...idSet].join(',')}，期望 ${product.id}`);
  }

  // 价格校验
  const priceOk =
    evidence.prices.length > 0 &&
    evidence.prices.every((p) => Number(p) === Number(product.price));
  const optPriceOk = evidence.optPrice != null && Number(evidence.optPrice) === Number(product.price);
  if (!priceOk && !optPriceOk) {
    throw new Error(`候选售价不符：页面 ¥${evidence.prices.join('/') || '?'}，期望 ¥${product.price}`);
  }

  // 门店数校验
  const storeSet = new Set(evidence.storeMatches);
  if (evidence.optStores != null) storeSet.add(Number(evidence.optStores));
  if (storeSet.size && (storeSet.size !== 1 || !storeSet.has(product.stores))) {
    throw new Error(`候选门店数不符：页面 ${[...storeSet].join('/')}，期望 ${product.stores}`);
  }

  log(`核验通过: ID=${product.id} 价格=¥${product.price} 门店=${product.stores}`);

  // 6. 点击选中
  const clicked = await page.evaluate((title) => {
    const node = Array.from(document.querySelectorAll('*'))
      .find((e) => (e.textContent || '').trim() === title && e.offsetParent !== null && e.children.length === 0);
    if (!node) return false;
    node.click();
    return true;
  }, product.title);
  log('选中商品: ' + clicked);
  if (!clicked) throw new Error('点击候选失败');
  await new Promise((r) => setTimeout(r, 2000));

  // 7. 填推广标题
  const promoFilled = await page.evaluate((args) => {
    const { title, promo } = args;
    // 找带「如：」placeholder 的输入框
    const inp = Array.from(document.querySelectorAll('input'))
      .find((i) => /^如\s*[：:]/.test(i.placeholder || '') && i.offsetParent !== null);
    if (!inp) return { ok: false, err: '找不到推广标题输入框' };
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(inp, promo);
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    inp.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true, val: inp.value };
  }, { title: product.title, promo: product.promotion_title });
  log('推广标题: ' + JSON.stringify(promoFilled));
  if (!promoFilled.ok) throw new Error(promoFilled.err);

  // 8. 关闭「智能推荐相关商品」
  const switched = await page.evaluate((title) => {
    const switches = Array.from(document.querySelectorAll('.semi-switch, [role=switch]'))
      .filter((e) => e.offsetParent !== null);
    for (const sw of switches) {
      // 只处理属于目标商品面板的开关
      let row = null;
      let node = sw.parentElement;
      for (let d = 0; node && node !== document.body && d < 5; node = node.parentElement, d++) {
        const text = (node.innerText || '').replace(/\s+/g, '');
        if (node.querySelector('input[placeholder^="如"]')) break;
        if (text.startsWith('智能推荐相关商品') && text.length < 100) { row = node; break; }
      }
      if (!row) continue;
      let panel = row.parentElement;
      for (let d = 0; panel && panel !== document.body && d < 6; panel = panel.parentElement, d++) {
        const text = panel.innerText || '';
        if (text.includes(title) && text.includes('推广标题') && panel.querySelector('input[placeholder^="如"]')) {
          // 找到目标面板，检查并关闭开关
          const inputs = [...sw.querySelectorAll('input[role="switch"],input[type="checkbox"]')];
          if (sw.matches('input[role="switch"],input[type="checkbox"]')) inputs.unshift(sw);
          const checked = inputs.length
            ? inputs[0].checked
            : sw.getAttribute('aria-checked') === 'true';
          if (checked) { sw.click(); return { ok: true, toggled: true }; }
          return { ok: true, toggled: false };
        }
      }
    }
    return { ok: false, err: '找不到相关商品推荐开关' };
  }, product.title);
  log('推荐开关: ' + JSON.stringify(switched));

  // 9. 点「添加」完成挂载
  const added = await page.evaluate((title) => {
    const buttons = Array.from(document.querySelectorAll('*'))
      .filter((e) => (e.textContent || '').trim() === '添加' && e.offsetParent !== null && e.children.length === 0);
    for (const btn of buttons) {
      let panel = btn;
      for (let d = 0; panel && panel !== document.body && d < 8; panel = panel.parentElement, d++) {
        const text = panel.innerText || '';
        if (text.includes(title) && text.includes('推广标题') && panel.querySelector('input[placeholder^="如"]')) {
          btn.click();
          return { ok: true };
        }
      }
    }
    return { ok: false, err: '找不到添加按钮' };
  }, product.title);
  log('添加: ' + JSON.stringify(added));
  if (!added.ok) throw new Error(added.err);
  await new Promise((r) => setTimeout(r, 2500));

  // 10. 回读确认
  const verify = await page.evaluate((args) => {
    const { title, promo } = args;
    const selects = Array.from(document.querySelectorAll('.semi-select')).filter((e) => e.offsetParent !== null);
    const labels = selects.map((s) => (s.innerText || '').split('\n')[0].trim());
    const matched = labels.filter((l) => l === title || l === promo);
    return { labels, matched, hasGroupBuy: labels.includes('团购'), hasLocation: labels.includes('位置') };
  }, { title: product.title, promo: product.promotion_title });
  log('回读: ' + JSON.stringify(verify));

  if (!verify.hasGroupBuy || verify.hasLocation || verify.matched.length !== 1) {
    throw new Error(`挂载回读失败：标签=${verify.labels.join('/')}`);
  }

  return {
    ok: true,
    product_id: product.id,
    title: product.title,
    price: product.price,
    stores: product.stores,
    promotion_title: product.promotion_title,
    verified: true,
  };
}