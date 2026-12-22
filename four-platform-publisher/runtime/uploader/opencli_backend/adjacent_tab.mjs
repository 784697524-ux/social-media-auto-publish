// Native tab IDs identify the opener. OpenCLI page IDs identify a debugger target.
// Never navigate the opener or ask OpenCLI for an owned browser window.
import {randomUUID} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import {loadOpencli} from './opencli_loader.mjs';
import {resolveContextId} from './opencli_profile.mjs';

function route(page){
  const {contextId,preferredContextId}=page;
  return contextId?{contextId}:preferredContextId?{preferredContextId}:{};
}
function native(page,sendCommand){
  return (chromeMethod,...chromeArgs)=>sendCommand('chrome-call',{
    surface:'browser',...route(page),chromeMethod,chromeArgs
  });
}

export function choosePublisher(tabs,origin,marker){
  const matches=tabs.filter(t=>{
    if(!t.url||t.incognito||t.pendingUrl||!Number.isInteger(t.id))return false;
    const u=new URL(t.url);
    return u.origin===origin && u.pathname==='/' && (marker?u.hash==='#mc-'+marker:t.active);
  });
  if(matches.length>1)throw Error('检测到多个相同的发布页面，请在要使用的标签页刷新后重试');
  if(!matches.length)throw Error('未找到发起操作的标签页，请检查当前 Chrome 个人资料是否已启用 OpenCLI 扩展');
  const {id,contextId}=matches[0];
  return contextId?{id,origin,contextId}:{id,origin};
}

// Only the local tool URL is queried across profiles. A Chrome tab ID is
// meaningful within its profile, so keep the pair for the entire task.
export async function locatePublisher(origin,marker,profiles,query){
  const ids=[...new Set(profiles.filter(p=>p.extensionConnected&&p.contextId).map(p=>p.contextId))];
  if(!ids.length)throw Error('未连接 Chrome，请在当前个人资料中启用 OpenCLI 扩展');
  if(!marker&&ids.length>1)throw Error('多个 Chrome 个人资料在线，请刷新发布工具后重试');
  for(const delay of [0,100,280]){
    if(delay)await wait(delay);
    const groups=await Promise.allSettled(ids.map(async contextId=>{
      const tabs=await query(contextId,{url:origin+'/*'});
      return tabs.map(t=>({...t,contextId}));
    }));
    const tabs=groups.flatMap(g=>g.status==='fulfilled'?g.value:[]);
    if(!marker||tabs.some(t=>t.url?.endsWith('#mc-'+marker)&&!t.pendingUrl)||delay===280){
      if(!tabs.length&&groups.some(g=>g.status==='rejected'))
        throw Error('无法读取当前 Chrome 标签页，请检查 OpenCLI 连接后重试');
      return choosePublisher(tabs,origin,marker);
    }
  }
}

export async function publisherAnchor(origin,marker){
  if(marker!=null&&!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(marker))
    throw Error('标签页标记无效');
  const {BrowserBridge,sendCommand,fetchDaemonStatus}=await loadOpencli();
  let status=await fetchDaemonStatus();
  if(!status?.profiles?.some(p=>p.extensionConnected)){
    // Cold start only. Discovery must also work with no default profile.
    const bridge=new BrowserBridge();
    try{await bridge.connect({session:'mc-locate',timeout:12});}
    catch(error){
      if(error.code!=='profile-required')throw Error('未连接 Chrome，请确认当前个人资料中的 OpenCLI 扩展已启用');
    }finally{await bridge.close();}
    status=await fetchDaemonStatus();
  }
  return locatePublisher(origin,marker,status?.profiles||[],(contextId,filter)=>
    native({contextId},sendCommand)('tabs.query',filter));
}

export function taskContext(anchor,explicit){
  if(!anchor)return resolveContextId(explicit);
  if(typeof anchor.contextId!=='string'||!anchor.contextId.trim())
    throw Error('当前任务缺少 Chrome 个人资料，请从原标签页重新操作');
  return anchor.contextId;
}

export async function createNeighbor(chrome,url,anchor){
  const opener=anchor?await chrome('tabs.get',anchor.id):
    (await chrome('tabs.query',{active:true,lastFocusedWindow:true,windowType:'normal'}))[0];
  if(!opener || opener.incognito || opener.windowId<0 || !Number.isInteger(opener.id) ||
     (anchor && (opener.id!==anchor.id || opener.pendingUrl ||
        !/^http:\/\/127\.0\.0\.1:\d+$/.test(anchor.origin) ||
        !opener.url?.startsWith(anchor.origin+'/') || new URL(opener.url).pathname!=='/')))
    throw Error('原 Chrome 标签页已关闭或离开发布工具，请回到原窗口重试');
  const {windowId}=opener;
  const win=await chrome('windows.get',windowId);
  if(win.type!=='normal')throw Error('请使用 Chrome 普通窗口');
  if(!win.focused){
    const [current]=await chrome('tabs.query',{active:true,lastFocusedWindow:true});
    if(current?.windowId!==windowId){
      try{await chrome('windows.update',windowId,{focused:true});}
      catch{throw Error('请将四平台发布所在窗口切至前台，未另开窗口');}
    }
  }
  const created=await chrome('tabs.create',{windowId,openerTabId:opener.id,index:opener.index+1,url,active:true});
  if(!created?.id||created.windowId!==windowId||created.id===opener.id)throw Error('无法验证新标签页所属窗口');
  return created;
}

