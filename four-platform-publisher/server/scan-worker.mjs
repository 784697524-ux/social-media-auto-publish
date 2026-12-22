// A directory read on a removable drive or in a protected folder can block in
// the OS. Keep enumeration, file validation and hashing off the HTTP process.
import path from 'node:path';
import {scanFolder} from './scan.mjs';
import {rememberMedia,checkMedia} from './media.mjs';
import {digest} from './publish.mjs';

process.once('message',async ({dir,video})=>{
  try{
    if(!path.isAbsolute(dir))throw Error('请提供素材文件夹的完整路径');
    const info=scanFolder(dir,{video});
    if(video&&(!info.videos.includes(video)||video!==info.video))throw Error('请选择已识别的成片');
    const snapshot=rememberMedia(info);
    if(info.video)process.send({hashing:true});
    info.sha256=info.video?await digest(info.video):null;
    if(info.video)checkMedia(info,{});
    process.send({info,snapshot});
  }catch(e){
    const error=['EPERM','EACCES'].includes(e.code)?'本地服务无权读取此目录，请通过「选择文件夹」选取可读取的资料包。':
      e.code==='ENOENT'?'找不到目录或素材，请重新选择。':e.message;
    process.send({error});
  }
});
