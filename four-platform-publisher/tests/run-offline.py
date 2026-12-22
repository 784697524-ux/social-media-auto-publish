"""Reproducible local regression. Never run publisher entry points against a user session."""
from concurrent.futures import ThreadPoolExecutor
import argparse
import datetime
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time

root = Path(__file__).resolve().parents[1]
tests = root / "tests"
app = root / "四平台发布.app/Contents/Resources"
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--package",type=Path,help="只读测试资料包（老板这18万）")
parser.add_argument("--legacy",type=Path,help="可选，可信的旧版源码用于复现原生文件选择拒绝")
parser.add_argument("--previous",type=Path,help="可选，可信的 2.5.1 源码用于复现旧版作者声明故障")
parser.add_argument("--logs",type=Path,default=root/".qa")
args = parser.parse_args()
venv = Path(os.environ.get("SAU_VENV",app/"venv")).resolve()
python = venv/"bin/python"
if not python.is_file():
    parser.error("请指定 SAU_VENV")
stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S-%f")
dest = args.logs.resolve()/("offline-"+stamp)
if args.package and dest.is_relative_to(args.package.resolve()):
    parser.error("请将日志放在素材目录之外")
dest.mkdir(parents=True,exist_ok=False)
print(dest,flush=True)
env = dict(PATH=os.environ["PATH"],LANG="en_US.UTF-8",PYTHONPATH=str(root/"runtime"),
    PYTHONDONTWRITEBYTECODE="1",SAU_VENV=str(venv),SAU_DIR=str(root/"runtime"),
    npm_config_offline="true",PLAYWRIGHT_BROWSERS_PATH=os.environ.get("PLAYWRIGHT_BROWSERS_PATH",
       str(Path.home()/"Library/Caches/ms-playwright")))
if os.environ.get("MC_PLAYWRIGHT"):
    env["MC_PLAYWRIGHT"]=os.environ["MC_PLAYWRIGHT"]
if os.environ.get("MC_TEST_DOUYIN_DIR"):
    env["MC_TEST_DOUYIN_DIR"]=str(Path(os.environ["MC_TEST_DOUYIN_DIR"]).resolve(strict=True))
if args.previous:
    env["MC_TEST_PREVIOUS"]=str(args.previous.resolve(strict=True))
if args.legacy:
    env["MC_TEST_LEGACY"]=str(args.legacy.resolve(strict=True))
jobs=[("Node",["node","--test",*map(str,sorted(tests.glob("*.test.mjs")))]),
      ("Python",[str(python),"-B","-m","unittest","discover","-s","tests","-p","test*.py"])]
if args.package:
    env["MC_TEST_PACKAGE"]=str(args.package.resolve(strict=True))
    jobs.append(("package-ui",["node","tests/package-ui.mjs"]))
for name in ("ai-bridge-browser","bili-title-browser","bili-flow-browser","douyin-cover-browser",
             "douyin-fields-browser","douyin-location-browser","douyin-location-ui","kuaishou-flow-browser","original-browser",
             "manual-browser","kuaishou-declaration-browser","other-declaration-browser",
             "reset-browser","tencent-entry-browser","tencent-flow-browser"):
    jobs.append((name,["node","tests/"+name+".mjs"]))

def run(job):
    name,command=job
    start=time.monotonic()
    with tempfile.TemporaryDirectory(prefix="offline-") as d,(dest/(name+".log")).open("w") as out:
        cfg=dict(env,HOME=d,TMPDIR=d)
        if name=="manual-browser":
            cfg["MC_MANUAL_SCREENSHOT"]=str(dest/"人工确认演练.png")
        if name=="package-ui":
            cfg["MC_TEST_SCREENSHOT"]=str(dest/"资料包预览.png")
        try:
            rc=subprocess.run(command,env=cfg,cwd=root,stdout=out,stderr=subprocess.STDOUT,timeout=180).returncode
        except subprocess.TimeoutExpired:
            rc=124
    print("PASS" if rc==0 else "FAIL",name,flush=True)
    return dict(name=name,exit=rc,seconds=round(time.monotonic()-start,2))

# Keep timing-sensitive HTTP cases apart from the DOM fixtures.
results=[run(jobs[0])]
with ThreadPoolExecutor(max_workers=2) as pool:
    results.extend(pool.map(run,jobs[1:]))
summary=dict(version=(root/"web/index.html").read_text().split("<small>")[1].split("</small>")[0],
             local_time=stamp,package=bool(args.package),legacy=bool(args.legacy),previous=bool(args.previous),tests=results)
(dest/"results.json").write_text(json.dumps(summary,ensure_ascii=False,indent=2)+"\n")
raise SystemExit(int(any(t["exit"] for t in results)))
