# DeepSeek Cowork 文档

文档适用版本：**5.4.7** · [本版说明](releases/5.4.7.md) · [发布记录](releases/index.md) · [项目首页](../README_CN.md)

第一次用 Cowork，可以跟着[用户手册](user-guide.md#开始第一项任务)把两份方案整理成一张 Excel 对比表。拿到企业安装包的同事，先[登录企业并选择模型](enterprise/employee-guide.md#登录企业)。从旧版升级，请看[原来的功能在哪里](user-guide.md#从旧版升级的功能变更说明)或[企业升级顺序](enterprise/deployment.md#从旧版本升级)。

## 完成一项工作

| 我想做什么 | 用户手册 |
| --- | --- |
| 准备好工作环境 | [认识工作台](user-guide.md#认识工作台) · [配置模型与服务](user-guide.md#配置模型与服务) · [切换主题和字号](user-guide.md#个性化与设置) |
| 选好项目和参考文件 | [选择项目与对话](user-guide.md#组织项目与对话) · [添加文件和资料](user-guide.md#添加文件资料能力与变量) · [引用团队资料](user-guide.md#阅读和引用团队资料) |
| 阅读和整理一批资料 | [浏览资料库](user-guide.md#使用资料库) · [用 AI 整理](user-guide.md#用-ai-整理资料) · [管理 WeKnora 知识库](user-guide.md#管理-weknora-文档知识库) |
| 补充要求、停止或追问 | [控制任务](user-guide.md#补充停止与编辑) · [查看进度与子任务](user-guide.md#查看执行过程与子任务) · [侧边聊天](user-guide.md#侧边聊天) |
| 制作、核对和保存成果 | [文档与演示](user-guide.md#制作文档和演示) · [数据分析](user-guide.md#分析数据) · [图片与视频](user-guide.md#使用多媒体) · [工作区与文件](user-guide.md#使用工作区与文件) |
| 解决使用或升级问题 | [常见问题](user-guide.md#常见问题速查) · [更新与恢复](user-guide.md#检查安装更新与失败恢复) · [导出记录与日志](user-guide.md#导出记录与查看日志) |

## 把这次的成果留给下次用

- [创造模式设计理念](creation-mode.md)从一次访谈说起，讲清什么时候只需保存一份纪要，什么时候值得做一个排期工具。
- [团队空间产品理念](team-projects.md)用一封读书会邀请，说明怎样借用团队经验独立起草，再把定稿和写作方法交给同事。

| 下一步要做什么 | 操作指南 |
| --- | --- |
| 下次换一份材料再做一遍 | [生成文件或制作技能](user-guide.md#审阅工具草稿) · [存为常用任务](user-guide.md#从一次满意的回答开始) · [对比试用](user-guide.md#试用和修改常用任务) |
| 让任务按计划运行 | [组合技能、连接器与专家](user-guide.md#管理技能连接器与专家) · [设置定时计划](user-guide.md#保存常用任务与定时计划) · [接收和投递消息](user-guide.md#连接消息渠道) |
| 把表格做成常用工具 | [定制首页](user-guide.md#让首页适合手头的工作) · [制作表格看板](user-guide.md#用表格试出一张合适的看板) · [进入创造模式](user-guide.md#创造模式界面主题与插件) · [关联应用](user-guide.md#在项目中使用应用) |
| 和同事一起完成项目 | [创建或加入团队项目](enterprise/employee-guide.md#共同完成任务) · [选择个人或共享对话](user-guide.md#企业账号与团队空间) · [分享做法](user-guide.md#把做法交给同事) · [接收应用](user-guide.md#分享和接收工作台应用) |

## 使用和管理企业版

[企业版介绍](enterprise/README.md)列出了从服务器上线到员工登录的交接步骤。项目成员和权限在桌面端管理，企业账号、资源分配和审计在管理后台配置。

| 角色 | 指南 | 常用入口 |
| --- | --- | --- |
| 员工 | [员工指南](enterprise/employee-guide.md) | [企业模型](enterprise/employee-guide.md#使用企业模型) · [企业能力](enterprise/employee-guide.md#在聊天中使用企业能力) · [数据保护](enterprise/employee-guide.md#查看企业数据安全) · [审计范围](enterprise/employee-guide.md#了解聊天审计范围) |
| 项目管理者 | [团队项目](enterprise/employee-guide.md#共同完成任务) | [邀请成员和分配权限](enterprise/employee-guide.md#管理成员与权限) · [关联知识库](enterprise/employee-guide.md#关联-weknora-知识库) · [管理资料与回收站](user-guide.md#管理团队资料) |
| 企业管理员 | [管理员指南](enterprise/admin-guide.md) | [成员与模型](enterprise/admin-guide.md#初始化与成员管理) · [数据安全](enterprise/admin-guide.md#配置数据安全) · [合规审计](enterprise/admin-guide.md#查询合规审计与导出-excel) · [客户端分发](enterprise/admin-guide.md#客户端分发) |
| 运维人员 | [Linux 部署指南](enterprise/deployment.md) | [启动与验收](enterprise/deployment.md#4-启动与健康检查验收) · [备份与回滚](enterprise/deployment.md#日常运维) |

## 开发与发布

- **运行和理解源码**　[从源码运行](../README_CN.md#从源码运行) · [系统架构](technical-design.md) · [会话与持久化](technical-design.md#electron-宿主会话运行与持久化链路) · [团队项目与访问边界](technical-design.md#3-团队项目与访问边界)
- **扩展能力与界面**　[Skill 与 MCP](technical-design.md#skill-与-mcp-开发) · [应用运行机制](technical-design.md#创造模式与应用运行) · [UI SDK](../desktop/sdk/README.md) · [实时预览](../desktop/sdk/live-preview.md) · [Python 后台](../desktop/sdk/README.md#应用后台)
- **验证和打包**　[开发与测试](technical-design.md#3-开发与测试验证) · [构建与发布](technical-design.md#构建与发布) · [未发布变更](releases/unreleased.md)
