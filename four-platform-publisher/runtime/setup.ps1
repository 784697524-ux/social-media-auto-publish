# 社媒发布套件 · 一键安装（Windows PowerShell）
#
# 在新电脑上执行：
#   powershell -ExecutionPolicy Bypass -File .\setup.ps1
#
# 会自动完成：Python 环境、Python 依赖、配置文件、Node.js 与 opencli 检查。
# opencli 已内置在 vendor\opencli，不需要联网安装，也不需要 npm。

# 不用 'Stop'：本脚本要跑原生命令并检查 $LASTEXITCODE，
# PowerShell 5.1 下原生 stderr 会变成 ErrorRecord，Stop 会误终止。
$ErrorActionPreference = 'Continue'

$Dir       = Split-Path -Parent $MyInvocation.MyCommand.Path
$SkillDir  = Split-Path -Parent $Dir
Set-Location $Dir

function Info  ($m) { Write-Host "[OK] $m"   -ForegroundColor Green }
function Warn  ($m) { Write-Host "[!]  $m"   -ForegroundColor Yellow }
function Err   ($m) { Write-Host "[X]  $m"   -ForegroundColor Red }
function Step  ($m) { Write-Host "`n$m"      -ForegroundColor Cyan }

Write-Host "=========================================="
Write-Host "  社媒发布套件 · 安装"
Write-Host "=========================================="

$Failed = $false

# ---------- 1. Python 3.10-3.12 ----------
Step "[1/5] 检查 Python..."

function Test-PythonOk {
    param([string]$Bin)
    try {
        $ver = (& $Bin -c "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')" 2>$null | Out-String).Trim()
        if ($LASTEXITCODE -ne 0 -or -not $ver) { return $false }
        $parts = $ver.Trim().Split('.')
        $major = [int]$parts[0]; $minor = [int]$parts[1]
        return ($major -eq 3 -and $minor -ge 10 -and $minor -lt 13)
    } catch { return $false }
}

$Py = $null
foreach ($cand in @('python3.12','python3.11','python3.10','python','py')) {
    $p = Get-Command $cand -ErrorAction SilentlyContinue
    if (-not $p) { continue }
    $exe = $p.Source
    # py launcher 需要额外参数，这里直接用 python.exe 更稳
    if ($cand -eq 'py') { continue }
    if (Test-PythonOk $exe) {
        $Py = $exe
        $v = & $exe -c "import sys;print(f'{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}')"
        Info "Python $v ($exe)"
        break
    }
}

if (-not $Py) {
    Err "未找到 Python 3.10 - 3.12"
    Write-Host "  请安装 Python 3.12：https://www.python.org/downloads/release/python-3129/"
    Write-Host "  安装时务必勾选 Add python.exe to PATH"
    Write-Host "  说明：本套件依赖 opencv-python 等库，暂不支持 Python 3.13+"
    exit 1
}

# ---------- 2. 虚拟环境 ----------
Step "[2/5] 创建虚拟环境..."

$VenvDir = if ($env:SAU_VENV) { $env:SAU_VENV } else { Join-Path $env:USERPROFILE ".local\share\social-publish\venv" }
$VenvPy  = Join-Path $VenvDir "Scripts\python.exe"

$Recreate = $false
if (Test-Path $VenvPy) {
    & $VenvPy -c "import sys" 2>$null | Out-Null
    $sysOk = ($LASTEXITCODE -eq 0)
    & $VenvPy -c "import greenlet" 2>$null | Out-Null
    $greenletOk = ($LASTEXITCODE -eq 0)
    if ($sysOk -and $greenletOk) {
        Info "已存在可用的 venv: $VenvDir"
    } else {
        Warn "现有 venv 不可用，将重建"
        $Recreate = $true
    }
}

if (-not (Test-Path $VenvPy) -or $Recreate) {
    if (Test-Path $VenvDir) { Remove-Item -Recurse -Force $VenvDir }
    New-Item -ItemType Directory -Force -Path (Split-Path $VenvDir) | Out-Null
    & $Py -m venv $VenvDir
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path $VenvPy)) { Err "创建 venv 失败"; exit 1 }
    Info "已创建 venv: $VenvDir"
}

# ---------- 3. Python 依赖 ----------
Step "[3/5] 安装 Python 依赖..."
& $VenvPy -m pip install --quiet --upgrade pip 2>$null | Out-Null

