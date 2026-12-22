#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
mode=${1:-sync}
case "$mode" in source|full|sync) ;; *) echo "可用参数 sync / source / full"; exit 2;; esac
APP="四平台发布.app"
R="$APP/Contents/Resources"
for f in server/*.mjs runtime/uploader/opencli_backend/*.mjs; do node --check "$f"; done
node --input-type=module --check < web/app.js
bash -n desktop/launcher
bash -n publish.sh
# Copy only code and static assets. Never package user cookies, videos, or a machine-specific venv.
copy_runtime() {
  mkdir -p "$1"
  rsync -a --exclude=cookies --exclude=logs --exclude=videos --exclude=.local --exclude=.venv \
    --exclude='*.log' --exclude='*.pyc' --exclude=__pycache__ --exclude='*.egg-info' --exclude=.DS_Store \
    server web runtime vendor publish.sh "$1/"
}
build_app(){
  mkdir -p "$1/Contents/MacOS"
  cp desktop/launcher "$1/Contents/MacOS/"
  cp desktop/Info.plist "$1/Contents/"
  copy_runtime "$1/Contents/Resources"
  cp desktop/AppIcon.icns "$1/Contents/Resources/"
}
if [ "$mode" = sync ]; then
  if [ -f "$R/.port" ]; then
    p=$(cat "$R/.port")
    if [[ "$p" =~ ^[0-9]+$ ]] && curl --noproxy '*' -sf -m 2 "http://127.0.0.1:$p/api/health" | grep -q '"running":true'; then
      echo "有任务运行中，暂不更新"; exit 1
    fi
  fi
  build_app "$APP"
  echo "应用源码已同步"
  exit 0
fi
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
dest="$stage/四平台发布"
copy_runtime "$dest"
cp -R README.md 使用说明.md CHANGELOG.md THIRD_PARTY.md docs build.sh tests desktop "$dest/"
if [ "$mode" = full ]; then build_app "$dest/$APP"; fi
mkdir -p outputs
archive="$PWD/outputs/四平台发布-2.6.0-$mode.zip"
python3 desktop/archive.py "$dest" "$stage/out.zip"
mv "$stage/out.zip" "$archive"
unzip -tq "$archive"
