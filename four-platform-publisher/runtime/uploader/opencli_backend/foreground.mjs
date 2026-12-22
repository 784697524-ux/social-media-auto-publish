import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const run=promisify(execFile);
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));

// Chrome can select a tab inside a fully occluded window. Bring only the
// unique matching active editor window forward, and verify real visibility.
export async function foreground(page) {
  const visible=()=>page.evaluate(()=>document.visibilityState==='visible');
  if(await visible()) return;
  await pause(350);
  if(await visible())return;
  const url=await page.evaluate(()=>location.origin+location.pathname);
  if(process.platform==='darwin' && /^https:\/\/(creator\.douyin\.com|member\.bilibili\.com|channels\.weixin\.qq\.com|cp\.kuaishou\.com)\//.test(url)){
    await run('/usr/bin/osascript',['-e',`on run argv
      set wanted to item 1 of argv
      tell application "Google Chrome"
        set matchesList to {}
        repeat with w in windows
          set u to URL of active tab of w
          if u is wanted or u starts with (wanted & "?") or u starts with (wanted & "#") then set end of matchesList to id of w
        end repeat
        if (count of matchesList) is 1 then
          set wid to item 1 of matchesList
          set minimized of window id wid to false
          set index of window id wid to 1
          activate
        end if
      end tell
    end run`,url],{timeout:6000}).catch(()=>{});
  }
  for(let n=0;n<20;n++){await pause(400);if(await visible())return;}
  throw new Error('请将当前发布页切至前台并保持可见，未执行输入');
}

// Title mount, Slate mount and foreground animation can finish in any order.
// Test the bound document itself before allowing keyboard input. Never search
// other windows by URL or re-select the video to recover a hidden tab.
export async function foregroundDouyin(page,wait=pause) {
  let revealed=false, last='hidden', stable=0, problem='';
  for(let n=0;n<60;n++){
    last=await page.evaluate(()=>{
      if(location.origin!=='https://creator.douyin.com' ||
         !/^\/creator-micro\/content\/(?:post\/video|upload)\/?$/.test(location.pathname))return 'changed';
      if(document.visibilityState!=='visible')return 'hidden';
      const ready=sel=>{
        const all=document.querySelectorAll(sel), el=all[0];
        return all.length===1 && !el.disabled && !el.readOnly && el.getClientRects().length>0 &&
          getComputedStyle(el).visibility==='visible' && el.getAttribute('aria-disabled')!=='true';
      };
      return ready('input[placeholder*="作品标题"]') && ready('[contenteditable=true][data-slate-editor=true]')?'ready':'mounting';
    });
    if(last==='changed')throw Object.assign(Error('原页已离开抖音编辑器'),{code:'editor_changed'});
    if(last==='ready'){
      if(++stable===2)return;
    }else stable=0;
    if(last==='hidden'&&n>=1&&!revealed&&page.revealEditor){
      revealed=true;
      try{
        if(!await page.revealEditor())problem='自动切回未生效。';
      }catch(e){
        // A changed target must never be used even if it later becomes visible.
        if(/已变化|标识缺失/.test(e.message))throw Object.assign(e,{code:'editor_changed'});
        problem='自动切回不可用。';
      }
    }
    await wait(last==='ready'?100:250);
  }
  throw Object.assign(Error(last==='hidden'?problem+'原抖音编辑页仍在后台':'标题或正文输入框尚未就绪'),
    {code:last==='hidden'?'editor_not_visible':'editor_not_ready'});
}