$WheelsDir = Join-Path $Dir "wheels"
if ((Test-Path $WheelsDir) -and (Get-ChildItem $WheelsDir -ErrorAction SilentlyContinue)) {
    Info "使用随包离线 wheels"
    & $VenvPy -m pip install --quiet --no-index --find-links $WheelsDir -e .
    if ($LASTEXITCODE -ne 0) {
        Warn "离线安装失败，尝试联网安装"
        & $VenvPy -m pip install --quiet -e .
    }
} else {
    Info "联网安装依赖（首次约需 1-3 分钟）"
    & $VenvPy -m pip install --quiet -e .
}

if ($LASTEXITCODE -ne 0) {
    Err "依赖安装失败"
    Write-Host "  若网络受限，可换国内镜像后重试："
    Write-Host "  `"$VenvPy`" -m pip install -e . -i https://pypi.tuna.tsinghua.edu.cn/simple"
    exit 1
}
Info "依赖安装完成"

# ---------- 4. 配置文件 ----------
Step "[4/5] 检查配置..."
$Conf = Join-Path $Dir "conf.py"
if (-not (Test-Path $Conf)) {
    Copy-Item (Join-Path $Dir "conf.example.py") $Conf
    Info "已从 conf.example.py 生成 conf.py"
} else {
    Info "conf.py 已存在"
}
foreach ($d in @('cookies','videos','logs','.local')) {
    New-Item -ItemType Directory -Force -Path (Join-Path $Dir $d) | Out-Null
}
Info "目录就绪: cookies\ videos\ logs\ .local\"

# ---------- 5. Node.js + opencli ----------
Step "[5/5] 检查 Node.js 与 opencli..."

$node = Get-Command node -ErrorAction SilentlyContinue
if ($node) {
    $nodeVer = (& node --version).TrimStart('v')
    $nodeMajor = [int]($nodeVer.Split('.')[0])
    if ($nodeMajor -ge 20) {
        Info "Node.js v$nodeVer"
    } else {
        Warn "Node.js 版本过低（需要 20+），当前 v$nodeVer"
        $Failed = $true
    }
} else {
    Warn "未找到 node"
    Write-Host "  请安装 Node.js 20+：https://nodejs.org/"
    $Failed = $true
}

$VendorBridge = Join-Path $SkillDir "vendor\opencli\dist\src\browser\bridge.js"
if (Test-Path $VendorBridge) {
    Info "opencli 已内置（无需安装）"
} else {
    Warn "未找到内置 opencli，将尝试从 npm 安装"
    if (Get-Command npm -ErrorAction SilentlyContinue) {
        npm install -g @jackwener/opencli
    } else {
        Err "缺少内置 opencli 且无 npm 可用"
    }
}

# ---------- 完成 ----------
Write-Host ""
Write-Host "=========================================="
if (-not $Failed) { Write-Host "  安装完成" } else { Write-Host "  安装完成（有项目需处理，见上方 [!]）" }
Write-Host "=========================================="
Write-Host ""
Write-Host "接下来还需要手动做两件事："
Write-Host ""
Write-Host "  1. 在 Chrome 安装 OpenCLI 浏览器扩展"
Write-Host "     打开 chrome://extensions/ → 开启「开发者模式」"
Write-Host "     →「从 Chrome 应用商店安装」搜索 OpenCLI，"
Write-Host "     或到 https://github.com/jackwener/opencli/releases 下载扩展包后"
Write-Host "     点「加载已解压的扩展程序」"
Write-Host ""
Write-Host "  2. 在 Chrome 里登录四个平台（各登一次，之后会记住）"
Write-Host "     抖音:   https://creator.douyin.com"
Write-Host "     快手:   https://cp.kuaishou.com"
Write-Host "     视频号: https://channels.weixin.qq.com"
Write-Host "     B站:    https://member.bilibili.com"
Write-Host ""
Write-Host "  3. 检查登录态"
Write-Host "     .\publish.ps1 check"
Write-Host ""
Write-Host "  4. 发布"
Write-Host "     .\publish.ps1 douyin video.mp4 `"标题`" `"正文`" 标签1,标签2"
Write-Host ""
Write-Host "详细用法见 SKILL.md"