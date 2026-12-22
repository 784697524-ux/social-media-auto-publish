# 四平台发布 2.6.0

[更新记录](CHANGELOG.md) · [第三方来源与授权](THIRD_PARTY.md)

四个平台均可单独选择仅填表、发布或恢复识别内容，再点击底部「执行」。选择发布即自动提交，不再额外确认。每端标题最多 15 字，话题栏支持 #话题 输入，最多 5 个。抖音按搜索顺序选择首个可用位置。视频号区分同系列不同标题的剧集。

2.5.4 抖音恢复本次任务绑定的编辑标签页并等待标题、正文框同时就绪，沿用双封面回读。视频号兼容历史 export/ 作品编号。原回执仍然防重。

macOS 本地程序，用同一条原片发布到抖音、快手、微信视频号和 B 站。可在页面中逐个平台修改文案，单独操作或按勾选顺序串行运行。源码可编辑，没有解锁步骤。日常使用见[使用说明](使用说明.md)。

2.5.3 修正视频号作品编号异常引起的查重中断。B 站支持按名称核对分区、5 个标签及缺横图时在原页手选视频帧。自动投稿仍要求实际的 4:3 图和可核实的分区。原生页独立投稿也可仅登记本地防重，保留自动回执。查看平台卡片下方的详情可区分工具动作、人工核实和平台证据。

2.5.2 增加快手作者声明下拉框、视频号和 B 站选中值核对，以及人工完成后登记结果的本地防重保护。人工确认与自动回执分别保存。详见[回执接口](docs/API文档.md)和[操作说明](使用说明.md)。离线回归可运行 `python3 tests/run-offline.py --help` 查看选项。模拟通过不能证明平台已受理。

## 开发与构建

使用 Node.js 20+、Python 3.10 至 3.12、已登录的 Chrome 和连接中的 OpenCLI 扩展。建议安装 ffprobe，视频号查重遇到空白旧稿时需要时长证据。OpenCLI 客户端随包提供。当前电脑沿用已有 Python 环境。新电脑首次配置可执行 `bash runtime/setup.sh`，默认使用用户目录的虚拟环境。

```sh
node server/index.mjs
node --test tests/*.test.mjs
PYTHONPATH="$PWD/runtime" "$HOME/.local/share/social-publish/venv/bin/python" -B tests/test_jobs.py
./build.sh sync
./build.sh source
./build.sh full
```

开发服务只监听 127.0.0.1，默认端口 51800，已占用时以终端 READY 行为准。用 MC_PORT 自定义。sync 把项目目录的源码同步进本地 App，常驻进程空闲时可用 `launchctl kickstart -k "gui/$(id -u)/com.yintai.multi.publish"` 更新服务，然后刷新页面。source 和 full 分别在 outputs 生成纯源码包和带 App 的源码包，都不含机器专属虚拟环境、账号数据、历史回执和用户素材。

具体实现见[开发文档](docs/开发文档.md)、[技术路径](docs/技术路径.md)和[本地接口](docs/API文档.md)。

2.1 增加视频号自动原创。新任务在桌面发布界面中默认启用，发布前确认框会显示协议名称。可在视频号页签选择其他方式。离线检查和仅填表均不勾选协议。断网模拟测试见 `tests/original-browser.mjs`。

2.2 支持核对视频号原创确认中断的旧任务。原编辑页已关闭时可从「核对视频号作品」开始，完成只读查重后，单独确认是否重新上传。该功能需要 ffprobe。其他平台和其他结果未知的回执继续防重。

2.3 将桌面工具发起的登录检查、仅填表、发布和视频号查重定位到同一 Chrome 窗口。检查使用右侧临时标签页，发布按平台保留独立标签页。请在 Chrome 普通窗口内保持工具页打开。

2.4 支持多个 Chrome 个人资料同时连接。桌面操作自动跟随发起页，不修改 OpenCLI 默认资料。检测会区分「已登录」「待登录」和「未能核实」。

2.4.1 新增抖音双封面弹窗适配。识别可见的主画布、封面比例和位置回读，上传与保存错误会保留原稿。测试时请选「仅填表」，正式发布会在填毕后自动提交。

2.4.2 增加「清空发布状态」。先备份当前原片的本地记录，再解除选中平台或全部四端的锁定。批量任务运行时可停止整批并清空。重置不操作平台网页。打开已有记录的视频时，不再自动勾选其他平台。

2.4.3 区分视频号编辑页没有原创入口、原创控件异常、协议未确认三种情况。正式发布会提示所选方式。原稿停在声明步骤时，请在已打开的视频号助手中处理，切换本地选项不会重新提交原稿。

2.4.4 抖音挂位置只需填写名称。仅填表和发布共用一次搜索，先找全名相同的门店，没有时取第一条可选结果。旧版地址和首条开关均不参与选店。

设置 `MC_PLAYWRIGHT` 为本机 Playwright 模块路径后可用 `node tests/tencent-entry-browser.mjs`、`node tests/original-browser.mjs`、`node tests/reset-browser.mjs`、`node tests/douyin-cover-browser.mjs`、`node tests/douyin-location-ui.mjs` 和 `node tests/douyin-location-browser.mjs` 在独立无网络浏览器中测试。后端归档测试见 `tests/test_reset_jobs.py`，停止模拟子进程及接口测试见 `tests/reset-http.test.mjs`。

## 2.5.0 资料包与声明

支持从资料包根目录或 01 成片关联封面和专稿，提供只读视频预览、手选封面、话题替换、账号核对入口和分平台回执。AI 标注在识别、任务计划和网页声明核对间传递，缺失证据会停止。B 站新稿保留标点。使用说明详见[分文件夹的资料包](使用说明.md)。

回归测试可用本机 Playwright 和配套的无界面 Chromium 运行，不连接现有 Chrome。MC_TEST_PACKAGE 是可选的只读样本目录，以下实包检查针对这次「老板这18万」样本。模拟页面仅验证程序行为。

```sh
export SAU_VENV="$PWD/四平台发布.app/Contents/Resources/venv"
export MC_TEST_PACKAGE="$HOME/Downloads/老板这18万_完整视频发布资料包"
node --test tests/*.test.mjs
PYTHONPATH="$PWD/runtime" "$SAU_VENV/bin/python" -B -m unittest discover -s tests -p 'test*.py'
node tests/package-ui.mjs
node tests/bili-title-browser.mjs
node tests/ai-bridge-browser.mjs
```

## 2.5.1 三端投稿核验

快手改用分块文件传递并核对 SHA-256。视频号与 B 站增加旧稿、上传完成、封面、声明和投稿结果检查。三端保留分阶段回执，点击失联后不自动重发。抖音继续使用原先的单次点击策略。

本机已具备 Playwright 和独立 Chromium 时，可在此目录执行离线回归。使用已安装的 Node 版 Playwright 或通过 MC_PLAYWRIGHT 指明其包目录。脚本使用临时 HOME、临时任务和本地模拟表单。可省略 --package 以跳过指定资料包的界面用例。追加 --legacy 和可信的 2.5.0 代码目录，可模拟旧版文件选择被拒。

```sh
python3 tests/run-offline.py --package "$HOME/Downloads/老板这18万_完整视频发布资料包"
```

运行结果写入 .qa 下带时间的目录，包含 results.json 和各组原始日志。测试没有连接真实平台，无法证明线上控件、平台审核或账号权限可用。
