// Carry a simulated DOM outcome through real Python dispatch, durable summary,
// duplicate protection and the local service's read model. Browser calls are
// replaced at subprocess.run and the temporary job root is checked first.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
const python=path.join(process.env.SAU_VENV||path.join(root,'四平台发布.app/Contents/Resources/venv'),'bin/python');
const replay=`
import asyncio,json,sys,subprocess,io,os
from pathlib import Path
from unittest.mock import patch
from contextlib import redirect_stdout,redirect_stderr
import publish_all as jobs
import sau_cli
from uploader import opencli_backend as bridge
p,reply,expected,png=json.load(sys.stdin)
base=Path(os.environ["HOME"])
assert base==Path.cwd() and jobs.ROOT.is_relative_to(base)
vid=base/"fixture.mp4"
vid.write_bytes(b"offline fixture")
key=jobs.digest(vid)
request=dict(video=str(vid),sha256=key,mode="prepare" if expected=="prepared" else "publish",
 targets={p:dict(title=reply.get("fields",{}).get("title") or "本地模拟测试",desc="离线演练",tags=[],aiGenerated=True)})
if p=="bilibili":
    import base64
    fields=reply.get("fields") or {}
    target=request["targets"][p]
    target["tags"]=fields.get("tags",[])
    if fields.get("requested_category"):
        target["categoryName"]=fields["requested_category"]
    elif fields.get("requested_tid"):
        target["tid"]=fields["requested_tid"]
    if expected=="confirmation_required":
        request["mode"]="prepare"
    if png:
        image=base/"fixture.png"
        image.write_bytes(base64.b64decode(png,validate=True))
        target["landscape"]=str(image)
        assert jobs.digest(image)==fields["cover"]["sha256"]
args,commands=jobs.desktop(request)
with patch.object(bridge,"find_node",return_value="offline-only"),patch.object(bridge.subprocess,"run") as run:
    run.return_value=subprocess.CompletedProcess(["offline-only"],0,"RESULT:"+json.dumps(reply),"")
    with redirect_stdout(io.StringIO()),redirect_stderr(io.StringIO()):
        for _ in range(2 if expected!="not_submitted" else 1):
            item=jobs.execute(args,commands,lambda cmd:asyncio.run(sau_cli.dispatch(cmd)))["channels"][p]
            assert item["state"]==expected, item
            if p=="bilibili":
                for k in ("requested_category","actual_category","category_verified","cover_pending"):
                    assert item.get(k)==fields.get(k),item
                if expected=="confirmation_required":
                    assert item["err"]==reply["err"] and item["ai_declared"] is True
        retryable=p=="tencent" and expected=="candidate" and reply.get("err")=="duplicate_candidate" and reply.get("stage")=="dedup" and reply.get("upload_attempted") is False
        assert run.call_count==(2 if retryable else 1), (run.call_count,item)
        if retryable:
            assert not jobs.recheck_candidate(dict(item,upload_attempted=True))
            assert not jobs.recheck_candidate(dict(item,clicked=True))
            assert not jobs.recheck_candidate(dict(item,receipt_sha256="0"*64))
print(json.dumps(dict(key=key,file=item["receipt"],retryable=retryable)))
`;
export async function replayReceipt(platform,result,expected,png=null){
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'receipt-flow-')));
  const previous=process.env.HOME;
  try{
    const child=spawnSync(python,['-B','-c',replay],{cwd:home,
      env:{HOME:home,PATH:process.env.PATH,PYTHONPATH:path.join(root,'runtime'),SAU_DIR:path.join(root,'runtime')},
      input:JSON.stringify([platform,result,expected,png]),encoding:'utf8',timeout:12000});
    assert.equal(child.status,0,child.stderr||String(child.error));
    const {key,file,retryable}=JSON.parse(child.stdout);
    if(retryable)expected="not_submitted";
    process.env.HOME=home;
    const {receipts}=await import('../server/publish.mjs?offline='+encodeURIComponent(home));
    const item=receipts(key)[platform];
    assert.equal(item.state,expected,JSON.stringify(item));
    if(expected==='received')assert.ok(item.aiDeclared);
    if(result.ai_step){
      assert.equal(item.aiStep,result.ai_step);assert.equal(item.aiReason,result.ai_reason);
      assert.deepEqual(item.aiTrace,result.ai_trace);assert.equal(item.aiDeclared,false);
    }
    if(['prepared','received','not_submitted'].includes(expected)){
      assert.ok(file.startsWith(home+path.sep));
      fs.appendFileSync(file,' ');
      assert.equal(receipts(key)[platform].state,retryable?'candidate':'uncertain');
    }
    console.log('PASS DOM → Python → 回执 → 防重 → 本地服务',platform,expected);
  }finally{
    if(previous===undefined)delete process.env.HOME;
    else process.env.HOME=previous;
    fs.rmSync(home,{recursive:true,force:true});
  }
}
