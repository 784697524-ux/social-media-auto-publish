#!/bin/bash
# 社媒发布套件 · 一键安装（macOS / Linux）
#
# 在新电脑上执行：./setup.sh
#
# 会自动完成：Python 环境、Python 依赖、配置文件、Node.js 与 opencli 检查。
# opencli 已内置在 vendor/opencli，不需要联网安装，也不需要 npm。

set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SKILL_DIR="$(cd "$DIR/.." && pwd)"
cd "$DIR"

RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; BLUE='\033[0;34m'; NC='\033[0m'
info()  { printf "${GREEN}[✓]${NC} %s\n" "$1"; }
warn()  { printf "${YELLOW}[!]${NC} %s\n" "$1"; }
error() { printf "${RED}[✗]${NC} %s\n" "$1"; }
step()  { printf "\n${BLUE}%s${NC}\n" "$1"; }

echo "=========================================="
echo "  社媒发布套件 · 安装"
echo "=========================================="

FAILED=0

# ---------- 1. Python 3.10-3.12 ----------
step "[1/5] 检查 Python..."

# pyproject 要求 >=3.10,<3.13，所以 3.13+ 不能选
python_ok() {
  local bin="$1"
  [ -x "$bin" ] || return 1
  local ver
  ver=$("$bin" -c 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}")' 2>/dev/null) || return 1
  local major=${ver%%.*} minor=${ver##*.}
  [ "$major" -eq 3 ] && [ "$minor" -ge 10 ] && [ "$minor" -lt 13 ]
}

# 排除应用内置的签名 Python（编译出的 .so 会因 Team ID 不匹配而无法加载）
is_app_python() {
  case "$1" in
    *.app/Contents/Resources/*) return 0 ;;
    *) return 1 ;;
  esac
}

PY=""
for cand in python3.12 python3.11 python3.10 python3; do
  P=$(command -v "$cand" 2>/dev/null) || continue
  REAL=$(readlink -f "$P" 2>/dev/null || echo "$P")
  if is_app_python "$REAL"; then
    warn "跳过应用内置 Python: $REAL"
    continue
  fi
  if python_ok "$P"; then
    PY="$P"
    info "Python $("$P" -c 'import sys;print(f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}")') ($REAL)"
    break
  fi
done

# 回退：常见安装位置
if [ -z "$PY" ]; then
  for cand in /opt/homebrew/bin/python3.12 /usr/local/bin/python3.12 \
              /opt/homebrew/bin/python3.11 /usr/local/bin/python3.11 \
              /opt/homebrew/bin/python3 /usr/local/bin/python3; do
    if python_ok "$cand"; then
      PY="$cand"
      info "Python $("$cand" -c 'import sys;print(f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}")') ($cand)"
      break
    fi
  done
fi

if [ -z "$PY" ]; then
  error "未找到 Python 3.10 - 3.12"
  echo "  说明：本套件依赖 opencv-python 等库，暂不支持 Python 3.13+"
  echo "  macOS:  brew install python@3.12"
  echo "  Ubuntu: sudo apt install python3.12 python3.12-venv"
  exit 1
fi

# ---------- 2. 虚拟环境 ----------
step "[2/5] 创建虚拟环境..."

VENV_DIR="${SAU_VENV:-$HOME/.local/share/social-publish/venv}"
mkdir -p "$(dirname "$VENV_DIR")"

RECREATE=false
if [ -x "$VENV_DIR/bin/python" ]; then
  if ! "$VENV_DIR/bin/python" -c "import sys" >/dev/null 2>&1; then
    warn "现有 venv 的 Python 无法运行，将重建"
    RECREATE=true
  elif ! "$VENV_DIR/bin/python" -c "import greenlet" >/dev/null 2>&1; then
    warn "现有 venv 的 C 扩展加载失败（签名不匹配），将重建"
    RECREATE=true
  else
    info "已存在可用的 venv: $VENV_DIR"
  fi
fi

if [ ! -x "$VENV_DIR/bin/python" ] || [ "$RECREATE" = true ]; then
  rm -rf "$VENV_DIR"
  "$PY" -m venv "$VENV_DIR"
  info "已创建 venv: ${VENV_DIR}（基于 ${PY}）"
fi

# ---------- 3. Python 依赖 ----------
step "[3/5] 安装 Python 依赖..."
"$VENV_DIR/bin/python" -m pip install --quiet --upgrade pip 2>/dev/null || true

# 优先用随包 wheels（离线可用），没有则联网安装
if [ -d "$DIR/wheels" ] && [ -n "$(ls -A "$DIR/wheels" 2>/dev/null)" ]; then
  info "使用随包离线 wheels"
  if "$VENV_DIR/bin/python" -m pip install --quiet --no-index --find-links "$DIR/wheels" -e . 2>&1 | tail -3; then
    info "依赖安装完成（离线）"
  else
    warn "离线安装失败，尝试联网安装"
    if "$VENV_DIR/bin/python" -m pip install --quiet -e . 2>&1 | tail -3; then
      info "依赖安装完成"
    else
      error "依赖安装失败"; exit 1
    fi
  fi
else
  info "联网安装依赖（首次约需 1-3 分钟）"
  if "$VENV_DIR/bin/python" -m pip install --quiet -e . 2>&1 | tail -5; then
    info "依赖安装完成"
  else
    error "依赖安装失败"
    echo "  若网络受限，可换国内镜像后重试："
    echo "  $VENV_DIR/bin/python -m pip install -e . -i https://pypi.tuna.tsinghua.edu.cn/simple"
    exit 1
  fi
fi

# ---------- 4. 配置文件 ----------
step "[4/5] 检查配置..."
if [ ! -f "conf.py" ]; then
  if [ -f "conf.example.py" ]; then
    cp conf.example.py conf.py
    info "已从 conf.example.py 生成 conf.py"
  else
    error "缺少 conf.example.py"; exit 1
  fi
else
  info "conf.py 已存在"
fi

mkdir -p cookies videos logs .local
info "目录就绪: cookies/ videos/ logs/ .local/"

# ---------- 5. Node.js + opencli ----------
step "[5/5] 检查 Node.js 与 opencli..."

if command -v node >/dev/null 2>&1; then
  NODE_VER=$(node --version | sed 's/v//')
  NODE_MAJOR=${NODE_VER%%.*}
  if [ "$NODE_MAJOR" -ge 20 ]; then
    info "Node.js v$NODE_VER"
  else
    warn "Node.js 版本过低（需要 20+），当前 v$NODE_VER"
    FAILED=1
  fi
else
  warn "未找到 node"
  FAILED=1
fi

# opencli 内置在 vendor/opencli，无需安装
if [ -f "$SKILL_DIR/vendor/opencli/dist/src/browser/bridge.js" ]; then
  info "opencli 已内置（无需安装）"
else
  warn "未找到内置 opencli，将尝试从 npm 安装"
  if command -v npm >/dev/null 2>&1; then
    npm install -g @jackwener/opencli 2>&1 | tail -3 && info "opencli 安装完成" || warn "opencli 安装失败"
  else
    error "缺少内置 opencli 且无 npm 可用"
  fi
fi

# ---------- 完成 ----------
echo
echo "=========================================="
if [ "$FAILED" -eq 0 ]; then
  echo "  安装完成"
else
  echo "  安装完成（有项目需处理，见上方 [!]）"
fi
echo "=========================================="
echo
echo "接下来还需要手动做两件事："
echo
echo "  1. 在 Chrome 安装 OpenCLI 浏览器扩展"
echo "     打开 chrome://extensions/ → 开启「开发者模式」"
echo "     →「从 Chrome 应用商店安装」搜索 OpenCLI，"
echo "     或到 https://github.com/jackwener/opencli/releases 下载扩展包后"
echo "     点「加载已解压的扩展程序」"
echo
echo "  2. 在 Chrome 里登录四个平台（各登一次，之后会记住）"
echo "     抖音:   https://creator.douyin.com"
echo "     快手:   https://cp.kuaishou.com"
echo "     视频号: https://channels.weixin.qq.com"
echo "     B站:    https://member.bilibili.com"
echo
echo "  3. 检查登录态"
echo "     ./publish.sh check"
echo
echo "  4. 发布"
echo "     ./publish.sh douyin video.mp4 \"标题\" \"正文\" 标签1,标签2"
echo
echo "详细用法见 SKILL.md"
echo