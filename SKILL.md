# Social Media Auto Publish Skill

## 路由

优先调用已安装的原生 `yingxu-publisher`（版本 0.7.0 或更新）；它把上游 `social-auto-upload` 固定版本封装在本地，不依赖用户系统 Python、Node 或 OpenCLI。

- 抖音本地生活：`yingxu-publisher publish-batch --manifest <json> --state-dir <dir>`
- 其他上游平台：`yingxu-publisher social --request <json>`
- YouTube 兼容入口：`yingxu-publisher sau youtube ...`
- MCP：`yingxu-publisher mcp`

旧版环境若尚未升级，可暂时使用仓库内原有 `bin/yingxu-publish` 兼容入口；新安装应走 `publisher/install.sh` 或官方安装器。

## 抖音位置 / 商品规则

位置和商品是互斥模式：

```json
{"location": {"name": "真实 POI", "address": "核对后的地址"}, "product": null}
```

或：

```json
{"location": null, "product": {"id": "真实商品ID", "title": "商品标题", "search": "检索词", "price": "价格", "stores": ["门店"], "promotion_title": "权益"}}
```

不得猜测 POI、商品 ID、价格或权益。位置选择要回读名称与地址；商品选择要回读商品 ID 与商品标题。位置标签不等于团购挂载成功。

## 发布前检查

1. 确认 `authorized=true`、目标账号和目标平台。
2. 确认文件存在，并核对 `source_sha256` / `cover_sha256`。
3. 确认位置与商品仅一个非空。
4. 先运行 `--dry-run`；只有用户明确授权时才提交。
5. 成功后保存原投稿回执；状态不明时只查询原任务，不重复提交。
