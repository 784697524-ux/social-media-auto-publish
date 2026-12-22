#!/bin/bash
# 社媒一键发布
#
# 用法:
#   ./publish.sh check                              # 检查四平台登录态
#   ./publish.sh douyin   <视频> <标题> <正文> [标签]
#   ./publish.sh kuaishou <视频> <标题> <正文> [标签]
#   ./publish.sh tencent  <视频> <标题> <正文> [标签]
#   ./publish.sh bilibili <视频> <标题> <正文> [标签] [分区号]
#   ./publish.sh all      <视频> <标题> <正文> [标签]  # 发全部四平台
#
# 抖音挂位置:
#   ./publish.sh douyin <视频> <标题> <正文> <标签> \
#     --location "合肥滨湖银泰"
#
# 抖音挂团购:
#   ./publish.sh douyin <视频> <标题> <正文> <标签> \
#     --product-id <商品ID> --product-search <关键词> \
#     --product-price <价格> --product-stores <门店数> \
#     --promotion-title <推广标题>

set -uo pipefail
export PYTHONDONTWRITEBYTECODE=1
umask 077

SAU_DIR="${SAU_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/runtime}"
# 账号名只影响 patchright 后端的 cookie 文件名；opencli 后端不用它。
ACCOUNT="${SAU_ACCOUNT:-$(id -un 2>/dev/null || echo default)}"

# 定位 venv：显式 SAU_VENV 优先，其次技能内，最后外部共享位置。
# 同时兼容 Windows 的 Scripts/ 目录（Git Bash 下运行的情况）。
VENV=""
for cand in "${SAU_VENV:-}" "$SAU_DIR/.venv" "$HOME/.local/share/social-publish/venv" "$SAU_DIR/../venv"; do
  [ -n "$cand" ] || continue
  if [ -x "$cand/bin/python" ]; then
    VENV="$cand"; break
  fi
  if [ -x "$cand/Scripts/sau.exe" ]; then
    VENV="$cand"; break
  fi
done

if [ -z "$VENV" ]; then
  echo "错误：找不到 Python 环境" >&2
  echo "请先运行: $SAU_DIR/setup.sh" >&2
  exit 1
fi

if [ -x "$VENV/bin/python" ]; then
  SAU=("$VENV/bin/python" "$SAU_DIR/sau_cli.py")
else
  SAU=("$VENV/Scripts/sau.exe")
fi

# SAU_DIR 本身就是 runtime 目录。sau 依赖该目录下的 sau_cli 模块，
# 必须设置 PYTHONPATH 并在此目录运行，否则报 ModuleNotFoundError: No module named 'sau_cli'
export PYTHONPATH="$SAU_DIR${PYTHONPATH:+:$PYTHONPATH}"
# The local runner owns argument routing, per-platform receipts and continuation.
if [ "${1:-}" = all ]; then
  shift
  RUNNER_PY="$VENV/bin/python"
  [ -x "$RUNNER_PY" ] || RUNNER_PY="$VENV/Scripts/python.exe"
  export SAU_ACCOUNT="$ACCOUNT"
  exec "$RUNNER_PY" "$SAU_DIR/publish_all.py" "$@"
fi


PLATFORM="${1:-}"
if [ -z "$PLATFORM" ]; then
  sed -n '2,24p' "$0" | sed 's/^# \{0,1\}//'
  exit 1
fi
shift

# ---------- check ----------
if [ "$PLATFORM" = "check" ]; then
  cd "$SAU_DIR" || exit 1
  echo "=== 检查四平台登录态 ==="
  ALL_OK=0
  for p in douyin kuaishou tencent bilibili; do
    printf "  %-10s " "$p"
    R=$("${SAU[@]}" "$p" check --account "$ACCOUNT" 2>&1 | tail -1)
    echo "$R"
    [ "$R" != "valid" ] && ALL_OK=1
  done
  echo
  if [ $ALL_OK -eq 0 ]; then
    echo "全部就绪，可以发布"
    exit 0
  else
    echo "有平台未登录，请在 Chrome 里登录对应平台后重试"
    exit 1
  fi
fi

# A single platform shares the very same ledger and browser lock.
case "$PLATFORM" in
  douyin|kuaishou|tencent|bilibili) ;;
  *) echo "平台参数错误" >&2; exit 2;;
esac
if (( $# < 3 )); then echo "需指定视频、标题、正文" >&2; exit 2; fi
video=$1; title=$2; desc=$3; shift 3
tags=''
if (( $# )) && [[ "$1" != --* ]]; then tags=$1; shift; fi
if [[ "$PLATFORM" == bilibili && "${1:-}" =~ ^[0-9]+$ ]]; then
  tid=$1; shift
  set -- --tid "$tid" "$@"
fi
export SAU_ACCOUNT="$ACCOUNT"
exec "$VENV/bin/python" "$SAU_DIR/publish_all.py" --only "$PLATFORM" "$@" -- "$video" "$title" "$desc" "$tags"
