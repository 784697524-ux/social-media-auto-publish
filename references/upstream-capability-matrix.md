# 上游能力对照

上游仓库：[`dreammis/social-auto-upload`](https://github.com/dreammis/social-auto-upload)，本适配固定到 commit `ea113097bd14956975129f0008ecccd221d02218`。

| 上游能力 | 本仓库入口 | 适配说明 |
| --- | --- | --- |
| Douyin / 抖音 | `yingxu-publisher publish-batch` | 增加账号绑定、状态目录、幂等保护、位置/商品字段校验 |
| Xiaohongshu / 小红书 | `yingxu-publisher social` | 沿用上游登录与发布流程 |
| Kuaishou / 快手 | `yingxu-publisher social` | 沿用上游发布器 |
| Tencent Video / 视频号 | `yingxu-publisher social` | 沿用上游发布器 |
| Bilibili / B 站 | `yingxu-publisher social` | 沿用上游发布器 |
| YouTube | `yingxu-publisher sau youtube` | 保留 `sau` 兼容语义 |

本适配层没有把平台 Cookie 或账号凭据提交到 GitHub。它只把原始请求转换成受校验的本地任务；平台登录仍由用户本机完成。
