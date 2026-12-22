# 本机 HTTP 接口 2.5.4

2.5.4 抖音编辑页不可见返回 editor_visibility 和 editor_not_visible。输入框未挂载返回 editor 和 editor_not_ready。文案填写失败停在 fields。均未提交且保留现场。视频号接受 export/ 加 20 至 256 位字母、数字、下划线或短横线，编号整体按一个键校验。

请求主机为启动时显示的 127.0.0.1 和实际端口。POST 发送 JSON，提供 X-Publisher 头，值为 2。只允许同源网页。浏览器刷新后重新扫描以获取新的 scan 标识。旧版不带明确模式的提交入口已停用。

| 方法 | 接口 | 说明 |
| --- | --- | --- |
| GET | /api/health | 服务版本、PID、占用情况 |
| GET | /api/env | 环境、平台标签、限制、账号核对链接 accountLinks |
| POST | /api/scan | dir 为素材目录绝对路径，video 可指定目录中的某条视频。返回 info、scan 标识和原片指纹 |
| GET | /api/cover?scan=…&i=… | 已扫描图片预览，i 从 0 开始 |
| GET 或 HEAD | /api/video?scan=… | 已选原片预览，支持单段字节范围，未传任意文件路径 |
| POST | /api/pick-cover | scan 和布尔值 wide，使用本机选择框添加指定比例的封面，返回 i 和 cover |
| POST | /api/pick | 打开系统目录选择框 |
| POST | /api/check | 在工具页右侧的临时标签页逐平台检测登录，返回 status、accounts 和 checkedAt。无唯一可见账号时名称为 null |
| POST | /api/review-tencent | 传入 scan，核对中断的原创任务和当前账号作品列表。只读平台，返回 results |
| POST | /api/run | scan、mode、targets。mode 为 dry、prepare 或 publish。返回 202 仅表示开始执行。忙时返回 409 |
| GET | /api/status?key=… | key 为 SHA-256。busy 表示服务占用，task 是本进程最近一次操作，results 为各平台持久回执摘要 |
| POST | /api/confirm-manual | 同源请求。scan、platform、manualToken、status 和 acknowledged 为 true。返回 result，仅追加本人确认 |
| POST | /api/reset | scan、platforms、resetToken。使用当前原片 status 返回的 resetToken，platforms 为单个平台或全部四个平台的数组。返回 cleared、archive 和 stopped |

2.5.0 的扫描结果含 dir、root、isPackage、aiGenerated、fictional、financialFiction、copies、platforms 和 covers。指定的 video 必须来自当前可选清单。每端可传匹配的 copyFile 或手写字段。预览按扫描标识和索引取文件。调用前重新检查已选文件身份。

请求体顶层 aiGenerated 为 true 或资料包要求 AI 标注时，各端计划均启用 AI，禁止视频号原创声明与旧原创重试。B 站视频新稿预检上限 80 字符，字符数以 Unicode 码点计，真实网页更严时停止。AI 声明以回执的 aiRequired、aiDeclared、aiLabel 核对。登录名称只用于展示。回执异常时 globalConflict 表示四端防重，resetBlocked 表示禁止清空，服务不发 resetToken。

清空前由用户确认。运行中的原片只能整批停止并清空，其他原片、并发操作或状态已变化时会拒绝。服务只停止自己创建的任务进程组，随后在发布锁内备份并移走本地记录。请求无法撤回已发出的平台操作。服务不会接受外部传入的进程号和回执目录。

离线校验示例

```json
{"scan":"替换为实际扫描标识","mode":"dry","targets":{"douyin":{"title":"本地离线测试","desc":"","tags":["示例"],"cover":null,"landscape":null,"extra":{}}}}
```

targets 使用 douyin、kuaishou、tencent、bilibili。cover 与 landscape 使用列表里的完整路径。抖音挂位置只传 extra.location（位置名称）。去掉首尾空白后按全名逐字匹配，取第一个同名项（exact），没有时取首个可选结果（first_result）。旧 locationAddress、firstResult 字段不参与选择。团购与位置互斥，团购字段为 productId、productSearch、productPrice、productStores、promotionTitle。视频号 extra.originalChoice 可选 auto（桌面非 AI 新任务默认，自动勾选协议和声明原创）、ask（保留原创弹窗）、direct（不声明原创，在可选分成提醒中直接发表）。旧接口调用缺省时按 ask 处理。prepare 不执行协议勾选，dry 仅生成计划。B 站 extra 使用 categoryName 和 declaration。仅旧调用兼容显式 tid，两者互斥。禁止将前端勾选状态当作平台受理凭据。

