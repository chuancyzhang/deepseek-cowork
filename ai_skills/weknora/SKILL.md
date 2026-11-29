---
name: weknora
description: 通过独立 WeKnora HTTP MCP 端点导入、建库、管理和检索知识；使用该端点自身的身份与范围。
kind: knowledge
source_type: bundled_plugin
default_enabled: false
---

# WeKnora MCP 管理

在 WeKnora「设置 → 发布与集成 → MCP Server」创建端点，选择知识库范围和可用工具。
在 Cowork 能力中心填写 `WEKNORA_MCP_URL`（完整 `/mcp/<endpoint_id>` 地址）和该端点的 `WEKNORA_MCP_TOKEN`。
保存后宿主使用 Streamable HTTP 和 `Authorization: Bearer <token>` 连接，按需发现工具；无需安装 Python MCP 服务或运行启动脚本。

旧版本的 REST `/api/v1` 地址和 API Key 不能自动转换。请重新填写端点及 Token，保存后替换本技能托管的旧连接；缺少新配置时先完成配置。

通过 `tool_search` 发现该连接实际提供的工具与参数，再完成导入、建库、管理或检索任务。端点未授权的工具不会出现，不能虚构工具或扩大范围。
导入前明确目标知识库，写入与删除按用户已授权范围执行；解析失败保留条目标识并查看原因，不能盲目重复导入。

`knowledge-library` 用于当前任务已选择资料范围内的统一列出、搜索和阅读；本技能使用独立 MCP 连接，重点承担导入与管理，也可检索其自身授权范围。
两者的身份和范围独立。资料库登录失效不代表本连接失效，也不能使用本连接绕过任务资料范围；按用户目标及已授权入口执行。
