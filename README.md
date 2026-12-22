# Social Media Auto Publish · 映序本地发布组件

> 产品展示页：[`docs/index.html`](docs/index.html) · 上游代码镜像：[`upstream/`](upstream/) · 来源与新增能力均已明确标注。

把 [`dreammis/social-auto-upload`](https://github.com/dreammis/social-auto-upload) 的多平台发布能力，和映序的本地原生发布组件合在一起：一次安装，给 Codex、WorkBuddy、千问办公、豆包工作使用。

![status](https://img.shields.io/badge/release-0.7.0-7c3aed) ![upstream](https://img.shields.io/badge/upstream-pinned-2563eb) ![security](https://img.shields.io/badge/checksum-verified-059669)

## 四平台桌面发布 2.6.0

桌面源码和使用说明位于 [four-platform-publisher](four-platform-publisher/README.md)。支持抖音、快手、微信视频号和 B 站，各平台选择填表、发布或恢复识别内容，再点一次「执行」。标题最多 15 字，话题最多 5 个，支持直接输入 #话题。

本版修复抖音新版位置候选列表的首条选择，并调整视频号对同系列不同标题剧集的查重。已有上传或提交记录继续防重。桌面版与下方 0.7.0 原生组件分别版本管理，现有安装地址保持原版。

下载 [macOS 应用与源码包](https://github.com/784697524-ux/social-media-auto-publish/releases/tag/four-platform-v2.6.0)，依赖与运行方法见[桌面使用说明](four-platform-publisher/使用说明.md)。112 项 Node 测试、80 项 Python 测试及浏览器模拟通过，本版未执行四端真实投稿验收。

## 这次整合了什么

| 能力 | 入口 | 说明 |
| --- | --- | --- |
| 上游多平台发布 | `social` / `sau` | 抖音、快手、小红书、视频号、B 站、YouTube 等，保留上游原始能力 |
| 抖音本地生活 | `publish-batch` | 批量上传、断点状态、账号绑定、幂等防重复 |
| 抖音挂位置 | `location` | 位置是 POI 标签；提交前核对名称/地址，不能当作团购证明 |
| 抖音挂商品 | `product` | 使用商品 ID 和精确商品字段；与位置字段互斥 |
| 原生安装 | `publisher` | 下载 SHA-256 锁定的原生二进制，不要求用户预装 Python、Node 或 OpenCLI |
| MCP 客户端 | `publisher/mcp-*.json` | 可接入 Codex、WorkBuddy、千问办公、豆包工作 |

上游源码固定在 [`ea113097bd14956975129f0008ecccd221d02218`](https://github.com/dreammis/social-auto-upload/tree/ea113097bd14956975129f0008ecccd221d02218)，见[能力对照表](references/upstream-capability-matrix.md)。

## 新用户安装

macOS / Linux：

```bash
curl -fSsL --proto '=https' \
  'https://studio.yingxu.art/publisher-assets/0.7.0/b8e085adb790e963f63c0e5bdd62ab77721811edec154464a51c4ede8012830b/install-publisher.sh' \
  -o /tmp/yingxu-install.sh && sh /tmp/yingxu-install.sh
```

Windows PowerShell：

```powershell
irm https://studio.yingxu.art/publisher-assets/0.7.0/7bfa7eb921a5b6298e9994e0f006c39777a26bba65a07b6800f4387ba908009b/install-publisher.ps1 | iex
```

安装器会按系统架构下载并校验原生组件；不需要另行导入发布包。需要 MCP 时运行 `yingxu-publisher mcp`，配置模板见 [`publisher/`](publisher/)。

## 抖音位置与商品

位置和商品只能二选一，不能为了“同时挂载”把两个字段塞进同一个请求。可复制的请求骨架见 [`publisher/request.example.json`](publisher/request.example.json)。

```json
{
  "platform": "douyin",
  "file": "./approved.mp4",
  "title": "已审核标题",
  "authorized": true,
  "location": {"name": "运行时传入的 POI", "address": "运行时核对的地址"},
  "product": null
}
```

商品模式把 `location` 设为 `null`，并提供 `product.id`、`title`、`search`、`price`、`stores`、`promotion_title`。公开仓库不写死用户的真实位置或商品 ID；实际值只在用户明确授权的任务中传入。

## 安全边界

- 只有用户明确授权才提交；不确定状态只查询，不重试提交。
- 视频和封面在提交前做 SHA-256 校验；状态目录持久化，避免重复投稿。
- 不保存 Cookies、二维码、账号密码或平台 Token；认证由本机客户端完成。
- 位置是标签，不等于商品/优惠已挂载；商品字段必须逐项核对。

详细命令、迁移说明和平台矩阵：

- [`SKILL.md`](SKILL.md) — 智能体路由规则
- [`USAGE.md`](USAGE.md) — 安装、MCP 与请求示例
- [`references/latest-cli.md`](references/latest-cli.md) — 0.7.0 CLI 参考
- [`references/upstream-capability-matrix.md`](references/upstream-capability-matrix.md) — 上游能力对照

MIT © upstream authors. 本仓库的映序适配层仅负责本地运行、字段校验和幂等提交。