视频号旧任务仅在 results.tencent.canReview 为真时显示核对入口。核对通过后返回 account 和 retryToken，原始 state 保持不变。用户核实账号、确认未发表并同意重新上传后，单独提交视频号请求，在请求体顶层附上 retryToken。此凭据与原片、原回执内容和查重时间绑定，限 24 小时内使用一次。dry 无需附带。核对失败时读取最新状态，禁止自动重发。

2.3 桌面界面在 check、review-tencent 和非离线 run 请求中传入 tabMarker，同时将当前标签页的片段临时设为 #mc- 加该 UUID。服务仅在同源首页中定位发起页，向子进程传递经验证的标签页编号和来源。未传入标记时仅在唯一活动工具页可识别时继续。检查结束或请求返回时恢复原地址。

2.4 会在连接中的各个 Chrome 个人资料内仅查找本地发布工具页，用 tabMarker 定位唯一发起页。多个资料在线时必须提供标记。服务将本次匹配到的 contextId 与标签页编号一起传递到发布子进程。请求方不能用一个自报的个人资料编号指定其他窗口。

## 2.5.1 三端回执

快手、视频号、B 站的新回执使用 receipt_version 2。stage 表示最后阶段，upload_attempted 和 ai_attempted 区分已触发与尚未执行。prepared_only 仅对应未提交的表单，accepted 仅在取得本次受理证据时为真。本地摘要绑定原始回执 SHA-256，已有旧版回执不重写。

状态结果提供 stage、uploadAttempted、aiAttempted、aiRequired、aiDeclared、aiLabel、platformStatus 及可用的作品编号。已触发上传而填写或声明失败的任务保留原页面并锁定。缺失或冲突的提交证据需核对，只有能够证明未触发上传且不存在其他风险的本地失败才允许直接再试。已受理不承诺审核通过或公开可见。

## 2.5.2 声明与本人确认

状态结果提供 aiStep、aiReason、aiTrace 的可用部分，区分定位、展开、关联菜单、匹配、选择、确认、回读、复核、提交前核对和冲突。旧回执没有子步骤时保留原状。AI 未核实阻止程序提交，不代表此后无人从原页提交。

有对应的可确认回执时，读取 results 中目标平台的 manualToken，核实本人已在平台查看作品，再登记 reviewing、accepted 或 published。凭据绑定本机进程、任务摘要、平台和原回执。内容、路径、摘要或回执有变化时须重新识别。仅登记本地事实，不调用平台。每个原片和平台只允许追加一次。带保护的记录禁止单独清空或整批清空。

本机任务目录的 confirmed-平台 文件保留原回执指纹。状态接口返回 state 为 manual、source 为 user、protected 为 true、manualStatus、recordedAt 及可用的 priorStage。若有本人核实的具体发布时间和时长，另返回 reportedAt 和 durationSeconds。时间来源与本机登记时间分开。原 summary.json 和渠道回执不改写，命令行状态在 manual 下列出本人确认。不得把本人确认计入自动受理数。

## 2.5.3 独立投稿与分区核对

B 站支持 5 个不重复话题，其他端仍为 3 个。仅填表和离线检查允许缺 4:3 图或分区。提交前需核对网页选值和封面。指定分区名的桌面接口为 extra.categoryName，命令行为 --category-name。分区不再默认填入数字。coverPending、requestedCategory、actualCategory、categoryVerified 提供原页补项依据。上传后缺图或分区未核实会保留稿件并锁定。

status 的 nativeTokens 单独标记可登记原生页独立投稿的平台。向 confirm-manual 传 native 为 true、实际作品 title、对应 nativeTokens 中的值作为 manualToken，其余参数不变。人工核对状态新增 listed，表示已提交并在管理页列出、审核未知。来源 operator 表示代用户核实，user 表示由本人登记，旧状态原样保留。独立投稿不要求有自动回执，若有上传前失败的回执仍会核对摘要和回执指纹。来源不由浏览器请求设置。记录仅影响本机防重，不产生自动成功计数。

视频号查重阶段记录可用的页数、检查条数、已排除的异常编号行和结论。旧版只有 dedup 和作品编号异常提示，不能推断具体值。按平台显示状态和本人核实结果区分收到投稿、审核中和已发布。
