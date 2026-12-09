# 上游能力清单（来源标注）

| 能力 | 上游代码位置 | 映序公开入口 |
| --- | --- | --- |
| 抖音视频 | `sau_commands/douyin.py`、`uploader/douyin_uploader/` | `yingxu-publisher publish-batch` |
| 小红书视频/图文 | `sau_commands/xiaohongshu.py`、`uploader/xiaohongshu_uploader/` | `yingxu-publisher social` |
| 快手 | `sau_commands/kuaishou.py`、`uploader/ks_uploader/` | `yingxu-publisher social` |
| 微信视频号 | `sau_commands/tencent.py`、`uploader/tencent_uploader/` | `yingxu-publisher social` |
| B 站 | `sau_commands/bilibili.py`、`uploader/bilibili_uploader/` | `yingxu-publisher social` |
| YouTube | `sau_commands/youtube.py`、`uploader/youtube_uploader/` | `yingxu-publisher sau youtube` |
| 文章/图文渲染 | `sau_commands/article.py`、`utils/article_renderer/` | 按上游兼容入口调用 |

## 映序新增能力

下面这些不是上游原始代码，而是根目录适配层：

- 抖音 POI 位置的名称/地址回读
- 抖音商品 ID、标题、价格、门店数、权益逐项校验
- `location` / `product` 互斥
- 素材 SHA-256、账号绑定、持久化状态、防重复提交
- 原生二进制安装器和 WorkBuddy / 千问办公 / 豆包工作 MCP 配置

代码展示页会把两类能力分开标注，避免把上游功能误认为映序新增功能。
