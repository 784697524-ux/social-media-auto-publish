# 第三方组件

桌面运行时基于 dreammis/social-auto-upload，包含本地修改。原仓库位于 https://github.com/dreammis/social-auto-upload ，MIT 授权见 runtime/LICENSE。仓库中另有 upstream 目录保存早期固定版本的上游镜像，桌面 runtime 包含后续适配代码，二者分别保留。

浏览器桥接随包包含 @jackwener/opencli 2.0.3 及其生产依赖，入口位于 vendor/opencli。授权见 vendor/opencli/LICENSE，各依赖自身的 LICENSE 或 license 文件位于对应模块目录。

文章渲染依赖的授权保留在 runtime/utils/article_renderer/BAOYU-LICENSE 和 DOOCS-LICENSE。

桌面包包含源码和启动器，Python 环境由本机建立，Chrome 登录状态及发布回执由使用者本机保存。
