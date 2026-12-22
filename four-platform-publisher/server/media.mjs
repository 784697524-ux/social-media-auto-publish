import fs from 'node:fs';
import path from 'node:path';
import {imageSize} from './scan.mjs';
import {readLocal} from './package-files.mjs';

// The browser gets scan-local indexes, never a GET endpoint accepting a file path.
const snapshots=new WeakMap();
function identity(stat){
  if(!stat.isFile()||!stat.size)throw Error('文件为空或类型不符，请重新识别');
  return [stat.dev,stat.ino,stat.size,stat.mtimeNs].join('/');
}
function inspect(file){
  if(fs.realpathSync(file)!==file)throw Error('素材路径含有链接，请重新识别');
  return identity(fs.lstatSync(file,{bigint:true}));
}
export function rememberMedia(info,fromWorker){
  const files=[info.video,...info.covers.map(c=>c.file),...(info.copies||[]).map(c=>c.file)];
  const snapshot=fromWorker??new Map(files.filter(Boolean).map(file=>[file,inspect(file)]));
  snapshots.set(info,snapshot);
  return snapshot;
}
function unchanged(info,file){
  const id=snapshots.get(info)?.get(file);
  if(!id||inspect(file)!==id)throw Error('素材已变化，请重新识别并核对预览');
  return id;
}
export function checkMedia(info,targets){
  unchanged(info,info.video);
  for(const {cover,landscape,copyFile} of Object.values(targets)){
    for(const file of [cover,landscape,copyFile])if(file)unchanged(info,file);
  }
}

// Only called with the result of the local system picker, never a client-supplied path.
export function addCover(info,file,wide){
  const name=path.basename(file);
  if(!/\.(jpe?g|png)$/i.test(name))throw Error('请选择 PNG 或 JPEG 封面');
  const id=inspect(file);
  if(fs.statSync(file).size>20*1024*1024)throw Error('请选择不超过 20 MB 的封面');
  const data=readLocal(file,1024*1024,true);
  const [w,h]=imageSize(data)||[];
  if(!w||!h||w*h>100_000_000||(wide?w<=h:h<=w)||Math.abs(wide?w*3-h*4:w*4-h*3)>4)throw Error('请选择'+(wide?' 4:3 横':' 3:4 竖')+'封面，程序不会自动裁切');
  const existing=info.covers.findIndex(c=>c.file===file);
  if(existing!==-1){unchanged(info,file);return existing;}
  if(info.covers.length>500||inspect(file)!==id)throw Error('请重新识别素材');
  snapshots.get(info).set(file,id);
  return info.covers.push({file,name,w,h,ratio:w/h,manual:true})-1;
}

export function preview(req,res,info,index){
  const movie=index===undefined;
  const file=movie?info?.video:/^(0|[1-9]\d*)$/.test(index??'')?info?.covers[Number(index)]?.file:null;
  if(!file)throw Error('素材不存在或识别已过期');
  const id=unchanged(info,file);
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  let stream;
  try{
    const meta=fs.fstatSync(fd,{bigint:true});
    if(identity(meta)!==id)throw Error('素材已变化，请重新识别');
    const size=Number(meta.size);
    const ext=path.extname(file).toLowerCase();
    const mime=movie?(ext==='.mov'?'video/quicktime':'video/mp4'):ext==='.png'?'image/png':'image/jpeg';
    let start=0,end=size-1;
    const range=req.headers.range;
    if(range){
      const m=range.match(/^bytes=(\d*)-(\d*)$/);
      if(m?.[1]){start=Number(m[1]);if(m[2])end=Math.min(end,Number(m[2]));}
      else if(m?.[2])start=Math.max(0,size-Number(m[2]));
      else start=size;
      if(!Number.isSafeInteger(start)||start>end){
        res.writeHead(416,{'Content-Range':'bytes */'+size});res.end();return;
      }
      res.setHeader('Content-Range','bytes '+start+'-'+end+'/'+size);
    }
    res.writeHead(range?206:200,{'Content-Type':mime,'Accept-Ranges':'bytes',
      'Content-Length':end-start+1,'Cross-Origin-Resource-Policy':'same-origin'});
    if(req.method==='HEAD'){res.end();return;}
    stream=fs.createReadStream(file,{fd,start,end,autoClose:true});
    res.once('close',()=>stream.destroy());
    stream.on('error',()=>res.destroy()).pipe(res);
  }finally{if(!stream)fs.closeSync(fd);}
}
