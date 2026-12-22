import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import {editorNote} from '../server/publish.mjs';

test('原页补填记录只提供核对说明，不代表投稿或解锁',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'editor-note-'));
  const key='a'.repeat(64);
  const item=Object.freeze({state:'uncertain',prepare:false,receipt:path.join(dir,'douyin-sample.json'),fingerprint:'b'.repeat(64)});
  const data={video_sha256:key,fingerprint:item.fingerprint,original_receipt:item.receipt,mode:'editor_only',
    publish_clicked:false,video_reuploaded:false,portrait_verified:true,landscape_verified:true,
    location:{verified:true,name:'测试门店'}};
  const filename=path.join(dir,'douyin-editor-repair.json');
  try{
    assert.equal(editorNote(dir,key,item),undefined);
    fs.writeFileSync(filename,JSON.stringify(data));
    assert.match(editorNote(dir,key,item),/测试门店.*未点击发布/);
    assert.equal(editorNote(dir,key,{...item,state:'clicked'}),undefined);
    for(const mismatch of [{fingerprint:'unknown'},{original_receipt:'other'},{video_sha256:'z'},
      {publish_clicked:true},{landscape_verified:false},{location:null}]){
      fs.writeFileSync(filename,JSON.stringify({...data,...mismatch}));
      assert.equal(editorNote(dir,key,item),undefined);
    }
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
