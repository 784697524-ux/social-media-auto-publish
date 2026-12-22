// The four desktop checks share a single temporary tab. Keep login prompts
// and stop reusing the tab as soon as there is input or unrelated navigation.
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {setTimeout as wait} from 'node:timers/promises';
import {SideBridge} from './adjacent_tab.mjs';

export const loginPages={
  douyin:['https://creator.douyin.com/creator-micro/content/upload',/发布视频|上传视频/],
  kuaishou:['https://cp.kuaishou.com/article/publish/video',/上传视频|发布作品/],
  tencent:['https://channels.weixin.qq.com/platform/post/create',/视频描述|发表/],
  bilibili:['https://member.bilibili.com/platform/upload/video/frame',/发布视频|上传视频|投稿/],
};

export async function probe(bridge,platform,pause=wait){
  const {page}=bridge;
  const [url,loggedIn]=loginPages[platform];
  for(let i=0;i<30;i++){
    await pause(500);
    // During a WeChat redirect the former Wujie frame can reject reads.
    // Check the native URL first, and retry only this observation.
    const current=await bridge.chrome('tabs.get',bridge.tab.id);
    if(current.pendingUrl)continue;
    if(/\/(?:login|passport)(?:[/?#.]|$)|^https:\/\/passport\./i.test(current.url))return null;
    const state=await page.evaluate(()=>{
      const root=document.querySelector('wujie-app')?.shadowRoot;
      const frame=document.querySelector('iframe')?.contentDocument;
      const body=root?.body||frame?.body||document.body;
      if(!body)return null;
      if(!window.__mcCheck){
        const tracker=window.__mcCheck={touched:false};
        for(const type of ['pointerdown','input','keydown','drop']){
          const touched=e=>{if(e.isTrusted)tracker.touched=true;};
          window.addEventListener(type,touched,true);
          frame?.addEventListener(type,touched,true);
        }
      }
      return {url:location.href,text:body.innerText.slice(0,3000),ready:document.readyState!=='loading',
        upload:!!(root||frame||document).querySelector('input[type=file]')};
    }).catch(error=>{
      if(/iframe主动中断主应用代码|此报错可以忽略|execution context was destroyed|frame was detached/i.test(error.message))return null;
      throw error;
    });
    if(!state?.ready||i<4)continue;
    if(/login|passport/i.test(state.url)||/立即登录|扫码登录|登录后查看|请登录|登录后投稿/.test(state.text))return null;
    if(platform==='tencent'&&!state.upload)continue;
    const target=new URL(url),actual=new URL(state.url);
    if(actual.origin===target.origin&&actual.pathname===target.pathname&&loggedIn.test(state.text))return state.url;
  }
  throw Error('登录页面暂时无法识别');
}

async function untouched(bridge,expected){
  const tab=await bridge.chrome('tabs.get',bridge.tab.id);
  if(tab.pendingUrl||tab.url!==expected||tab.windowId!==bridge.tab.windowId||tab.pinned)return false;
  return bridge.page.evaluate(url=>{
    const root=document.querySelector('wujie-app')?.shadowRoot;
    return location.href===url && window.__mcCheck?.touched===false &&
      [document,root,document.querySelector('iframe')?.contentDocument].filter(Boolean).every(doc=>
        ![...doc.querySelectorAll('input[type=file]')].some(input=>input.files?.length));
  },expected);
}

// Read only a displayed creator name from the account area of the verified page.
// Never infer identity from a profile, article, menu of other accounts or cookies.
export function displayedAccount({platform,url}){
  if(location.href!==url)return null;
  // closest() and computed styles do not cross iframe/shadow boundaries.
  // Screen each host too, before inspecting names in its document.
  const visible=(el,requireBox=true)=>{
    if(el.isContentEditable || el.closest('dialog,[role=dialog],[role=menu],[role=listbox],[aria-hidden=true],[hidden],.input-editor,[contenteditable=true],.comment,.preview'))return false;
    const view=el.ownerDocument.defaultView;
    if(!view)return false;
    for(let node=el;node;node=node.parentElement){
      const style=view.getComputedStyle(node);
      if(style.visibility!=='visible'||style.display==='none'||style.opacity==='0'||style.contentVisibility==='hidden')return false;
    }
    if(!requireBox)return true; // Wujie can use display:contents.
    const rect=el.getBoundingClientRect();
    return rect.width>0&&rect.height>0&&!(rect.right<=0||rect.bottom<=0||rect.left>=view.innerWidth||rect.top>=view.innerHeight);
  };
  const roots=[document],host=document.querySelector('wujie-app');
  if(host?.shadowRoot&&visible(host,false))roots.push(host.shadowRoot);
  for(const frame of document.querySelectorAll('iframe')){
    if(frame.contentDocument&&visible(frame))roots.push(frame.contentDocument);
  }
  const common=['.account-info .name','.user-info .nickname','[data-current-account]'];
  const scoped={
    douyin:['.creator-header .nickname','[class*="header"] [class*="user-name"]'],
    kuaishou:['.header-user .user-name','.user-info .user-name'],
    tencent:['.finder-nickname','.finder-name','.account-info .account-name'],
    bilibili:['.user-info .uname','.bcc-header .user-name']
  };
  const header=['header','[role=banner]','.header','.account-info','.user-info','.creator-header','.header-user'];
  const names=['.user-name','.user-nickname','.account-name','[data-account-name]'];
  const selector=[...common,...scoped[platform],...header.flatMap(h=>names.map(n=>h+' '+n))].join(',');
  const found=new Set();
  for(const root of roots)for(const el of root.querySelectorAll(selector)){
    if(!visible(el))continue;
    const text=(el.innerText||'').trim();
    if(!text || text.length>64 || /[\n\r\t]|退出登录|切换账号|账号管理|^登录$|^个人中心$|^创作者中心$|^https?:|[*＊]{2,}/.test(text))continue;
    found.add(text);
  }
  return found.size===1?[...found][0]:null;
}

export async function readCheckedAccount(bridge,platform,url){
  if(!url)return null;
  const tab=await bridge.chrome('tabs.get',bridge.tab.id);
  if(tab.id!==bridge.tab.id||tab.pendingUrl||tab.url!==url||tab.windowId!==bridge.tab.windowId)return null;
  const expected=new URL(loginPages[platform][0]),actual=new URL(url);
  if(expected.origin!==actual.origin||expected.pathname!==actual.pathname)return null;
  return bridge.page.evaluate(displayedAccount,{platform,url});
}

export async function checkLogins(platforms,anchor,accounts={}){
  const status={};
  let bridge,previous;
  try{
    for(const platform of platforms){
      accounts[platform]=null;
      const [url]=loginPages[platform];
      if(bridge&&(!previous||!await untouched(bridge,previous).catch(()=>false))){
        await bridge.close();
        bridge=null;
      }
      if(!bridge){
        bridge=new SideBridge();
        await bridge.connect({session:process.env.SAU_OPENCLI_SESSION||'mc-login'},url,{anchor,login:true});
      }else{
        await bridge.page.goto(url,{waitUntil:'none'});
      }
      try{
        previous=await probe(bridge,platform);
        status[platform]=previous?'valid':'invalid';
        if(previous)accounts[platform]=await readCheckedAccount(bridge,platform,previous).catch(()=>null);
      }catch{
        // Preserve the affected page and keep completed results for the other sites.
        previous=null;
        status[platform]='error';
      }
    }
    if(previous&&await untouched(bridge,previous).catch(()=>false)){
      const {chrome,tab}=bridge;
      await bridge.close();
      const current=await chrome('tabs.get',tab.id);
      if(!current.pendingUrl&&current.url===previous&&current.windowId===tab.windowId&&!current.pinned)
        await chrome('tabs.remove',tab.id);
    }
    return status;
  }finally{await bridge?.close();}
}

export async function checkOne(platform){
  try{
    const status=await checkLogins([platform]);
    console.log('RESULT:'+JSON.stringify({ok:true,logged_in:status[platform]==='valid'}));
  }catch(e){
    console.log('RESULT:'+JSON.stringify({ok:false,logged_in:false,err:e.message.slice(0,180)}));
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href)
  await checkOne(process.env.SAU_PLATFORM||'bilibili');
