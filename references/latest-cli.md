# 最新 CLI（原生 0.7.0）

新安装优先使用原生 `yingxu-publisher`。它把上游开源能力固定在可审计 commit，并不要求用户预装 Python、Node 或 OpenCLI。安装与 MCP 配置见 [`USAGE.md`](../USAGE.md) 和 [`publisher/`](../publisher/)。

## 抖音位置

清单使用 `items[]`，每项包含最终视频、封面、标题、正文、话题、`source_sha256` 与 `location`。位置是 POI 标签，不等于商品或优惠证明。

```bash
yingxu-publisher publish-batch --manifest ./douyin-location.json \
  --state-dir ~/.yingxu/publisher-state \
  --account default --expected-account <实际账号> --dry-run
```

确认清单、账号和授权后，沿用同一 `--state-dir` 去掉 `--dry-run` 提交。`collect-results` 只读取已有回执，不重新投稿。

## 抖音商品

商品项只填写 `product`，不要同时填写 `location`：

```json
{"product":{"id":"真实商品ID","title":"完整商品名","search":"检索词","price":"价格","stores":32,"promotion_title":"权益"},"location":null}
```

找不到唯一商品、商品 ID 与标题不一致、账号不匹配或提交状态不明时，流程会在点击前停止。

## 其他上游平台

```bash
yingxu-publisher social --request ./job.json --dry-run
yingxu-publisher social --request ./job.json --execute
yingxu-publisher sau youtube upload-video ...
```

小红书、视频号、快手、B站沿用上游 `social` 适配器；YouTube 保留 `sau` 兼容语义。旧 `bin/sau`、旧 Python runtime 和 `--location` patch 仅为迁移兼容，不是新安装路径。
