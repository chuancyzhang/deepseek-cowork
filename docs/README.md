# DeepSeek Cowork 文档

文档适用版本：**5.4.6** · [本版说明](releases/5.4.6.md) · [发布记录](releases/index.md) · [项目首页](../README_CN.md)

第一次使用？跟着[用户手册](user-guide.md)用两份方案[做一次选型对比](user-guide.md#开始第一项任务)。如果拿到的是企业安装包，请先[登录企业账号](enterprise/employee-guide.md#登录企业)。

## 在桌面上完成工作

| 我想做什么 | 从这里开始 |
| --- | --- |
| 连接模型，找到聊天和文件入口 | [配置模型与服务](user-guide.md#配置模型与服务) · [认识工作台](user-guide.md#认识工作台) |
| 围绕一组文件持续工作 | [组织项目与对话](user-guide.md#组织项目与对话) · [引用资料库](user-guide.md#使用资料库) |
| 补充要求、停止或追问 | [控制任务](user-guide.md#补充停止与编辑) · [查看进度与子任务](user-guide.md#查看执行过程与子任务) · [侧边聊天](user-guide.md#侧边聊天) |
| 制作、核对和保存成果 | [文档、演示与数据分析](user-guide.md#制作文档和演示) · [图片与视频](user-guide.md#使用多媒体) · [工作区与文件](user-guide.md#使用工作区与文件) |
| 解决使用或升级问题 | [常见问题](user-guide.md#常见问题速查) · [更新与恢复](user-guide.md#检查安装更新与失败恢复) · [导出记录与日志](user-guide.md#导出记录与查看日志) |

## 从一条回答到自己的工作台

一份访谈纪要可以直接交付，也可以成为下一次工作的起点。[创造模式设计理念](creation-mode.md)用访谈排期的例子解释了如何选择。

- **保存和复用回答**　[生成文件或制作技能](user-guide.md#审阅工具草稿) · [存为常用任务](user-guide.md#从一次满意的回答开始) · [对比试用](user-guide.md#试用和修改常用任务)
- **组织重复工作**　[组合技能、连接器与专家](user-guide.md#管理技能连接器与专家) · [设置定时计划](user-guide.md#保存常用任务与定时计划) · [接收和投递消息](user-guide.md#连接消息渠道)
- **定制工作台**　[定制首页](user-guide.md#让首页适合手头的工作) · [制作表格看板](user-guide.md#用表格试出一张合适的看板) · [进入创造模式](user-guide.md#创造模式界面主题与插件) · [给项目关联应用](user-guide.md#在项目中使用应用)

## 在团队中使用

[企业版介绍](enterprise/README.md)说明各角色的工作分工。已有企业环境升级时，先看[数据迁移和升级顺序](enterprise/deployment.md#数据存储与迁移说明)。

| 角色 | 指南 | 常用入口 |
| --- | --- | --- |
| 员工 | [员工指南](enterprise/employee-guide.md) | [企业模型](enterprise/employee-guide.md#使用企业模型) · [数据保护范围](enterprise/employee-guide.md#查看企业数据安全) · [共享成果与做法](enterprise/employee-guide.md#共同完成任务) |
| 管理员 | [管理员指南](enterprise/admin-guide.md) | [成员与模型](enterprise/admin-guide.md#初始化与成员管理) · [数据安全](enterprise/admin-guide.md#配置数据安全) · [客户端分发](enterprise/admin-guide.md#客户端分发) |
| 运维人员 | [Linux 部署指南](enterprise/deployment.md) | [启动与验收](enterprise/deployment.md#4-启动与健康检查验收) · [备份与回滚](enterprise/deployment.md#日常运维) |

## 开发与发布

- **运行和理解源码**　[从源码运行](../README_CN.md#从源码运行) · [系统架构](technical-design.md) · [会话与持久化](technical-design.md#electron-宿主会话运行与持久化链路)
- **扩展能力与界面**　[Skill 与 MCP](technical-design.md#skill-与-mcp-开发) · [应用运行机制](technical-design.md#创造模式与应用运行) · [UI SDK](../desktop/sdk/README.md) · [实时预览](../desktop/sdk/live-preview.md) · [Python 后台](../desktop/sdk/README.md#应用后台)
- **验证和打包**　[开发与测试](technical-design.md#3-开发与测试验证) · [构建与发布](technical-design.md#构建与发布) · [未发布变更](releases/unreleased.md)
