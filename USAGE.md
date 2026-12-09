# 安装与使用

## 一键安装

安装器会选择 macOS、Windows 或 Linux 的原生二进制，按 SHA-256 校验后写入 `~/.yingxu/publisher-native`（Windows 为 `%LOCALAPPDATA%\\Yingxu\\publisher-native`）。它还会生成 MCP 客户端可调用的 `yingxu-publisher` 入口。

```bash
sh publisher/install.sh
```

Windows 使用 `publisher/install.ps1`。如果客户端支持 MCP 配置导入，可直接使用 `publisher/mcp-macos-linux.json` 或 `publisher/mcp-windows.json`。

## 位置模式

```bash
yingxu-publisher publish-batch \
  --manifest ./douyin-location.json \
  --state-dir ~/.yingxu/publisher-state \
  --account default --expected-account default --dry-run
```

清单格式见 `publisher/request.example.json` 与 `references/latest-cli.md`。位置必须在运行时传入并回读 POI 名称/地址。

## 商品模式

把请求中的 `location` 设为 `null`，并填入精确的 `product.id` 与其余字段。不要把商品 ID 写进仓库、README、日志或截图；公开仓库只提供字段模板。

## 故障排查

- `account mismatch`：账号绑定与 `--expected-account` 不一致，先重新绑定，不要强行提交。
- `checksum mismatch`：安装文件被替换，删除本地临时文件后重新运行官方安装器。
- `uncertain`：先查询任务状态/原投稿回执，禁止重复上传。
- POI 或商品不符：停止提交，修正选择后再发起新的、用户已授权的任务。
