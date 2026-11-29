# Cowork 腾讯文档配置

1. 从 https://docs.qq.com/scenario/open-claw.html?nlc=1 获取用户授权的 Token。
2. 在 Cowork「能力 → 技能 → 腾讯文档」填写 Token 并保存。宿主自动维护通用、PPT、Word、Excel、收集表五个 MCP 连接，共用此 Token。
3. 使用连接测试检查工具发现。失败时在同一页面修正配置；不执行 setup 脚本，不安装或配置 mcporter。

五个 HTTP 入口使用原样 `Authorization: <token>`。Token 由能力中心保存并注入，不能写入命令参数、项目文件或对话。独立技能与资料库使用各自身份和授权范围。