export async function bindNeighbor(chrome,bind,page,tab,{attempts=100,pause=wait}={}){
  // A navigation may still be pending when tabs.create returns.
  for(let i=0;i<attempts;i++){
    const current=await chrome('tabs.get',tab.id);
    if(current.windowId!==tab.windowId||!current.active)throw Error('已切换标签页，操作停止');
    if(/^https?:\/\//.test(current.url)&&!current.pendingUrl)break;
    if(i===attempts-1)throw Error('平台标签页未能加载，未开始选择文件');
    await pause(150);
  }
  const bound=await bind(page.session,route(page));
  if(bound?.identity?.tabId!==tab.id)throw Error('Chrome 当前页已变化，未操作其他页面');
  const targets=await page.tabs();
  if(targets.length!==1 || !targets[0].page)throw Error('没有找到唯一的平台标签页');
  page.setActivePage(targets[0].page);
}

// Only reselect the just-created editor in the bound Chrome profile. A URL
// alone cannot distinguish drafts with the same route in another window.
export async function revealDouyinEditor(chrome,tab) {
  const {id,windowId}=tab;
  if(!Number.isInteger(id)||id<0||!Number.isInteger(windowId)||windowId<0)throw Error('原标签页标识缺失');
  const current=async()=>{
    const t=await chrome('tabs.get',id);
    if(!t || t.id!==id || t.windowId!==windowId || t.incognito || t.pendingUrl || t.discarded ||
        !/^https:\/\/creator\.douyin\.com\/creator-micro\/content\/(?:post\/video|upload)\/?(?:[?#]|$)/.test(t.url))
      throw Error('原抖音标签页已变化，未操作其他页面');
    return t;
  };
  const initial=await current();
  const win=await chrome('windows.get',windowId);
  if(win?.type!=='normal'||win.id!==windowId)throw Error('抖音窗口已变化');
  if(!initial.active){
    await chrome('tabs.update',id,{active:true});
    if(!(await current()).active)return false;
  }
  if(win.state==='minimized')await chrome('windows.update',windowId,{state:'normal'});
  if(!win.focused||win.state==='minimized')await chrome('windows.update',windowId,{focused:true});
  const after=await chrome('windows.get',windowId);
  if(after?.id!==windowId||after.type!=='normal')throw Error('抖音窗口已变化');
  return (await current()).active===true && after.focused===true && after.state!=='minimized';
}

// This class only leases a normal, native Chrome tab. Releasing the binding
// leaves drafts, login prompts, and completed posts in the user's window.
export class SideBridge {
  async connect(options,url,{resume=false,keep=false,anchor,login=false}={}){
    const {BrowserBridge,sendCommand,bindTab}=await loadOpencli();
    this.bridge=new BrowserBridge();
    const session='mc-'+options.session+(keep||resume?'-form':'-'+randomUUID());
    anchor??=process.env.MC_PUBLISHER_TAB?JSON.parse(process.env.MC_PUBLISHER_TAB):null;
    const contextId=taskContext(anchor,options.contextId);
    const page=await this.bridge.connect({...options,session,contextId,timeout:30});
    if(anchor&&page.contextId!==anchor.contextId)throw Error('Chrome 个人资料已变化，操作停止');
    const chrome=this.chrome=native(page,sendCommand);
    this.page=page;
    if(resume){
      const targets=await page.tabs();
      if(targets.length!==1||!targets[0].page||new URL(targets[0].url).origin!==new URL(url).origin)
        throw Error('未找到原会话的编辑页，已停止，未新建标签页');
      page.setActivePage(targets[0].page);
      return page;
    }
    const tab=this.tab=await createNeighbor(chrome,url,anchor);
    this.release=()=>sendCommand('close-window',{session,surface:'browser',...route(page)});
    // Slow Kuaishou navigation may outlast the default 15 s. Wait on the
    // same user-selected tab only, without reloading or opening a second tab.
    await bindNeighbor(chrome,bindTab,page,tab,{attempts:new URL(url).origin==='https://cp.kuaishou.com'?300:100});
    if(!login &&
       new URL(await page.evaluate(()=>location.href)).origin!==new URL(url).origin)
      throw Error('已跳转登录或验证页面，请在原标签页处理');
    if(!login && new URL(url).origin==='https://creator.douyin.com'){
      const boundContext=page.contextId;
      page.revealEditor=()=>{
        if(page.contextId!==boundContext)throw Error('Chrome 个人资料已变化');
        return revealDouyinEditor(chrome,tab);
      };
    }
    if(keep)this.release=null;
    page.editorTabs=()=>chrome('tabs.query',{url:'https://channels.weixin.qq.com/platform/post/create*'});
    return page;
  }
  async close(){
    const release=this.release;
    this.release=null;
    if(release)await release().catch(()=>{});
    await this.bridge?.close();
  }
}
