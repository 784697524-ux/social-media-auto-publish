import {fork} from 'node:child_process';
import {rememberMedia} from './media.mjs';

let current;
export const scanning=()=>!!current;
export const stopScan=()=>current?.cancel();
export function localScan(dir,video,{timeoutMs=15000}={}){
  if(current)throw Error('正在识别另一份素材，请稍候');
  return new Promise((resolve,reject)=>{
    const child=fork(new URL('./scan-worker.mjs',import.meta.url),[],{
      execArgv:[],serialization:'advanced',stdio:['ignore','ignore','ignore','ipc']
    });
    let timer,done=false;
    const finish=(error,info)=>{
      if(done)return;
      done=true;clearTimeout(timer);current=null;
      if(child.connected)child.disconnect();
      if(error){
        if(child.exitCode===null)child.kill('SIGKILL');
        reject(Error(error));
      }else resolve(info);
    };
    const watch=ms=>{
      clearTimeout(timer);
      timer=setTimeout(()=>finish('本机读取文件夹或成片超时。请检查文件是否已下载到本机，并用「选择文件夹」重新选取可读目录。未上传或发布。'),ms);
    };
    current={cancel:()=>finish('已停止识别，未上传或发布。')};
    watch(timeoutMs);
    child.once('error',err=>finish('启动素材识别失败。'+err.message));
    child.once('exit',()=>finish('素材识别中断，请重新选择文件夹。'));
    child.on('message',msg=>{
      if(done)return;
      if(msg.hashing){watch(180000);return;}
      if(!msg.info||!(msg.snapshot instanceof Map))return finish(msg.error||'无法核对本地素材');
      rememberMedia(msg.info,msg.snapshot);
      finish(null,msg.info);
    });
    child.send({dir,video},err=>{if(err)finish('未能启动本地识别');});
  });
}
