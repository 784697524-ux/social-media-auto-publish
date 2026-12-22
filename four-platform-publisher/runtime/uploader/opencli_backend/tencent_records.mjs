import {createHash} from 'node:crypto';

// Candidate matching is deliberately broader than post-submit attribution.
const compact = value => String(value ?? '').normalize('NFKC').replace(/[\s\u200b\ufeff]/gu,'');
const body = text => compact(String(text ?? '').replace(/#[\p{L}\p{N}]+/gu,''));
const key = title => compact(title).replace(/[\p{P}\p{S}]/gu,'').toLowerCase();
const timed = seconds => Number.isFinite(seconds) && seconds>0 && seconds<=Number.MAX_SAFE_INTEGER;
const comparable = (row,args) => timed(row.duration) && timed(args.duration);
const differentLength = (row,args) => comparable(row,args) && Math.abs(row.duration-args.duration)>2 &&
  // A millisecond field is not evidence of a different work.
  (row.duration<1000 || Math.abs(row.duration/1000-args.duration)>2);
function recent(created) {
  const v=Number(created);
  const millis=Number.isFinite(v)?(v<1e11?v*1000:v):Date.parse(created);
  return Math.abs(Date.now()-millis)<=10*60*1000;
}
const topics = text => Array.from(String(text??'').matchAll(/#([\p{L}\p{N}]+)/gu),m=>m[1]).sort();

// Channels returns opaque export/<base64url> identifiers as well as plain IDs.
// Treat the prefix and token as ONE key. Do not split it or accept arbitrary paths.
export function validTencentId(value) {
  if (typeof value !== 'string' || !value || value !== value.trim()) return false;
  if (value.includes('/')) return /^export\/[A-Za-z0-9_-]{20,256}$/.test(value);
  return !/^(?:0+|null|undefined|nan|-\d+|\.+)$/i.test(value) &&
    !/[\s?#\\\p{Cc}]|%(?:2f|5c)/iu.test(value);
}

function idOf(item) {
  const id = item.objectId;
  if (!((typeof id === 'string' && id.trim()) || (Number.isSafeInteger(id) && id > 0)))
    throw new Error('作品编号缺失或精度不足');
  const value=String(id);
  if (!validTencentId(value)) throw new Error('作品编号异常');
  return value;
}

// Some editor versions return [{shortTitle: '…'}] instead of a string.
// Do not stringify an object or silently choose between conflicting titles.
function titleOf(value) {
  if (value == null) return '';
  if (typeof value === 'string') return compact(value) ? value : '';
  if (Array.isArray(value)) {
    const titles = [...new Set(value.map(titleOf).filter(Boolean))];
    if (titles.length > 1) throw new Error('作品短标题存在歧义');
    return titles[0] || '';
  }
  if (typeof value === 'object' && ('shortTitle' in value || 'title' in value))
    return titleOf(value.shortTitle) || titleOf(value.title);
  throw new Error('作品短标题格式异常');
}

function continuation(value) {
  if (value == null) return undefined;
  if ([true,1,'1','true'].includes(value)) return true;
  if ([false,0,'0','false'].includes(value)) return false;
  throw new Error('作品分页标记异常');
}

function countOf(value) {
  if (value == null) return undefined;
  if ((typeof value !== 'number' && !(typeof value === 'string' && /^\d+$/.test(value))) ||
      !Number.isSafeInteger(Number(value)) || Number(value) < 0) throw new Error('作品总数异常');
  return Number(value);
}

// Strict by default. Only the complete, target-aware walk below may compare
// an unidentified historical row. It must never provide a work ID or URL.
function parsePage(response, compareHistory=false) {
  const data = response?.data;
  if (!Array.isArray(data?.list) ||
      [response.errCode,response.errcode,response.baseResp?.ret,response.ret].some(n=>n!=null && n!==0 && n!=='0'))
    throw new Error('视频号作品列表返回异常');
  const rows = data.list.map(item => {
    if (!item || typeof item !== 'object') throw new Error('作品信息不完整，无法查重');
    const desc = item.desc ?? {};
    const title = titleOf(desc.shortTitle) || titleOf(item.shortTitle) || titleOf(desc.title) || titleOf(item.title);
    const caption = (typeof desc === 'string' ? desc : desc.description) || item.description || '';
    const duration=typeof item.duration==='number'||(typeof item.duration==='string' && /^\d+(?:\.\d+)?$/.test(item.duration))
      ?Number(item.duration):NaN;
    if (typeof caption !== 'string' || (!key(title) && !key(body(caption)) && !timed(duration))) throw new Error('作品信息不完整，无法查重');
    let id=null;
    try { id=idOf(item); }
    catch(error) {
      if(!compareHistory || (item.objectId!=null && !['string','number'].includes(typeof item.objectId)))throw error;
      // A missing ID must not hide a second, conflicting title or caption.
      const titles=[desc.shortTitle,item.shortTitle,desc.title,item.title].map(titleOf).map(key).filter(Boolean);
      if(new Set(titles).size>1 || (caption && item.description && compact(item.description)!==compact(caption)))
        throw Error('无可靠编号的历史作品存在文案冲突');
    }
    return {id,title,caption,duration,created:item.createTime,status:item.status};
  });
  const more = continuation(data.hasMore), next = continuation(data.continueFlag);
  if (more != null && next != null && more !== next) throw new Error('作品分页标记冲突');
  const total = countOf(data.totalCount), other = countOf(data.total);
  if (total != null && other != null && total !== other) throw new Error('作品总数不一致');
  return {rows, total:total ?? other, more:more ?? next};
}
export function parseListing(response) { return parsePage(response); }

export function matches(row,args,strict=false) {
  // Legacy posts may be genuinely untitled. Never ignore them or count them as receipt evidence.
  if (!key(row.title) && !key(body(row.caption))) return !strict && !differentLength(row,args);
  const requested = args.shortTitle || args.title;
  const title = key(requested);
  const target = body(args.desc);
  const observed = body(row.caption);
  const matchingBody = !!target && (observed === target || observed === compact(requested)+target);
  if (!strict) {
    const seenTitle=key(row.title);
    const seenBody=key(observed), wanted=key(target);
    if ((title && (seenTitle===title || seenBody.includes(title))) || matchingBody ||
        (wanted && (seenBody===wanted || seenBody===title+wanted)) ||
        (title.length>=6 && seenTitle.length>=6 && (seenTitle.includes(title)||title.includes(seenTitle))) ||
        (wanted.length>=12 && (seenBody.includes(wanted) || (seenBody.length>=12 && wanted.startsWith(seenBody)))))return true;
    // A draft, unidentified row or pending work may have only partial metadata.
    if(!differentLength(row,args)){
      if(/草稿|审核中|待发布|待审核|draft|pending/i.test(String(row.status)))return true;
      // Confirmed, titled episodes in a series can have identical lengths and hashtags.
      // Strong title/body matches above and unknown or pending rows remain protected.
      if(row.id && String(row.status)==='1' && title.length>=6 && seenTitle.length>=6 &&
         seenTitle!==title && !seenTitle.includes(title) && !title.includes(seenTitle))return false;
      if(recent(row.created))return true;
      const labels=topics(row.caption);
      if (args.tags?.length && args.tags.every(t=>labels.includes(t)) && (!row.id || comparable(row,args)))return true;
    }
    return false;
  }
  // A new ID alone is insufficient. Reject contradictory metadata, including
  // a simultaneous post using the same caption but different labels.
  if (!row.id || (comparable(row,args) && Math.abs(row.duration-args.duration)>2)) return false;
  const expected=[...topics(args.desc),...(args.tags||[])].sort();
  if (JSON.stringify(topics(row.caption))!==JSON.stringify(expected)) return false;
  return !!title && compact(row.title) === compact(requested) &&
    (target ? matchingBody : !observed || observed === compact(requested));
}

// Only absence checks may exclude these rows. A similar duration with a bad
// ID is ambiguous even if the user has changed the title since posting.
function excludeUnidentified(row,args) {
  if(matches(row,args)){
    const error=Error('无可靠编号的历史作品与本稿相似');
    error.candidate=true;
    throw error;
  }
  if(differentLength(row,args))return;
  const distinct=(a,b)=>a.length>=6 && b.length>=6 && !a.includes(b) && !b.includes(a);
  if(!comparable(row,args) && distinct(key(row.title),key(args.shortTitle||args.title)) &&
     distinct(key(body(row.caption)),key(body(args.desc))))return;
  throw Error('历史作品编号无效，现有标题、正文或时长不足以排除同稿');
}

// This digest stays in process only. It accounts for pages and detects a
// changed baseline. It is never a work ID, receipt or proof of submission.
const signature=row=>createHash('sha256').update(JSON.stringify([
  compact(row.title),compact(row.caption),row.duration,row.created
])).digest('hex');

// A visitor can stop early on a duplicate or when a poll has no new entries.
// Never return an incomplete baseline as proof that a work is absent.
async function walkListing(readPage,args,visit,evidence={}) {
  const ids = new Set(), unidentified=new Set(), known=new Set();
  let expected;
  Object.assign(evidence,{pages:0,checked:0,excluded:0});
  for (let index=1; index<=100; index++) {
    const {rows,total,more} = parsePage(await readPage(index),true);
    evidence.pages=index;
    if (total != null) {
      if (expected != null && expected !== total) throw new Error('作品总数不稳定');
      expected = total;
    }
    for (const row of rows) {
      const sig=signature(row);
      evidence.checked++;
      if (unidentified.has(sig) || (row.id ? ids.has(row.id) : known.has(sig)))
        throw new Error('作品分页有重复，无法确认查重范围');
      if(row.id){
        ids.add(row.id);
        known.add(sig);
      }else{
        excludeUnidentified(row,args);
        unidentified.add(sig);
        evidence.excluded++;
      }
    }
    const count=ids.size+unidentified.size;
    if (expected != null && count>expected) throw new Error('作品总数不一致');
    if (expected == null && more == null) throw new Error('作品分页缺少总数和结束标记');
    const done = more===false || count===expected;
    if ((done && ((expected!=null && count!==expected) || more===true)) || (!done && !rows.length))
      throw new Error('作品分页未读全');
    if (visit(rows,index,expected) || done) return {ids,unidentified,count};
  }
  throw new Error('作品列表超出查重范围');
}

export async function scanPosts(readPage, args, {evidence,checkRow}={}) {
  const candidates = [];
  const listing = await walkListing(readPage,args,rows => {
    for (const row of rows) {
      checkRow?.(row);
      if (row.id && matches(row,args)) candidates.push(row.id);
    }
    return candidates.length>0;
  },evidence);
  return {...listing,candidates};
}

export function verifyBaseline(before,after) {
  const old=before.unidentified||new Set(), current=after.unidentified||new Set();
  if ([...before.ids].some(id=>!after.ids.has(id)) || old.size!==current.size ||
      [...old].some(sig=>!current.has(sig))) throw new Error('账号或作品列表已变化，无法核实新作品');
}

function newMatches(rows,baseline,args) {
  return rows.filter(row=>row.id && !baseline.ids.has(row.id) && matches(row,args,true));
}

function uniquePost(rows) {
  if (rows.length > 1) throw new Error('多条新作品匹配，需复核');
  const state=rows[0]?.status;
  if (state!=null && (!['string','number'].includes(typeof state) || /失败|异常|草稿|拒绝|驳回|未通过|不通过|撤回|下架|删除|违规|未发表|未发布|状态未知|状态不明|draft|reject|fail|delete|unpublish|unknown/i.test(String(state))))
    throw new Error('新增同文作品的状态异常，请在作品管理中核实，勿重投');
  return rows[0] || null;
}

export function confirmedPost(response, baseline, args) {
  return uniquePost(newMatches(parseListing(response).rows,baseline,args));
}

// Usually the first page is unchanged. Scan all pages when new entries appear,
// the count changes or the caller requests a final read-only verification.
export async function findConfirmedPost(readPage, baseline, args, {fullScan=false}={}) {
  if (!(baseline?.ids instanceof Set) || baseline.candidates?.length) throw new Error('发表前查重基线无效');
  const found = [];
  const listing = await walkListing(readPage,args,(rows,index,total) => {
    if (index===1 && !fullScan && !baseline.unidentified?.size && (total==null || total===baseline.ids.size) &&
        rows.every(row=>baseline.ids.has(row.id))) return true;
    found.push(...newMatches(rows,baseline,args));
    return false;
  });
  const post = uniquePost(found);
  if(post)verifyBaseline(baseline,listing);
  return post;
}
