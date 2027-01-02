# DeepSeek Cowork 文档

文档适用版本：**5.5.1** · [本版说明](releases/5.5.1.md) · [发布记录](releases/index.md) · [项目首页](../README_CN.md)

**第一次安装或升级到 5.5.1**　Windows x64 请下载完整包并解压到新目录。5.5.1 是接收后续增量更新的起点。已有便携版、准备离线更新或需要修复程序时，先看[选包与恢复](user-guide.md#检查安装更新与失败恢复)。

| 从哪里开始 | 推荐阅读顺序 |
| --- | --- |
| 个人使用 | [安装并完成第一项任务](user-guide.md#开始第一项任务) → [配置模型](user-guide.md#配置模型与服务) → [选用执行引擎](user-guide.md#切换执行引擎) |
| 在公司使用 | [获取企业版并登录](enterprise/employee-guide.md#登录企业) → [加入团队](enterprise/employee-guide.md#共同完成任务) → [分享成果](user-guide.md#把做法交给同事) |
| 负责部署或分发 | [企业版分工](enterprise/README.md) → [部署与升级](enterprise/deployment.md) → [封装、验证和推荐安装包](enterprise/admin-guide.md#客户端分发) |
| 开发与维护 | [技术设计](technical-design.md) → [构建与发布](technical-design.md#构建与发布) → [版本记录](releases/index.md) |

| 已经在使用，想继续做什么 | 常用入口 |
| --- | --- |
| 交付一份文件、跟进几项并行工作 | [完成一项工作](#完成一项工作) · [跨项目查看运行任务](user-guide.md#跨项目查看运行任务) |
| 连接自己的工具、导入 DSH 插件 | [选择工具或扩展](#选择工具或扩展) |
| 下次换资料再做，或把做法交给同事 | [复用成果](#把这次的成果留给下次用) · [创造模式](creation-mode.md) · [团队空间](team-projects.md) |
| 加入团队、分发企业工具或部署后台 | [企业版分工与指南](#使用和管理企业版) |
| 升级或处理异常 | [升级与排查](#升级与排查) · [常见问题](user-guide.md#常见问题速查) |
| 从源码启动、开发插件或打包 | [开发与发布](#开发与发布) |

## 完成一项工作

以方案选型为例，从收集报价到交付对比表，操作都在[用户手册](user-guide.md)里。可以从手头的进度接着做。

| 步骤 | 在工作台里怎么做 |
| --- | --- |
| 1. 选好工作目录 | [连接模型](user-guide.md#配置模型与服务)，决定用[独立聊天还是项目](user-guide.md#组织项目与对话)。经常查同一批文件时可[关联多个文件夹](user-guide.md#选择或创建项目) |
| 2. 收集两份方案和报价 | [添加文件](user-guide.md#添加文件资料工具与常用文本)，从[资料库](user-guide.md#使用资料库)摘录或[引用团队资料](user-guide.md#阅读和引用团队资料)。文档较多时可先[用 AI 整理](user-guide.md#用-ai-整理资料) |
| 3. 查缺失的报价或记录号 | 选好[执行授权](user-guide.md#选择执行授权)。网站用[浏览器自动化](user-guide.md#浏览器自动化)，桌面客户端用[电脑操作](user-guide.md#电脑操作)，需要时[接管并核实结果](user-guide.md#接管电脑与核实结果) |
| 4. 核对比较口径 | 在原聊天[补充要求](user-guide.md#补充停止与编辑)，或请[侧边聊天复核](user-guide.md#让两边的-ai-配合)。多个项目同时运行时，点[铃铛](user-guide.md#跨项目查看运行任务)回到需要处理的那一项 |
| 5. 交付对比表和结论 | 在[工作区](user-guide.md#使用工作区与文件)核对[数据分析结果](user-guide.md#分析数据)，[编辑并保存](user-guide.md#编辑并保存)。还可以把结论[做成文档或演示](user-guide.md#制作文档和演示)，按需[配图或制作视频](user-guide.md#使用多媒体) |

## 选择工具或扩展

例如，查询报价需要接入业务系统，复核报价需要一套审阅方法。根据手头已有的资源找入口。

| 手头有什么 | 去哪里用 |
| --- | --- |
| 服务账号、API Key 或一项待启用的工具 | 在「能力 → 工具」[开启和连接工具](user-guide.md#开启和连接工具)。写好问题后也可以在聊天里完成连接 |
| 一套工作方法或一个 MCP 服务地址 | 从「工具 → 添加」[导入技能或浏览 SkillHub](user-guide.md#导入和修改技能)，也可[接入 MCP 服务](user-guide.md#mcp-服务) |
| 固定的审阅标准、分工和工具组合 | [配置专家或专家团队](user-guide.md#专家记忆与经验)。公司已分配的工具和专家见[企业能力](enterprise/employee-guide.md#在聊天中使用企业能力) |
| Cowork 界面或模式插件 | 从「设置 → [扩展管理](user-guide.md#管理扩展)」预览和启用。只想换配色或字号时，直接用[外观与阅读](user-guide.md#个性化与设置) |
| DSH 原生插件 | [准备执行引擎](user-guide.md#切换执行引擎) → [导入和管理插件](user-guide.md#导入和管理-dsh-插件) → 在普通个人聊天中使用 |

## 把这次的成果留给下次用

只交付本次结果，可以从[回答菜单生成文件](user-guide.md#审阅工具草稿)。要反复比较不同方案，可按下次要换的内容选择。

| 想留下什么 | 下一步 |
| --- | --- |
| 常用的项目编号、说明或签名 | 保存为[常用文本](user-guide.md#数据安全与凭据)，需要时插入输入框 |
| 同样的比较步骤，每次换材料和条件 | [存为常用任务](user-guide.md#从一次满意的回答开始) → [插入填写项](user-guide.md#设置任务填写项) → [对比试用](user-guide.md#试用和修改常用任务) |
| 每周自动整理并发出结果 | [指定计划内容和资料来源](user-guide.md#保存常用任务与定时计划)，再[连接消息渠道](user-guide.md#连接消息渠道) |
| 每天打开项目要看的对比表 | [把表格做成看板](user-guide.md#用表格试出一张合适的看板)，放到[项目首页](user-guide.md#让首页适合手头的工作) |
| 多个项目都能用的选型工具 | [进入创造模式](user-guide.md#创造模式界面主题与插件) → [保存工作台应用](user-guide.md#把完整工作台存到我的应用) → [关联个人项目](user-guide.md#在项目中使用应用) |
| 给同事的结论或工作方法 | 在团队项目里[分享一条回答](user-guide.md#分享一条回答或请-ai-参与讨论)、[发布做法](user-guide.md#把做法交给同事)或[分享工作台应用](user-guide.md#分享和接收工作台应用) |

两篇专题从具体例子讲选择。[创造模式](creation-mode.md)从一份访谈纪要讲到排期应用。[团队空间](team-projects.md)用一场读书会说明怎样让每个人独立起草，又能把共同决定留给下一位同事。

## 使用和管理企业版

首次部署按[企业版指南](enterprise/README.md)的顺序，由运维人员搭建后台、管理员分配资源、员工登录验证。已有环境可直接看[如何给采购部下发报价复核专家](enterprise/README.md#分发工具和专家)。

| 角色 | 指南与常用入口 |
| --- | --- |
| 运维人员 | [Linux 部署指南](enterprise/deployment.md) · [启动与验收](enterprise/deployment.md#4-启动与健康检查验收) · [备份与回滚](enterprise/deployment.md#日常运维) |
| 企业管理员 | [管理员指南](enterprise/admin-guide.md) · [成员与模型](enterprise/admin-guide.md#初始化与成员管理) · [下发工具与专家](enterprise/admin-guide.md#企业能力与聊天审计) · [数据安全](enterprise/admin-guide.md#配置数据安全) · [合规审计](enterprise/admin-guide.md#查询合规审计与导出-excel) · [客户端分发](enterprise/admin-guide.md#客户端分发) |
| 员工 | [员工指南](enterprise/employee-guide.md) · [使用企业模型](enterprise/employee-guide.md#使用企业模型) · [在聊天里选用企业工具](enterprise/employee-guide.md#在聊天中使用企业能力) · [加入团队项目](enterprise/employee-guide.md#共同完成任务) · [了解审计范围](enterprise/employee-guide.md#了解聊天审计范围) |
| 项目管理者 | [成员与权限](enterprise/employee-guide.md#管理成员与权限) · [管理 WeKnora 知识库](user-guide.md#管理-weknora-文档知识库) · [关联知识库](enterprise/employee-guide.md#关联-weknora-知识库) · [资料与回收站](user-guide.md#管理团队资料) |

## 升级与排查

- **更新客户端**。按安装包来源选择[个人版更新与恢复](user-guide.md#检查安装更新与失败恢复)或[企业版更新](enterprise/employee-guide.md#更新企业客户端)。企业后台的升级顺序和数据保留范围见[部署指南](enterprise/deployment.md#从旧版本升级)。
- **只更新引擎或恢复插件**。见[更新 DSH 与恢复配置](user-guide.md#更新-dsh-与恢复配置)。想换回 Cowork，直接[切换执行引擎](user-guide.md#切换执行引擎)。
- **消息或任务异常**。先查[常见问题](user-guide.md#常见问题速查)。要确认哪一步出了问题，可看[单次任务详情](user-guide.md#任务标签子任务与多对话跟进)或[后台操作与诊断日志](user-guide.md#导出记录与查看日志)。

## 开发与发布

[技术文档](technical-design.md)按操作追踪宿主、引擎、服务与持久化记录。开发扩展前，可先对照[桌面端的入口](#选择工具或扩展)确定扩展类型。

| 工作 | 阅读路径 |
| --- | --- |
| 运行和调试 | [从源码运行](../README_CN.md#从源码运行) · [系统架构](technical-design.md#系统全景与架构不变量) · [启动与恢复](technical-design.md#1-数据目录启动时序与宿主恢复) · [消息账本](technical-design.md#3-消息账本runtimeledger与界面投影) |
| 理解引擎和协作范围 | [执行引擎与原生插件](technical-design.md#执行引擎与原生插件) · [上下文与缓存](technical-design.md#上下文与缓存) · [主聊天与侧边聊天](technical-design.md#侧边聊天与任务监督) · [团队项目](technical-design.md#3-团队项目与访问边界) |
| 扩展工具和界面 | [Skill 与 MCP](technical-design.md#skill-与-mcp-开发) · [电脑操作](technical-design.md#电脑操作) · [应用运行机制](technical-design.md#创造模式与应用运行) · [UI SDK](../desktop/sdk/README.md) · [实时预览](../desktop/sdk/live-preview.md) · [Python 后台](../desktop/sdk/README.md#应用后台) |
| 验证和打包 | [开发与测试](technical-design.md#3-开发与测试验证) · [构建与发布](technical-design.md#构建与发布) · [未发布变更](releases/unreleased.md) · [发布记录](releases/index.md) |
