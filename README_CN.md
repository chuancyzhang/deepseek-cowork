# DeepSeek Cowork

[中文](README_CN.md) | [English](README.md) | [文档首页](docs/README.md) | [用户手册](docs/user-guide.md) | [企业版介绍](docs/enterprise/README.md) | [技术文档](docs/technical-design.md)

DeepSeek Cowork 是面向 Windows 的本地桌面 Agent 工作台，把对话提问、项目文件读写、代码与工具执行、专业技能和成果编辑放在同一个窗口里。你只需说明目标、提供资料，就可以边看执行过程边在右侧工作区检查、修改并保存生成的文件。

本项目为个人独立开发项目，与 DeepSeek 官方无隶属关系。

文档适用版本：**5.5.1** · [本版说明](docs/releases/5.5.1.md) · [发布记录](docs/releases/index.md)

## 核心能力

- **在原对话里切换引擎**。默认用 Cowork，也可在 Windows x64 上[切换到 DeepSeek Harness（DSH）](docs/user-guide.md#切换执行引擎)，使用[DSH 原生插件](docs/user-guide.md#导入和管理-dsh-插件)。新选择从下一轮生效，排队和运行中的任务继续使用原引擎。
- **对话与多任务协作**。用独立聊天处理临时任务，或为项目关联多个本地文件夹。点侧栏铃铛[集中查看各项目的运行任务](docs/user-guide.md#跨项目查看运行任务)，切回原聊天补充要求。也可在[侧边聊天](docs/user-guide.md#让两边的-ai-配合)复核主任务，单独查看并行工具和子任务的进度。
- **文件阅读、编辑与变更追溯**：右侧工作区支持免装办公软件直接本机离线预览 Word / PPT（需要核对分页时可切换打印版式）及 PDF / AI 版式审阅、Excel 表格编辑与宽表区域阅读、代码高亮编辑、HTML 页面内修改与 Markdown 写作；同时提供“本轮文件记录”与实时 Git 工作目录差异。
- **数据分析、图表与多媒体**：随包内置 Python 数据分析与 Notebook 执行环境，支持对话内 Mermaid 流程图、Visualize 交互图表、HTML/JavaScript 沙箱预览，以及独立配置的图片生成/编辑与视频生成/理解。
- **资料库与能力扩展**。在[资料库](docs/user-guide.md#使用资料库)里按目录和书架浏览本地资料与 WeKnora 文档，边读边摘录，用 AI 整理成草稿。也可连接腾讯文档、腾讯乐享，从「能力 → 工具」[安装技能、接入 MCP 服务](docs/README.md#选择工具或扩展)，在聊天里连接工具、切换专家，使用内置网页或外部 Chrome / Edge 完成浏览器自动化。
- **[电脑操作](docs/user-guide.md#电脑操作)**。查找和启动桌面应用，在后台批量填表、等待并核实结果。在聊天里预览窗口或接管电脑。技能和系统键鼠默认关闭。支持 Windows，Apple Silicon Mac 适配待真机验证。
- **定时任务与消息连接**。常用任务可以[设置每次运行时的填写项](docs/user-guide.md#设置任务填写项)，也可以[单独设置定时计划](docs/user-guide.md#保存常用任务与定时计划)，从「运行记录」查看结果。可通过飞书、钉钉、企业微信、QQ 或微信收发任务与结果。
- **企业与团队协作**。在[团队项目](docs/enterprise/employee-guide.md#共同完成任务)里参考同事的资料独立起草，在共享对话里用 `@Cowork` 一起讨论，按需分享成果和做法。管理员可在[企业后台](docs/enterprise/README.md)按部门分配模型、设置[工具和专家的下发方式](docs/enterprise/admin-guide.md#企业能力与聊天审计)，管理企业品牌、登录有效期、LDAP 与 WeKnora 联动及聊天请求审计。
- **从回答到自己的工作台**。把满意的回答生成文件、存为常用任务或做成技能。在[创造模式](docs/user-guide.md#创造模式界面主题与插件)里用自然语言设计应用，试用后再保存。应用可独立使用、关联多个项目，也可按需启用 Python 后台。

## 开始使用

1. 下载 `cowork-desktop-v版本号-windows-x64.zip`，完整解压到新目录，运行 `Cowork/deepseek-cowork.exe`，等待离线还原完成。从 5.5.0 或更早版本迁移时，先按[升级步骤](docs/user-guide.md#检查安装更新与失败恢复)保留数据。
2. 首次打开个人版，在欢迎窗口粘贴 DeepSeek API Key，点击“验证并连接”。也可选择其他模型服务、导入设置或连接企业。企业安装包直接点“登录企业账号”。稍后配置时，从首页输入框旁的入口继续。升级安装沿用本机已有配置和聊天记录。
3. 点击“新建聊天”。处理固定项目时先在输入框下方选择项目（可关联单个或多个本地文件夹），临时任务可直接开始；拖入参考文件并描述你希望得到的成果。
4. 在对话中跟进执行进度或随时补充要求，完成后点击文件名即可在右侧工作区查看、编辑并保存结果。

跟着[第一项任务](docs/user-guide.md#开始第一项任务)把两份方案整理成 Excel 对比表。接下来可以[查报价、复核结果、交付文件](docs/README.md#完成一项工作)。从旧版升级后，原来的技能、MCP、插件和变量入口见[功能对照](docs/user-guide.md#管理技能连接器与专家)。

## 从源码运行

桌面端采用 **Electron + React / TypeScript + Python + SQLite** 架构：Electron 负责桌面窗口与原生网页视图，React 承载工作台与插件界面，Python 负责模型调度与工具执行，SQLite 保存本机历史。界面说明见[认识工作台](docs/user-guide.md#认识工作台)，架构与构建规范见[技术文档](docs/technical-design.md#构建与发布)。

准备 Python 3.12+（Windows 发行包使用 3.14）以及包含 npm 的 Node.js 22.12+，在仓库根目录依次执行：

```powershell
git clone https://github.com/chuancyzhang/deepseek-cowork.git
cd deepseek-cowork
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
npm --prefix desktop ci
npm --prefix web/editors ci
node desktop/node_modules/electron/install.js
.\.venv\Scripts\python.exe main.py
```

## 构建发行包

在 Windows 构建环境中拉取固定版本的随包运行时，再构建桌面可执行程序与发行压缩包：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\fetch_runtimes.ps1
$env:COWORK_PYTHON = (Resolve-Path .venv/Scripts/python.exe).Path
npm --prefix desktop run package:win
```

构建产物位于 `desktop/out/`，包含完整运行目录、发行包 `cowork-desktop-v版本号-windows-x64.zip` 与更新清单 `latest-desktop-windows-x64-v2.json`。5.5.1 是起始版本，后续版本另生成一份累计增量包。本地打包不会自动上传到 [GitHub Releases](https://github.com/chuancyzhang/deepseek-cowork/releases)，代码签名与公开发布独立执行。Apple Silicon Mac 与统信 UOS V25 需在对应目标设备上单独完成发行构建与实机验证。详见[技术文档](docs/technical-design.md#构建与发布)。

## 设计理念

- **Everything is Tool**：所有可执行动作统一走 Tool 注册、权限审批、执行记录与结果回传；Skill 组织工作方法与参考资源，专家组合角色提示词与可用能力。
- **边用边改**。从一次任务开始，先用示例试一版，再决定保留哪些做法、界面和主题。详见[创造模式设计理念](docs/creation-mode.md)。
- **用团队的经验，写自己的第一稿**。个人可以用项目资料反复试写，选择要分享的内容，让下一位同事接得上手。详见[团队空间产品理念](docs/team-projects.md)。
- **经验系统而非微调**：完整历史保留真实过程，长期记忆沉淀跨会话事实，经验记录已验证的可复用做法，Skill 固化成套专业流程。

## 文档导航

[文档首页](docs/README.md)按任务和角色组织阅读路径。

- [用户手册](docs/user-guide.md) · [复用成果与分享做法](docs/README.md#把这次的成果留给下次用) · [升级与排查](docs/README.md#升级与排查)
- [企业员工指南](docs/enterprise/employee-guide.md) · [管理员指南](docs/enterprise/admin-guide.md) · [Linux 部署指南](docs/enterprise/deployment.md)
- [技术文档](docs/technical-design.md) · [UI SDK](desktop/sdk/README.md) · [开发、验证与发布](docs/README.md#开发与发布)

## 许可证

Apache-2.0
