# DeepSeek Cowork 技术文档

文档适用版本：**5.5.1** · [文档首页](README.md) · [本版说明](releases/5.5.1.md) · [用户手册](user-guide.md) · [企业部署指南](enterprise/deployment.md)

本文面向开发者和扩展维护者。可以从一次任务在桌面端的入口出发，沿着宿主、Python 服务和持久化记录定位实现。

| 要查的问题 | 阅读入口 |
| --- | --- |
| 哪个进程持有哪些状态 | [系统全景与架构不变量](#系统全景与架构不变量) · [平台适配](#平台适配边界) |
| 如何切换引擎、加载插件与更新 DSH | [执行引擎与原生插件](#执行引擎与原生插件) · [切换步骤](user-guide.md#切换执行引擎) · [插件管理](user-guide.md#导入和管理-dsh-插件) · [版本恢复](user-guide.md#更新-dsh-与恢复配置) |
| 消息如何提交、执行和恢复 | [启动时序](#1-数据目录启动时序与宿主恢复) · [聊天输入与工作区恢复](#聊天输入与工作区恢复) · [上下文与缓存](#上下文与缓存) · [消息账本](#3-消息账本runtimeledger与界面投影) |
| 两条聊天怎么配合，哪些操作需要用户确认 | [侧边聊天与任务监督](#侧边聊天与任务监督) · [执行授权](#1-工具注册表执行授权与原子文件工具) · [电脑操作](#电脑操作) |
| 如何扩展工作台并保留原有会话 | [创造模式与应用运行](#创造模式与应用运行) · [UI SDK](../desktop/sdk/README.md) · [实时预览](../desktop/sdk/live-preview.md) |
| 如何接入工具、审阅草稿和交付文件 | [Skill 与 MCP 开发](#skill-与-mcp-开发) · [回答草稿](#3-长期记忆自主经验与回答草稿) · [工作区与编辑器](#工作区编辑器与交付物引擎) |
| 任务如何展开填写项、选择模型和定时执行 | [常用任务调度](#1-常用任务调度消息网关与资料库) · [任务填写项](user-guide.md#设置任务填写项) |
| 企业如何分配和下发工具 | [部门授权与合规审计](#2-企业管理中心部门授权与合规审计) · [管理员发布](enterprise/admin-guide.md#企业能力与聊天审计) · [员工启用](enterprise/employee-guide.md#在聊天中使用企业能力) |
| 团队项目如何隔离个人与共享对话 | [团队项目与访问边界](#3-团队项目与访问边界) · [成员与权限](enterprise/employee-guide.md#管理成员与权限) · [数据库迁移](enterprise/deployment.md#迁移范围与保留内容) |
| 如何在本地验证并生成发行包 | [构建与发布](#构建与发布) · [开发与测试](#3-开发与测试验证) · [发布记录](releases/index.md) |

---

## 系统全景与架构不变量

### 1. 全局运行拓扑与源码地图

Cowork 统一管理桌面工作台、项目、聊天记录和任务状态。桌面任务在接收时固定执行引擎、模型、会话、工作目录和权限。调度器从记录中选择引擎，接收增量事件并写入同一份账本。界面从已保存的消息和事件恢复，不依赖特定引擎的内部协议。

```mermaid
flowchart TB
    subgraph Desktop["桌面客户端 (Electron + React)"]
        UI["内置 React 工作台 / 隔离 UI 插件"] --> Host["稳定宿主与 SDK (desktop/src/host/)"]
        Host --> IPC["Electron 主进程与受控 IPC (desktop/electron/)"]
    end
    Channel["IM 渠道守护进程 (core/daemon.py)"] --> Core
    Scheduler["定时调度器 (TaskAutomationService)"] --> Core
    IPC <-->|"JSONL RPC v2"| Service["领域服务分发 (core/host/service.py)"]
    Service -->|"已授权的应用调用"| Backend["应用后台 (独立 Python 进程)"]
    Service --> Core["RuntimeCoordinator"]
    Core --> Registry["EngineRegistry 按任务快照选择引擎"]
    Registry --> Worker["Cowork · LLMWorker"]
    Registry --> DSH["DSH · HarnessWorker"]
    Worker <--> Provider["Provider Adapter (OpenAI / Responses / Anthropic)"]
    DSH <--> Native["原生 DSH 进程 · Session / Cordis 插件 / 模型"]
    Worker <--> Tools["宿主能力 · 技能 / MCP / 授权 / 交互"]
    Native <-->|"cowork 工具"| Tools
    Native <-->|"受控模型请求"| Bridge["ModelBridge"]
    Bridge <--> Provider
    Worker --> Shared["ProductWorker · 团队授权 / 工作台 / 文件记录"]
    DSH --> Shared
    Shared --> Tools
    Worker --> Events["统一事件与完成回执"]
    DSH --> Events
    Events --> Ledger["RuntimeLedger (有序 JSONL WAL)"]
    Ledger --> DB["SQLite 批量整理器 (WAL + FULL)"]
    Ledger --> Host
    Service <-->|"HTTPS / HTTP"| Enterprise["独立部署企业中心 (web/platform/)"]
```

核心源码按职责分层如下：

| 层次 | 关键源码路径 | 核心职责 |
| --- | --- | --- |
| **宿主与前端界面** | `main.py`、`scripts/run_desktop.py` | 开发环境启动与进程装配入口 |
| | `desktop/electron/main.cjs`、`desktop/electron/browser.cjs` | 原生窗口、单实例锁、受控协议（`cowork-local:` / `cowork-plugin:` / `cowork-editor:`）与内置网页视图 |
| | `desktop/src/host/`、`desktop/src/plugins/` | 稳定状态持有、草稿与表单恢复协调、UI SDK 2 宿主实现与内置工作台插件 |
| | `desktop/src/RunningTasks.tsx`、`desktop/src/TaskWorkspace.tsx` | 跨项目任务列表、按运行标识定位调用记录与子任务 |
| | `desktop/src/Workspace.tsx`、`web/editors/` | 统一工作区标签、文件/任务/子任务分栏，以及随包分发的离线富文本/表格编辑器 |
| | `core/desktop_creation.py`、`core/desktop_studio.py`、`core/desktop_app_backend.py` | 设计会话、规则试算与按版本授权的应用后台 |
| | `core/desktop_reviews.py`、`core/desktop_scheduler.py` | 回答草稿审阅、常用任务保存与执行 |
| | `core/theme_package.py`、`core/theme_service.py` | 声明式主题包校验、字体/Token 映射与预览激活事务 |
| **运行调度与持久化** | `core/host/service.py` | 本地认证 JSONL RPC 生命周期与领域模块（会话、工作台、设置、连接、更新）装配 |
| | `core/runtime/coordinator.py`、`core/runtime/tasks.py` | 多入口任务提交、取消令牌、终态收敛、长上下文整理回执与原生线程生命周期 |
| | `core/runtime/product.py`、`core/runtime/children.py` | 共享的任务上下文、授权、工具调用、资源回收与原生子任务展示 |
| | `core/engines/__init__.py`、`core/engines/base/` | 注册执行引擎、声明适用范围、校验任务快照、定义工作线程接口与事件格式 |
| | `core/engines/dsh/`、`desktop/electron/dsh-client.cjs` | DSH 会话交接、工具互通、原生插件、独立运行包与版本切换 |
| | `core/engines/cowork/agent.py`、`core/llm/` | Agent Loop、流式分片解析（`core/llm/chat_completions_stream.py`）、多模型协议适配与上下文组装 |
| | `core/storage/ledger.py`、`core/runtime/stream.py` | 数据目录单写者 JSONL WAL、流式批处理、SQLite 异步整理与有界背压 |
| | `core/storage/messages.py`、`core/storage/chat.py` | UI 元数据剥离、协议消息过滤、SQLite 会话历史读写与全文索引 |
| **工具、能力与文件引擎** | `core/capabilities/tool_registry.py`、`core/capabilities/tool_tasks.py`、`core/tool_output.py` | 工具注册、可见性过滤、长耗时后台任务与独立流式输出日志 |
| | `core/capabilities/skill_manager.py`、`core/skill_install.py`、`core/skill_package.py` | 能力快照编译、按需指导披露、统一来源安装与原子校验发布 |
| | `core/filesystem_ops.py`、`core/apply_patch.py` | 文本编码识别、局部精确上下文匹配与原子补丁写入 |
| | `core/file_capabilities.py`、`core/deliverable_editing.py` | 文件类型能力注册、编辑会话指纹与防冲突事务保存 |
| | `core/turn_files.py`、`core/workspace_changes.py` | 文件锁内的本轮改动快照库（`turn_files.sqlite`）与内置 Git 工作树实时差异查询 |
| | `core/document_preview.py`、`core/preview_versions.py`、`core/document_review.py` | Office/WPS/LibreOffice 页面渲染、版本化缓存与独立模型视觉版式审阅 |
| | `core/workbench.py`、`core/workbench_transport.py` | 工作区网页/终端标签状态与桌面工具双向桥接 |
| **自动化、资料与企业端** | `core/daemon.py`、`core/im_gateway_registry.py`、`core/im_gateway/` | IM 渠道跨进程 Socket 适配、五渠道 Provider 注册与计划结果投递 |
| | `core/local_library.py`、`core/library_management.py`、`core/library_preview.py` | 本地资料、远程知识库、文档预览与 AI 整理 |
| | `core/desktop_connections.py`、`core/team_projects.py`、`core/team_resources.py` | 桌面企业连接、团队项目的个人与共享对话、资料版本校验与读取 |
| | `core/enterprise_capabilities.py`、`core/enterprise_capability_runtime.py`、`core/enterprise_chat_audit.py` | 桌面端企业能力目录、请求级版本挂载与本地脱敏审计上传队列 |
| | `web/platform/` | 独立部署的企业管理中心（FastAPI + PostgreSQL + 同源静态管理后台） |

### 2. 三层职责分离与五条核心不变量

架构围绕**“界面可安全替换、任务生命周期独立”**设计，避免为换框架而重写成熟 Python 业务逻辑：

- **三层状态归属**：
  1. **Python 运行核心**统一接收任务、校验权限并持久化对话与运行事件。默认的 Cowork 引擎在 Python 服务内执行，DSH 使用独立的 Node 进程。原生会话由 DSH 管理，桌面端恢复时以 Cowork 保存的记录为准。
  2. **Electron + React 稳定宿主**：按稳定会话/文件 ID 持有未发送输入、编辑器草稿、表单恢复副本与运行订阅，切换页面或重载插件不清空用户正在编辑的内容。
  3. **UI SDK 2 界面插件**：仅组合展示与交互扩展点，不直接接触 SQLite、认证凭据或模型网络请求，也不维护第二套发送队列。
- **五条不可破坏的不变量**：**消息可靠、过程连续、会话隔离、失败可恢复、用户可控制**。替换或恢复界面不重启后台任务，恢复内置界面不回滚用户数据，界面布局状态绝不混入发给模型的上下文。

### 平台适配边界

跨平台采用“共享全部业务核心 + 薄系统适配层 + 集中能力策略”，不在业务对象中散落平台分支，也不维护多套前端 UI：

```mermaid
flowchart TB
    UI["共享 React 工作台"] --> Host["Electron 宿主"]
    Host --> Core["Python 业务与任务核心"]
    Policy["集中平台策略 (core/platform_capabilities.py)"] --> UI
    Policy --> Core
    Core --> Secrets["凭据加密: Windows DPAPI / macOS Keychain / Secret Service"]
    Core --> Locks["并发保存锁: Windows Mutex / POSIX flock"]
    Core --> Terminal["终端会话: ConPTY / POSIX 独立会话 PTY"]
    Core --> Preview["文档渲染: Windows Office·WPS / LibreOffice"]
    Core --> Updater["更新交付: Windows 独立安装器 / 其他平台原生包"]
```

| 系统边界 | 实现入口与工程约束 |
| --- | --- |
| **宿主与原子持久化** | `core/platform_runtime.py`、`desktop/electron/platform.cjs`；启动时按系统绑定进程管理、系统路径与原子替换实现 |
| **平台能力门控** | `core/platform_capabilities.py`；界面展示、目录编译、依赖准备与工具执行同步校验，严禁只隐藏前端按钮而放开后端入口 |
| **敏感凭据保护** | `core/credential_protection.py` 提供统一 `protect / unprotect`；Windows 兼容 DPAPI，POSIX 在系统密钥环中保存 AES-256-GCM 主密钥（密文带版本与认证标签，密钥环不可用时显式报错，绝不降级明文或自动重生密钥） |
| **跨进程文件写锁** | `core/file_write_locks.py`；Windows Mutex / POSIX `flock` 锁定规范化路径键而非会被 `os.replace` 替换的目标 inode，支持同线程重入与超时上限 |
| **终端进程组** | `core/workbench_terminal.py` 维护公共会话生命周期，`core/posix_terminal.py` 使用独立会话与控制终端启动 Shell（避免多线程进程调用不安全的 `preexec_fn`），关闭时完整回收前后台进程组 |
| **外部程序动态库隔离** | `core/process_utils.py`；POSIX 冻结态启动外部程序（如系统 LibreOffice）前恢复干净的动态库搜索路径，防止 PyInstaller 内置库污染外部进程 |
| **随包运行时与字体** | `core/runtime_manifest.py` 固定各平台运行时下载地址与 SHA-256（tar 解压保留内部符号链接与执行位并拒绝路径越界）；`core/system_fonts.py` 与 `desktop/src/theme.ts` 负责跨平台字体枚举与回退映射 |

非 Windows 环境下默认直接使用完整 Agent（不启用 Windows PowerShell 极简启动，不注册退役组件或未启用能力），模型协议与历史存储格式与 Windows 完全一致。[DSH 运行包](#执行引擎与原生插件)与企业客户端分发当前仅面向 Windows x64。

---

## Electron 宿主、会话运行与持久化链路

### 1. 数据目录、启动时序与宿主恢复

- **原位复用数据目录**：正式安装包启动时自动定位本机原数据目录（便携模式优先使用可执行文件同级的 `user_data`，源码开发默认使用隔离目录，可通过 `--data-dir` 或 `COWORK_APP_DATA_DIR` 指定）。直接原位读写既有 `config.json`、SQLite 会话库、附件与工作区，不新建 `desktop-v2` 副本或重写历史路径。启动时获取数据目录独占锁，新旧版本切换须先正常退出原进程。
- **启动与恢复**。服务先公布认证控制端点，切换初始化阶段时上报 `starting`。WAL 恢复后，运行账本等待 SQLite 投影完成，一次查询会话索引并按更新时间合并旧版索引。待提交记录、未完成任务与媒体恢复完成后才发出 `ready`。`desktop-service.log` 记录各阶段的起止与耗时。单个阶段超过 30 秒时记录一次线程栈，持续 120 秒没有新进度时客户端报告超时。
- **首页与技能预热**。启动默认进入新聊天首页，也可以按偏好打开应用。同窗口重载恢复当前会话。`app.bootstrap` 失败时保留启动页供重试。首帧绘制后在后台预热 `SkillCatalogService`，首次打开技能菜单或发任务共享同一次加载。首页通过 `favorites.list` 的 `include_issues=false` 读取已保存的任务，不等待技能检查。任务管理、保存与运行仍校验绑定技能。每次重建仅在本轮复用技能文件和旧连接状态，运行时按当前配置检查，注册旧版工具无需扫描沙箱动态库。
- **多文件夹项目与会话目录快照**：单个项目可关联多个本地文件夹并指定一个主文件夹（终端启动与 Git 差异默认指向主文件夹）；每条聊天在创建时记录各自的目录快照，后续调整项目文件夹列表只作用于新聊天，不破坏已有会话的文件路径上下文。多文件夹会话在“请求批准”模式下写入工作区外路径时，单次审批仅放行当前卡片声明的具体操作。

#### 聊天输入与工作区恢复

[切换聊天](user-guide.md#切换聊天与保留输入)时，宿主分别恢复输入、未保存的编辑和布局。已提交的消息按[运行账本](#3-消息账本runtimeledger与界面投影)的回执核对。排查问题时先确认会话 ID，再按下表定位。

| 状态 | 实现和恢复规则 |
| --- | --- |
| 打开与刷新 | `desktop/src/host/workbench.tsx` 用会话 ID 和加载序号核对返回结果。同一聊天正在打开时，后台刷新等到首次读取完成。开聊失败保留重试入口，切换后丢弃旧页面的迟到结果 |
| 未发送输入 | `desktop/src/drafts.ts` 按会话在本机保存文字、附件引用和待确认的提交。旧输入和团队项目预填内容只在首次恢复时导入，本机写入成功后调用 `input.imported` 按版本清理暂存。用户主动清空的输入也以本机记录为准 |
| 附件和回执 | 新附件复制到聊天历史目录的 `attachments/<conversation_id>/uploads`，历史附件仍按原路径读取。新建聊天先复制附件，再转移未发送的输入。待确认的提交留在原聊天，收到回执只清除该次提交的部分 |
| 编辑与布局 | `desktop/src/host/workspaceSaves.ts` 在恢复完成后按会话串行采集和保存编辑。`view.save` 校验版本，冲突时保留手上的修改。`view.layout` 单独保存打开的标签和阅读位置，布局写入慢或失败不会阻塞编辑保存 |

`desktop/src/HistoryWindow.tsx` 按消息和正文段落定位阅读位置，图片展开、窗口缩放和历史分页后可以找回原段落。设置表单的恢复副本由系统凭据接口加密暂存，只有用户点「保存」才更新正式配置。
- **工作区任务与子任务分栏**：工作区将主运行详情（`任务`标签）与子 Agent 协作（`子任务`标签）拆分为独立视图状态。主对话时间线中的子任务分组由既有协作工具调用投影生成；子任务详情复用 `AssistantTurn` 组合 `agent.get` 的工具活动与保存消息，支持通过 `SubagentControl` 独立发送补充（失败重试复用原 `message_id` 防重）、停止或继续，关闭标签不终止后台执行。

### 创造模式与应用运行

设计取舍见[创造模式设计理念](creation-mode.md)，用户操作见[创建与恢复应用](user-guide.md#把完整工作台存到我的应用)。开发时需要分别处理预览快照、应用版本、设计对话和运行数据。

- **界面与试跑**。`hostApi: 2` 插件运行在无联网、无 Node 权限的沙箱 `iframe` 中。贡献点包括 `workbench:main`、`page:<id>`、`panel:<id>`、`editor:<type>`、`toolbar:chat`、命令和菜单。设计会话向 `interface/` 提交补丁后，宿主对整包计算指纹，在隔离环境中完成渲染、交互检查与截图，把结果回传给同一轮任务。用户确认后，宿主协调保存并切换到已试跑的快照，失败时保留原界面。见[预览协议](../desktop/sdk/live-preview.md)。
- **应用与项目**。应用索引独立保存项目的关联列表、默认应用、最近对话和布局历史。旧的默认应用自动成为关联项。项目概览通过 `conversation.scope_list` 读当前和曾用目录的对话，运行中的应用按当前位置筛选。独立使用时，聊天按应用标识隔离。只有用户选中的对话才通过 `conversation.move_to_project` 在同一事务中改归属，保留原工作目录、文件和消息。
- **设计对话**。独立使用时沿用 `designId`，在项目中按项目最初的目录分别记录 `projectDesigns`。创建前保留入口项目和当前对话。设计对话用 `workbench_project_path` 归入项目，消息、草稿和文件留在自己的会话与目录。项目概览显式请求 `include_designs`，应用内的聊天选择和检索排除设计对话。保存时对照设计所用的版本，其他位置已更新同一应用时先让用户确认。
- **设计预览**。以设计会话为单位订阅，合并工具事件引起的刷新，同一时刻只进行一轮读取。输入草稿不会触发读取。选取界面元素只在设计预览的沙箱中启用，选中后交给用户编辑和发送。
- **可选的应用后台**。完整工作台声明 `backend` 并提供 `backend.py`。预览只检查语法和函数入口。正式调用 [`cowork.backend.call(params)`](../desktop/sdk/README.md#应用后台) 时，SDK 校验活动实例，Electron 从已保存的应用包取出代码。[后台运行入口](../core/desktop_app_backend.py) 核对应用编号、当前位置与版本授权，用独立 Python 进程执行 `main(params, secrets)`。数据通过标准输入和 JSON 返回值传递，无需经由聊天或模型。
- **运行数据与权限**。默认工作目录按应用和项目最初的目录标识划分，独立使用另存。目录用于组织数据，进程仍有当前系统账号的权限。凭据由系统保护，授权和数据都保留在应用包外。停用会停止对应进程并清除该位置的授权和凭据。分享、复制、恢复版本均不搬移运行数据。

### 执行引擎与原生插件

对照[切换执行引擎](user-guide.md#切换执行引擎)排查问题时，先区分三项状态。设置页记录后续任务的默认引擎，任务接收记录固定本轮使用的引擎及运行包，DSH 的 `active.json` 指向当前安装版本及上一个可恢复的版本或配置。

Cowork 负责配置、工作区、消息接收、运行记录、交互和持久化。执行引擎负责模型循环和原生工具协议。桌面请求在接收时通过 [EngineRegistry](../core/engines/__init__.py) 固定引擎和运行包版本，记录中不含连接密钥。其他流式请求在首次领取运行时选择。重放读取原记录，执行失败不会换引擎重发。

| 边界 | 实现与校验 |
| --- | --- |
| 宿主 | [任务接收](../core/host/conversations.py)和[设置](../core/host/settings.py)使用同一份能力声明。切换时检查默认模型，模型列表提供当前引擎的普通聊天兼容提示。提交时按实际任务和授权复核。设置只改变后续选择。运行中和排队中的任务从接收记录读取引擎快照。 |
| 调度与契约 | [调度器](../core/runtime/coordinator.py)通过 [ExecutionEngine](../core/engines/base/__init__.py) 创建工作线程。[事件订阅](../core/engines/base/events.py)统一传送正文、思考、工具、子任务和日志。上下文保存请求及完成回执分别交给宿主处理，写入错误回传给生产者。 |
| Cowork | [CoworkEngine](../core/engines/cowork/__init__.py) 创建原有 LLMWorker，保留工具顺序、提示词和缓存行为。宿主通过注册中心取得[持久化子任务控制器](../core/engines/cowork/subagent_control.py)，按原执行方查询和停止任务，不依赖当前选中的引擎。原生 DSH 子任务由对应的 DSH 会话控制。 |
| DSH | 每个运行中的任务独占一个 Node 进程，执行结束后关闭。普通任务沿用该版本的原生会话与插件目录。插件管理另用不带模型凭据的进程。会话事件转换为 Cowork 现有的文本、工具、交互及终态事件。 |
| 宿主服务 | [ProductWorker](../core/runtime/product.py) 统一核验团队绑定、企业能力、数据安全和工具授权。工作台快照以提交时的会话和实际资源为准。资料、技能、专家、项目和工作目录随本轮任务传入，普通聊天的固定提示词和工具顺序保持稳定。 |
| 受控请求 | 团队、企业与创造模式使用独立的临时 DSH Profile，不注入模型凭据或用户插件。[受控模型目录](../core/engines/dsh/model.mjs) 通过 DSH 的 LlmAdapter 注册本轮指定的真实模型名与输入类型。[ModelBridge](../core/engines/dsh/model.py) 把请求交给 Cowork Provider 处理授权、审计和流式返回。受控任务只开放宿主工具入口和原生提问，并在执行前复核。每轮结束回收临时环境，已持久化的受控标记阻止任务被改为普通请求。拷问模式仅由 Cowork 提供。 |
| 产品上下文 | [ProductWorker](../core/runtime/product.py) 共享工作台、Office 输出要求和团队资料引用。受控会话重新获取授权范围内的资料上下文，避免把历史中已隐藏的内容误当作本轮已发送。图片在宿主侧校验，临时标识绑定本轮、消息角色和工具调用，模型不能凭路径引用其他任务的图片。 |
| 团队共享讨论 | 项目服务校验问题归属、操作回执及资料权限，在首次生成前选择引擎。DSH 使用 [SharedDiscussion](../core/engines/dsh/shared.py) 独立会话。模型只接收共享问题、讨论、项目资料和本次授权的查询结果。宿主保留共享工具审批、来源版本复核和按问题标识去重发布的职责。 |
| 用量与检查 | [用量转换](../core/engines/dsh/metrics.py) 按请求与子任务去重，输入包含未缓存、缓存读与缓存写。上下文组成是文本估算。普通 DSH 的请求快照来自模型适配前的文本与工具参数。受控任务从 Provider 的数据安全处理之后采集。 |
| 任务与文件 | 子任务记录以所属主任务和本次激活标识隔离，停止和补充均检查当前归属。原生 write、edit、apply_patch 经批准后先登记工作目录内的修改，再由 DSH 执行。present 的文件复用宿主展示与路径校验。命令行及自定义插件直接写入不在此跟踪范围内。 |
| 历史 | Cowork 成功提交后保存普通 DSH 原生会话标识、可见消息数量与摘要。对话、工作目录、服务地址和历史前缀一致时复用原生会话，补入缺失的近期问答。分支改写、上轮未提交时新建原生会话。交接内容限制为约 96,000 字符，优先保留最近问题和完整回复，超长回复保留首尾并标明省略。 |
| 失败收尾 | 事件写入等异常触发原生停止，等待本轮及子任务退出后才解绑。8 秒内未确认时只关闭本轮进程。启动期间的补充消息先保存排队回执，原生投递结果按运行和消息标识更新原回执，未确认时在对应消息旁提示。受控流在发起线程释放企业请求上下文。 |
| 工具与权限 | DSH 单独注册固定的 cowork 工具，首次请求会形成新的 DSH 工具前缀。模型先搜索再按名称调用，沿用宿主的工具目录和运行授权。原生插件通过 Cordis 加载。工作台用 `engine.plugins.list` 读取包名、标题、说明、版本和状态。安装与配置由 DSH 原生窗口处理，窗口使用独立浏览器分区和临时桌面认证。 |
| 升级与恢复 | Windows 发行包内置锁定版本的 DSH、Node.js、pnpm 和原生基础插件。首次启用校验 SHA-256 和依赖锁后离线解压。首次安装和安装后都能导入本机插件。再次导入时复用本机运行包，在副本中替换桌面 Profile 并核验清单，保留原有会话绑定。用户可手动跟随 DSH 的 latest 标签。按版本建立副本，核对已启用插件并在隔离环境离线验证对话、工具和用量。恢复时检查目标版本、任务占用和原生接口。自检通过后原子替换 active.json，保留上一版本标识。每版插件配置独立，Cowork 历史库共用。 |

增加执行引擎时，在 `core/engines/` 下实现 `ExecutionEngine`，声明支持的对话模式和功能，用 `EngineRegistry.register` 注册工厂。实现方通过 `model_options` 提供普通聊天的模型限制，并负责连接准备、可持久化快照、执行和关闭。聊天界面、任务账本和历史库由宿主复用。引擎专属的安装和管理操作单独接入设置。可参考 [引擎契约测试](../test/test_execution_engines.py) 中的第三种测试引擎。

旧的 `core.agent`、`core.runtime_coordinator` 等导入路径指向同一份实现模块，以便已有技能和插件继续使用相同的注册表与运行状态。新增实现使用分层路径。打包时由 `deepseek-cowork.spec` 保留旧导入入口。

在 Windows x64 上验证新版本时，将环境变量 COWORK_TEST_DSH_RUNTIME 指向已安装的引擎版本目录（包含 node_modules），将仓库根目录和 test 加入 PYTHONPATH，运行以下命令。原生测试使用独立临时目录和回环地址上的模拟模型，不读取用户会话。

```powershell
.venv\Scripts\python.exe -X utf8 -B -m unittest test_execution_engines test_dsh_native
node --test desktop/tests/diagnostic-streams.test.mjs
```

### 2. Agent Loop 与多协议适配

每条顶层会话同一时刻最多有一个活动任务，不同会话及子任务可并行。状态包括 `queued`、`running`、`stopping` 和终态 `completed / failed / interrupted`。下例概括 Cowork 引擎的执行循环。DSH 通过[原生会话](#执行引擎与原生插件)运行，事件汇入同一份[消息账本](#3-消息账本runtimeledger与界面投影)。

```python
while not stopped:
    append_accepted_user_messages()
    apply_catalog_at_request_boundary()
    response = stream_model(messages, visible_tools)
    messages.append(response)
    if not response.tool_calls:
        persist_and_finish()
        break
    for call in response.tool_calls:
        result = execute_registered_tool(call)
        messages.append(tool_result(call.id, result))
    checkpoint_session()
```

- **协议归一与无损回放**：`Provider Adapter` 将 OpenAI Chat Completions、OpenAI / DeepSeek Responses 与 Anthropic Messages 统一转换为内部正文、`reasoning_content`、工具调用、用量与运行事件；工具聚合完毕后执行并通过 `tool_call_id` 严格配对。Responses 协议的原生 Items 保存在 assistant 消息元数据中供下一轮按原协议回放；官方 DeepSeek Responses 根据服务地址与协议自动识别推理、函数调用与服务端搜索特性。
- **Messages 图片与缓存**。`core/llm/providers.py` 为支持图片输入的模型构建带图片的工具结果，按服务返回的缓存读取、写入和普通输入统计用量。DSH 另由[用量转换模块](../core/engines/dsh/metrics.py)汇总。前端[用量详情](user-guide.md#查看用量与上下文)区分上报数据与文本估算。
- **取消优先与有界网络重试**：用户点击停止时立即触发目标运行的取消令牌（绕过正文流积压，先取消活跃工具进程树再关闭模型流），并将已完成部分持久化。模型与网络瞬时错误最多进行 5 次可见重试，绝不因重连而重复执行已生效的工具调用。

### 上下文与缓存

Cowork 引擎按下表组织模型请求，优先保证工具可见性和会话隔离，再复用稳定前缀。DSH 自行管理上下文上限和原生工具定义。切换引擎时只交接允许的可见历史，两个引擎的请求前缀分别构造。

| 分段 | 包含内容与生命周期 |
| --- | --- |
| **稳定前缀（Stable Prefix）** | 系统核心策略、通用工具与交互规则、Worker 创建时冻结的长期记忆摘要、工作目录根下的 `AGENTS.md`（指用户项目内的约定文件，与开发本仓库使用的根 `AGENTS.md` 互不相干） |
| **动态运行上下文** | 当前日期、工作目录、所选模型、运行模式、显式勾选的能力及标签页提交摘要 |
| **有序消息序列** | 用户消息、模型回复、工具调用与返回、以及按需追加披露的资料与技能指导 |

- **工作区焦点**。`core/workbench_context.py` 在发送时用当前会话的实际资源核对选中的文件、网页和终端。标签标识、路径和未保存标记等信息随本次提问追加，工具仍需读文件或观察页面。未保存的编辑、窗口布局与其他会话的标签不进入快照。操作见[使用工作区与文件](user-guide.md#使用工作区与文件)。
- **按需技能披露（防前缀抖动）**：内置技能目录按确定性名称顺序生成摘要；标记为 `prompt_disclosure: full_on_match` 的内置技能在匹配任务时，通过追加式账本消息注入正文（按内容哈希去重，能力停用时追加停用事件而非改写历史消息），避免把所有技能全文塞进系统提示词导致缓存频繁失效。用户未显式勾选的可选技能通过 `tool_search` 按需发现，`references/` 参考文件由模型按路径按需读取。
- **首轮极简启动与 1M 超长上下文**：
  - `bootstrap_plugins/session.py` 在 Windows 下对符合条件的官方 DeepSeek 普通新对话采用精简提示词与最小工具集快速完成首轮响应；一旦需要完整工作台能力即无缝移交主循环，保留全部原始输入与附件。显式选择了 MCP 的任务直接使用完整上下文，在本轮独立的技能目录内读取所选服务的工具。企业授权检查先于工具加载。
  - 桌面主对话默认启用 `1M` 上下文目标（可在用量详情切为 `300K` 或关闭）。当工作集接近有效预算时，发起独立整理请求生成摘要检查点（输出额度在截断时可按剩余空间动态上调至 `16,384` tokens，落盘检查点须通过 `4,096` tokens 校验，网络重试与修复共享最多 3 次额度）。早期原始证据仍保存在完整会话历史中。
  - 桌面端的 `history_search` 和 `history_read` 独立于压缩开关。当前聊天可回查工具结果。跨聊天查询复用侧栏索引，按项目、日期或关键词筛选个人聊天，只返回可见问答，排除回收站、团队和即时通讯会话。读取时重新检查两端会话及消息归属。客户端从实际读取结果提取来源，跳转前核对原文摘要值，沿用历史窗口定位消息。其他聊天的内容只随工具结果按需进入本轮。

### 3. 消息账本（RuntimeLedger）与界面投影

为兼顾高频流式事件低延迟与崩溃零丢数，持久化采用**“单写者顺序 JSONL WAL + 后台批量 SQLite 事务整理”**架构：

```mermaid
sequenceDiagram
    participant U as 宿主界面
    participant S as DesktopService / RuntimeCoordinator
    participant L as RuntimeLedger (JSONL WAL)
    participant W as Cowork 或 DSH 执行引擎
    participant D as SQLite (WAL + FULL)
    U->>S: 携带稳定 request_id 提交消息与上下文
    S->>L: 原子写入用户消息、去重回执与运行登记
    L-->>S: 刷盘同步完成
    S-->>U: 返回接收确认（仅清空本次已发输入）
    S->>W: 启动所属会话运行
    loop 模型流式生成与工具循环
        W->>S: 产生正文、思考、工具输出与问卷事件
        S->>L: 追加带游标与校验和的事件记录
        L-->>U: 推送已持久化事件增量
        L->>D: 按 16ms / 64条 / 256KiB 批量落库并推进游标
    end
    W->>S: 运行完成、停止或失败
    S->>L: 成组提交最终消息与运行终态
    L-->>U: 更新终态与完整保留内容
```

- **崩溃恢复与读取一致性**：历史读取、全文搜索与记录导出在开始时锁定当前账本游标，等待 SQLite 整理器追平该游标后再查询；已覆盖的封闭 WAL 段在事务提交后自动回收。进程异常重启时仅重放完整账本记录并将会话标为 `interrupted`，**绝不自动重跑可能已产生外部副作用的工具**（末尾半条损坏记录留存诊断后截断，中间记录损坏显式报错不静默跳过）。
- **运行中补充（Steer）** 的消息在首次保存时绑定 `turn_id`、`request_id` 和接收时间。含补充消息的轮次保留完整运行事件供[桌面端回放](../desktop/src/runtime.ts)。DSH 同一轮内的多个请求共用一个助手消息 ID，思考和工具调用记录在运行事件里。客户端按补充时间和工具调用后的新输出拆分展示，同轮工具结果更新原调用。事件不足以还原分段时保留已存正文，按可核对的正文开始时间或消息保存时间排列。展示分段不写回模型历史。长对话分页加载时，执行过程与用时按轮次归位。
- **跨项目运行任务**。[运行任务列表](../desktop/src/RunningTasks.tsx)按会话订阅待回答请求，核对运行 ID 后才显示「等你回答」。打开详情时校验目标聊天、侧聊归属和活动任务。停止操作绑定原会话和运行 ID，避免切换聊天后误停其他任务。查看列表不会激活后台聊天。操作见[跨项目查看运行任务](user-guide.md#跨项目查看运行任务)。

#### 侧边聊天与任务监督

[侧边聊天](user-guide.md#侧边聊天)有独立的会话 ID，通过 `owner_conversation_id` 关联主聊天。首次发送可从空白开始，也可由 [宿主会话服务](../core/host/conversations.py)截取同一工作区内截至指定回答的文本快照。两边共享工作目录，后续消息分别记账。团队项目中的讨论走[共享对话](#3-团队项目与访问边界)。

侧聊预览与首次发送使用同一个回答边界。选中第 N 轮包含从开头到该回答的记录。预览固定回答 ID，首次发送重新校验，之后从侧聊自身已保存的副本按轮查看。所属主聊天、快照来源和正文提及的聊天分别定位。

在个人聊天中，`@` 和粘贴链接都将 `cowork://chats/<id>` 写入草稿。[聊天链接](../core/chat_links.py)在提交时核验可见性，标题用于显示，ID 用于跳转和精确查阅。`history_search` 的 `conversation_id` 将结果限定到一条聊天，空关键词可以从最近的问答往前翻。动态关系只随本次用户消息附加。原有「+ → 对话」仍生成固定引用快照。

1. **确定协作范围。** [聊天通信](../core/conversation_communication.py)按主侧关系、用户指定的链接、最近往来及本轮检索结果确定可联系的对象，发送时再次校验。归档、回收站、团队、即时通讯、独立定时任务和设计会话不参与。[宿主](../core/runtime/product.py)为符合范围的个人执行任务提供 `conversation_communicate`，子代理不使用该工具。[Cowork 引擎](../core/engines/cowork/agent.py)将它放在工具列表末尾，[DSH 引擎](../core/engines/dsh/tools.py)通过 `cowork` 工具查找和调用它。打开或关闭侧聊不改变[请求前缀](#上下文与缓存)。
2. **投递与去重。** 接收方运行中走 `conversation.steer`，空闲时提问或答复可通过 `conversation.send` 启动新一轮，单纯提醒只记为留言。消息带有 `meta.communication`，不能作为用户授权或编辑重发。答复按原问题 ID 去重。发问方已开始新的用户任务时，旧答复按原提问保存，仅加入显示结果，不写入新任务的模型历史。停止的任务不会被唤醒。
3. **检查当前任务。** 监督绑定主任务的 `run_id`。首次检查读取目标、补充要求、近期输出、工具结果和文件变更摘要。随后以 10 秒为窗口合并工具结果，跳过协作工具本身和逐字输出。正常完成时立即安排最终检查。取消监督、停止任务、移出侧聊或服务重启后，旧订阅不会跟随下一轮。

出现「监督检查未完成」时，可按会话和运行 ID 查找 `supervision_check_failed`，对照[用户侧的恢复步骤](user-guide.md#让两边的-ai-配合)。联调覆盖见 `test/test_desktop_service.py` 中的 `test_side_communication_*` 与 `test_side_supervision_*`。

### 4. 后台长工具、实时输出与观测

- **长工具无缝转后台**：`core/capabilities/tool_tasks.py` 为耗时超过前台等待窗口的工具分配稳定 `task_id` 并返回 `background_tool` 状态，底层线程继续执行；模型后续调用 `wait_tool` 等待或取消时，前端将其合并展示在同一条原工具记录中，并通过交付收据确保原路返回与异步完成通知严格去重。
- **独立流式输出日志**：`core/tool_output.py` 为 Python（无缓冲模式）、JavaScript、Shell 与依赖安装按“会话 + 运行 + 调用 ID”维护独立 JSONL 日志。增量解码落盘后生成最多 `8 行 / 8 KiB` 的预览检查点供前端展开区每 `250 ms` 轻量读取（右侧详情按 `64 KiB` 分段读取，单次日志默认上限 `50 MiB` 可由 `COWORK_TOOL_LOG_BYTES` 调整，超限仅停止写盘并继续排空管道保留真实退出码），从而避免将海量终端输出刷入会话消息库。大型工具返回同样自动归档，供模型通过 `text_file_read` 的 `next_offset` 分段按需读取。
- **并行工具逐项进度**：`parallel_tools` 在结果收集线程中为各子项发送一次 `parallel_tool_subcall` 终态事件（摘要上限 8 行、UTF-8 1 KiB；子线程只负责执行工具，排队项在启动前检查取消）。事件随运行日志持久化，`task_snapshot()` 按运行归并为 `subcall_progress`，聊天与任务详情共用 `parallelTools.ts`，按“聚合结果 > 实时摘要 > 参数骨架”恢复原始顺序；详情入口优先匹配 `request_id`，历史消息按非空运行标识与 `turn_id` / `ui_turn_id` 别名集合关联并校验会话归属。进度事件纯作运行观测与展示，不写入模型消息，不影响工具定义或稳定 Prompt Prefix。
- **观测与界面自动联动**：内置网页首次由当前会话任务创建时发布带会话与运行身份的 `browser_opened`，由常驻宿主判断是否自动展开工作区（用户手动收起或切换标签后不再强行打断）。用量浮窗由 `desktop/src/usageMetrics.ts` 基于观测事件独立计算实时速率、服务端上报 Token 与同次请求的本地上下文估算，不介入模型请求构造。

---

## Skill 与 MCP 开发

桌面端把 Skill 和 MCP 服务放在[「能力 → 工具」](user-guide.md#使用工具专家与应用)。Tool 执行具体动作，Skill 提供步骤和资源，MCP 接入外部工具，专家组合角色指引和可用工具。若要扩展界面或加载引擎原生插件，分别见 [UI SDK](../desktop/sdk/README.md) 和 [DSH 插件机制](#执行引擎与原生插件)。

### 1. 工具注册表、执行授权与原子文件工具

`Tool Registry` 统一管理所有工具的 Schema、风险等级、可见范围与执行处理器，按注册来源分为四类：

| 来源目录 / 通道 | 注册类别 | 上下文可见性规则 |
| --- | --- | --- |
| `skills/` | `core_builtin` | 满足当前平台与运行上下文的内置工具首轮立即可用 |
| `ai_skills/` | `optional` | 用户显式选择，或启用后经 `tool_search` 按需发现 |
| 用户与企业能力目录 | `user_extension` | 按启用状态、会话选择或企业本轮绑定快照注入 |
| MCP 服务连接 | `mcp` | 明确选择的服务在首次请求前加载，未选服务按需发现。工具执行共用审批与日志链路 |

- **执行授权与模式切换**：宿主为每次运行签发授权策略（`请求批准`模式下单次审批精确绑定工具动作与参数摘要；`完全访问`模式下在当前系统用户权限内直接放行）。`parallel_tools` 仅并行调度互不干扰的只读工具。拷问模式（内置 `cowork.grilling`）在运行上下文中维护讨论轮次与问卷确认检查点，确认执行后由同一 Worker 原位解锁执行工具集。
- **精确文件补丁（`apply_patch`）**：文本发现与读取由 `glob`、`grep`、`text_file_read` 承担；文本新建、局部修改、移动与删除统一走 `apply_patch`（目录级重命名/删除使用 `workspace_rename_path` / `workspace_delete_path`）。`apply_patch` 先全量解析并校验目标路径，局部修改基于原文上下文唯一匹配，严格保留原文件编码、BOM 与换行符风格，并在最终 `os.replace` 提交前核对预检以来的外部并发写冲突（新建文件默认拒绝覆盖同名已有文件）。

### 2. Skill 包结构、快照目录与安装分发

```text
example-skill/
  SKILL.md                 # 核心流程指导（含 YAML 头信息 name / description）
  skill.json               # 可选：原生工具绑定、配置表单、依赖与展示元数据
  impl.py                  # 可选：Python 工具实现（首次调用时延迟导入）
  references/              # 按需读取的详细参考文档
  scripts/                 # 通过 script_entries 声明并由 run_skill_script 执行的脚本
  assets/                  # 模板原件与静态资源
  experience/entries.jsonl # 经用户审阅沉淀的专项经验条目
```

- **不可变目录快照与隔离依赖**：`SkillCatalogService` 将全量技能编译为不可变快照供 UI 与后台无锁读取；安装、编辑或启停技能触发 `SkillChangeEvent`，正在运行的 Worker 在下一个模型请求边界平滑切换新快照。内置 `documents`（Office/PDF 读写）、`presentations`（可编辑 PPTX）、`data-analysis`（口径核验、统计计算与干净内核 `.ipynb` 顺序执行）与 `visualize`（主题自适应交互卡片）共享随包 Python 环境；第三方技能的额外包由 `DependencyCoordinator` 按技能与依赖哈希在独立环境中合并安装。
- **桌面工具目录**。管理页面使用 `skills.inventory(tools=True)`，聊天、专家、组合和常用任务使用 `skills.list(picker=True)`。两者共享目录快照。工具附带的 MCP 只出现在该工具详情，独立 MCP 使用自己的开关。前端按来源字段区分提供者，服务标识仅用于绑定。
- **工具连接**。本机连接随开关在同一配置事务中写入。技能连接字段、MCP 环境变量和请求头、托管服务启动参数经系统凭据保护后写入 `protected_tool_connections`。重设地址或启动命令时不能沿用原有认证。连接内容与常用文本分离，模型不再拥有直接读取变量的工具。企业令牌沿用企业身份和服务绑定。
- **MCP 接入**：独立 MCP 保存各自连接与认证信息；随技能分发的托管 MCP 在 `skill.json` 的 `mcp_server_presets` 中声明（支持 `stdio` 与 `Streamable HTTP`，自动展开 `{{ENV_NAME}}` 变量，设 `runtime: skill_python` 时复用所属技能的隔离 Python 环境）。
- **统一安装器**：`core/skill_install.py` 统一解析本地文件夹/ZIP、HTTPS Git 仓库（固定真实 commit）与直接 ZIP/Markdown 地址，在临时副本完成解析后交由 `core/skill_package.py` 做路径安全与结构校验并原子发布（同名冲突拒绝覆盖，批量安装部分失败时保留原技能完好，安装成功与“待完成连接配置”状态分开报告）。SkillHub 安装通过 `.skillhub.json` 记录上游来源基线；需要外部身份授权的技能通过受信任 `authorization.provider` 在隔离流程中签发凭据。

#### 电脑操作

[电脑操作](user-guide.md#电脑操作)由可选技能 `ai_skills/computer-use/` 提供，技能和系统键鼠开关均默认关闭。启用后由会话选用或 `tool_search` 发现，才向模型提供 `computer_windows`、`computer_observe` 和 `computer_action`。全局系统指令和默认工具顺序保持稳定。三个工具共享主任务的执行权限、停止令牌和执行记录。读取也会更新观察状态，工具按顺序执行。

- `core/computer_use_component.py` 由技能详情页的可取消任务下载固定版本的 [DSH CUA](https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/computer-use) 原生组件，Windows 额外使用 [WinApp CLI 0.8.0](https://github.com/microsoft/WinAppCli/blob/v0.8.0/docs/ui-automation.md)。校验压缩包和选定文件的 SHA-256，保留许可证。准备不改变启用状态。
- `core/computer_use_native.py` 在一次运行内复用串行连接。Windows 用原生服务和桥接进程，`core/computer_use_driver.py` 负责 UI Automation 控件读写。Apple Silicon macOS 14 及以上通过本地套接字调用辅助功能接口，依赖用户在系统设置中授权。Mac 分支的协议映射做了模拟测试，仍需真机验收。
- `computer_windows` 返回已打开窗口或按名称查到的应用。启动只接受本轮目录返回的两个标识，启动后重新枚举窗口。请求批准时可单独授权当前任务读取和填写指定应用进程，授权可撤销且不会跨运行恢复。截图、启动、提交和键鼠操作不在该授权内。
- `core/computer_use_backend.py` 绑定窗口、进程身份和一次性观察。优先使用控件操作与后台输入。首次操作取得跨进程独占锁，操作前检查目标活动。交还、重新观察或监测过期后旧引用不可复用。批量填表仅接受最多 12 个不重复的文本字段，逐项复查并核实新值，失败保留已核实列表。等待由宿主有界轮询，变化视图只在前后可比较时使用。
- 写入已发出但结果无法核实时，记录 `unknown` 并阻止后续写入。须在原窗口连续两次观察到区别于动作前的证据，或由用户[接管并确认当前回执](user-guide.md#接管电脑与核实结果)，才解除限制。不会自动重放。
- 模型截图经 `core/tool_images.py` 保存为会话附件，长边最多 1600 像素。坐标还原后复核局部画面，Windows 系统点击还会检查前台和命中窗口。聊天预览只在浮层可见时获取目标窗口缩略图，指针由界面叠加，预览不写入会话。

Windows 上运行 `.venv/Scripts/python.exe -B scripts/smoke_computer_use.py` 验证独立 WinForms 客户端，需系统 .NET Framework C# 编译器，首次运行会下载组件。加 `--live` 使用本机已配置的官方 `deepseek-flash` 发起计费请求。加 `--live --batch` 验证批量填表和延迟结果，加 `--live --visual` 验证截图定位。模型配置从当前应用数据目录读取，技能启用、完全访问、对话、截图和测试窗口均使用隔离环境。客户端独立检查随机编号或点击位置及操作次数。

### 3. 长期记忆、自主经验与回答草稿

- **自主经验更新**：执行阶段模型验证出值得跨轮次复用的项目惯例或避坑结论时，可调用内置 `update_experience(scope, experience, previous_experience?)` 将其合并写入项目或全局长期记忆摘要的“可复用经验”小节（精确去重或更新旧条，拷问阶段只读，创造模式设计会话与普通无项目聊天不会污染全局或原项目记忆）。底层与人工编辑、“从历史更新”共用 `MemoryStore` 文件锁、内容比对防覆盖与原子备份，修改从下一轮任务生效。
- **回答草稿**共用右侧工作区按需打开的一个标签。`DesktopReviews` 按会话、回答、类型及文件格式查找未保存草稿。切换标签只改当前视图，编辑内容按草稿 ID 隔离，保存时检查修订号。普通聊天不自动提炼。
- **存为常用任务**沿用来源对话选定的模型，在后台作业中整理名称和说明。用户确认后才写入常用任务。试用不启动正式任务。
- **生成文件与做成技能**复用现有对话执行流程。宿主通过已验证的会话和运行编号定位用户发起的草稿。模型通过 `review_draft` 提交内容，由用户在右侧检查、保存。保存文件不覆盖同名文件。技能沿用内容、资源及已有版本校验。从回答新建的技能默认停用，更新已有技能保留启用状态。

### 多媒体技能

多媒体能力（`ai_skills/multimedia/`）作为可选技能运行，图片生成/编辑、视频生成与视频理解分别绑定独立的模型服务配置（保存在 `skill_configs.multimedia.bindings`，API Key 始终留在加密的模型渠道配置中，绝不进入技能提示词、任务记录或工具返回）：

- **宿主租约与精确重试边界**：`core/desktop_media.py` 与 `core/multimedia/` 基于 `DesktopJobs` 管理异步生成与恢复租约。未配模型时保存 `needs_configuration` 快照，补齐配置后通过 `media.continue` 原位续跑；仅在 Agnes 视频服务明确返回未接单的 `video_queue_full` 时自动重试最多 3 次，普通 `5xx`、网络超时或缺少服务端回执绝不盲目重发生成请求（防止重复扣费）。轮询查询瞬时错误最多连续重试 5 次（单轮等待上限 10 分钟），下载瞬时失败最多重试 3 次并通过 `.part` 临时文件原子落盘。
- **连续视频归位与流式播放**：每次视频创建持久化所属 `tool_call_id` 与 SQLite 记录版本号；前端按“会话 + 轮次 + 创建调用”将多段视频卡片精确挂载回各自发起的回复下方（历史未分页载入时先在工作区“任务”标签兜底展示，载入后自动归位）。成片预览通过宿主受控的 `cowork-local:` 协议按需签发临时地址，完整支持 HTTP `Range` 分段流播放，收起卡片或卸载组件时立即释放文件流句柄。

---

## 工作区、编辑器与交付物引擎

### 1. 文件编辑事务、原生表面与代码沙箱

- **统一文件能力与防冲突保存**：`core/file_capabilities.py` 统一注册各扩展名的预览与编辑方式，`core/deliverable_editing.py` 维护会话级编辑快照。保存文件时经临时文件校验、上一版备份与原子替换完成，利用内容 `SHA-256` 检测磁盘外部并发修改（冲突时完整保留编辑器内草稿并提示用户处理，不静默覆盖）。写作页草稿持久保存在会话状态中，首次显式保存时才在工作目录创建文件；内置富文本与表格编辑器通过受限命令桥与宿主通信（单次传输上限 `64 MiB`）。
- **终端与双模式浏览器**：
  - 终端由后端服务持久持有，前端切页重连按游标拉取缓冲输出而不重启 Shell；用户“接管 / 交还”递增 `control_revision` 阻断过期的 AI 输入，xterm 的 `DA / DSR` 终端查询应答走独立白名单以防阻塞 ConPTY。
  - 浏览器默认使用按会话隔离的 Electron `WebContentsView` 内置网页，也可通过启用 BrowserSkill 切换至外部 Chrome / Edge（新任务启动时固定后端租约，运行中不混用）。内置自动化将**“动作已派发”**与**“后续页面等待结果”**解耦：等待超时不自动重发点击或提交；确实无法确认派发状态时仅冻结当前标签页的后续写输入，仍允许读取观察或由用户手动接管核实。
- **隔离代码预览与内联可视化**：
  - `desktop/electron/snippets.cjs` 在完全断网、禁导航、无 Node 与宿主接口的独立沙箱中运行用户主动点击预览的 HTML / 原生 JavaScript 代码块（单段上限 `256 KB`、同屏最多 16 个实例、前台无响应 `10 秒` 自动熔断，输出与报错仅作临时界面状态，不写入消息库）。
  - Visualize 使用 `core.inline_visualization` 封装交互片段（上限 `2 MiB`、持久化筛选状态 `64 KiB`），由 `desktop/src/theme.ts` 注入当前主题色板变量并在切换明暗/主题时派发 `cowork:themechange` 事件无刷新重绘。

### 2. Office/PDF 预览、渲染与独立模型审稿

文档预览拆分为**本机离线原生预览**（日常默认，零外部进程）与**显式打印版式 / AI 审稿渲染**（按需调用本机办公套件）两套职责清晰的管线：

#### 可编辑演示文稿

`presentations` 通过 `run_python_code` 调用随包 python-pptx。仅 `python-runner` 和 `presentations` 的 Python 搜索路径追加内置技能的 `lib` 目录，提供中文字体、连接线和图片适配方法。`document_read`、结构化预览与 `validate_pptx` 共用 `cowork_pptx.content`。仅文档读取附加演讲者备注，预览与指定文字检查使用页面内容。

`run_skill_script` 执行只读的 `validate_pptx`，检查文件结构和用户指定要求。截图还原用 `document_render(review=false)` 返回页面路径，通过 `view_image` 与参考图对照。普通版式审稿继续使用 `review=true` 的独立视觉请求。

#### 本机离线原生预览（DOCX / PPTX / XLSX）

- **复用组件与格式引擎**：工作区、审阅工作区、本地资料库与 WeKnora 的 DOCX / PPTX / XLSX / XLS 复用 `core/native_office_preview.py` 与 `NativeOfficePreview`：DOCX 使用 `docx-preview` 连续 DOM，PPTX 使用 `ooxml-ui/pptx/dom` 的解析与只读渲染接口，表格复用既有 Univer。各引擎按需加载，PPT 缩略图仅在可见区附近绘制，当前工作区最多保留三份已挂载原生预览；普通 XLSX 仍走原有可编辑事务，仅按宏、结构保护与不支持部件错误码显式转只读（损坏或超限直接报错不重试，已确定只读的文件跳过编辑侧工作表扫描，并在 XML 预检阶段合并提示缺失公式缓存值）。
- **不可变快照、预检限额与引用计数**：后端稳定读取原件并按内容 SHA-256 在会话/资料库身份目录（取 SHA-256 前 24 位，文件仍保留完整内容指纹，元数据使用 `.docx.json` 等短后缀）下保存不可变快照，确保指纹、诊断与 iframe 展示读取同一份字节。快照预检上限：`25 MiB` 文件体积、`150 MiB` 展开体积、`5,000` 个 ZIP 部件、`500` 张幻灯片；表格上限 `50` 个工作表、`250,000` 个单元格。WeKnora 任务结果仅保存快照路径与轻量元数据，`library.read_result` 校验身份及 `generation` 后按需读取，不将完整 Univer 数据写入持久任务。返回预览前获取引用，FileHost 撤销 URL 时释放引用，最后一份引用释放才清理快照与诊断缓存，防止刷新交接期间误删使用中的版本。
- **平滑交接、沙箱隔离与产物边界**：新 iframe 内容及布局准备就绪后才通知宿主替换旧画面（失败保留旧画面；就绪回调不依赖 `requestAnimationFrame`，避免待显示隐藏 iframe 暂停动画帧造成死等；表格等待 Univer `Rendered` 及当前订阅处理完成后开放读取命令），启动、就绪、错误与超时最后事件写入 `desktop-renderer.log`。原生预览 iframe 无 Node / 宿主 RPC，不运行宏；`cowork-editor://` 下发响应头 CSP 禁止外部图片、网络与跨源框架导航（HTML 编辑器继续保留原有远程样式、图片与 `srcdoc` 画布）。办公稿审阅在关闭标签或窗口重载后自动回收预览（含迟到结果）。构建期仅移除 `ooxml-ui@2.6.0` 的编辑器自动注册并标注无副作用工厂后重打包清理不可达动态模块，不修改第三方类方法或自建渲染器。

#### 显式打印版式与独立视觉审稿

- **显式触发打印版式**：`file.open` 与常规预览不探测本机办公套件（不调用 `renderer_catalog` / `file.renderers`）；仅在用户点击“打印版式”或打开旧版 `.doc/.ppt` 时挂载原有 PDF 渲染视图。原生 Word 连续正文不伪造打印页码，AI 审图与历史检查记录继续归属聊天结果及打印版式 / PDF 阅读器。
- **快照渲染与进程安全**：`document_render` 读取一次源文件生成不可变快照，按“文件指纹 + 渲染器版本 + 阅读参数”隔离缓存转换出的 PDF 与页面图片（由独立进程 PDFium 转图，阅读端采用离线 PDF.js 与随包字体，用户手动刷新前不打断当前阅读位置）。`core/office_renderers.py` 在 Windows 下按注册表与位数发现本机 Microsoft Office / WPS（不在应用启动时预激活 COM；转换只关闭本次临时文档副本，绝不强杀用户已打开的办公软件进程；WPS 按套件串行且不篡改用户共享配置），缺少本机办公套件时支持一键校验安装提取版 LibreOffice。Excel 额外提供 `excel_options` 区分**区域阅读**（按实际列宽智能分片、保留合并单元格组并重复指定标识列/标题行）与**打印预览**。
- **独立视觉审稿预算与证据链**：`core/document_review.py` 复用当前会话所选模型与授权发起独立的看图审稿请求（每批细节最多 4 页、长边 `2000 px`，跨页总览最多将 24 页合成为 4 张图且不替代细节页计数；Responses 协议等待匹配的 `response.completed` 完整正文解析页码与问题）。单轮任务跨文件共享 **24 次请求、80 页次、6 分钟及累计像素/Token 上限**（用量未知时停止继续追加请求）。送审原图摘要、覆盖页码与结论保存在 `browser_previews/sessions/` 下供阅读器底部“检查记录”核查；AI 修改办公文档默认通过 `document_copy` 在 `.cowork/office-drafts/` 创建任务副本（此设计为防误改原件的工作流保护，并非操作系统级文件沙箱）。

### 3. 本轮文件记录 vs Git 工作目录变更

系统同时提供两套严格隔离的文件差异机制，互不冒充数据源：

| 维度 | 本轮文件记录（`core/turn_files.py`） | Git 工作目录变更（`core/workspace_changes.py`） |
| --- | --- | --- |
| **展示位置** | 每轮 AI 回复下方的“本轮文件”卡片及只读“文件记录”面板 | 工作区顶栏打开的实时“变更”标签及编辑器内“显示更改” |
| **采集机制** | Worker 线程绑定固定运行归属，在应用内置写入/补丁/删除/移动的文件锁内精确抓取前后快照（非 Git 普通文件夹同样可用；无明确写入证据的自由 Shell 脚本不靠猜测硬凑归属） | 调用随包 Git 只读对比当前工作目录相对 `HEAD`（无提交时对比空树）的已暂存、未暂存与未忽略新文件，反映磁盘实时全貌（含外部软件修改） |
| **存储与配额** | 独立存于历史目录 `turn_files.sqlite`，单版本上限 `2 MiB`、单轮压缩正文 `16 MiB`、全局 `256 MiB`（超额按时间淘汰最早已结束任务的正文，永久保留文件清单、增删行数统计与清理原因说明；超过 20,000 行的超大文本标记 `diff_limit`） | 不落盘历史副本，按需实时读取并随文件保存自动刷新 |
| **上下文隔离** | 纯界面只读投影，不进入模型消息历史，不影响稳定 Prompt Prefix | 纯界面只读查询，不进入模型消息历史 |

---

## 自动化调度与企业协同平台

### 1. 常用任务调度、消息网关与资料库

- **[任务填写项](user-guide.md#设置任务填写项)**。`desktop/src/TaskFields.tsx` 为同名填写项生成一个输入框。`core/task_automation.py` 在领取前校验任务版本、输入和计划，单次展开填写项、当前日期与当前项目。复用请求标识时核对原输入。普通消息和填写值中的标记不会被递归替换。定时计划使用的说明不能含手动填写项。
- **任务模型与计划模型**。从回答保存的任务记录来源模型 `model_id`。`core/desktop_studio.py` 试用时核对模型，`core/desktop_scheduler.py` 正式启动前校验可用性。定时执行时 `schedule.model_id` 优先，否则沿用任务模型。计划说明和模型分别配置。参见[常用任务的选模规则](user-guide.md#任务和定时计划用哪个模型)。
- **持久防重调度（`TaskAutomationService`）**：`task-automation` 的 7 个工具、`favorites.*` 桌面 RPC 与后台 `DesktopScheduler` 共用同一服务实例，通过 `revision` 拦截并发编辑冲突。定时点到达时，先原子写入 `task_id + scheduled_at` 领取记录，再创建独立会话走标准提交流程（应用重启后核对真实状态，绝不重放结果未明的外部任务）。新计划保存标准 IANA 时区（随包携带 `tzdata`，正确处理夏令时跳过、重复时刻单次执行与月末天数对齐，旧计划兼容保留 `local`）。任务完成后，消息渠道通知进入独立的持久化投递队列分段发送，任务终态与投递终态分开记录。
- **跨进程 IM 渠道与子任务**：`core/im_gateway_registry.py` 通过 `ProviderSpec` 统一注册飞书、钉钉、企业微信、QQ 与微信渠道，由 `core/daemon.py` 经认证本地接口转发至同一 `RuntimeCoordinator`；`SessionAgentManager` 为子任务维护独立上下文与收件队列，父会话只接收精炼汇总，子会话保留完整工具轨迹。
- **资料库浏览与预览**。管理页和按会话隔离的工作区共用 `Library`。目录树复用 WeKnora 首屏返回的文件夹层级，本地展开非当前目录时只读取直接子目录。书架按文件名绘制封面，按需加载本地缩略图和小型 PDF 首页。PDF 和 Office 分别复用 `PdfReader` 与 `NativeOfficePreview`。WeKnora 预览下载按解码后的累计字节数检查上限，PDF 为 100 MiB，其他文件为 25 MiB。
- **资料入库**。WeKnora 目录核对、建库配置与远程管理由 `core/library_management.py` 处理。扫描和提交共用 `core/knowledge_library.py` 中的 WeKnora v0.9.1 导入格式清单，格式不支持的文件不参与指纹去重，也不创建传输记录。整理任务以独立的无工具模型请求生成草稿，保存仍通过既有文件或手写文档接口。
- **本地与云端资料库**：`core/local_library.py` 管理独立于项目的公共资料库（含应用内回收站整批还原）并按规范路径去重汇总未归档项目目录；WeKnora、腾讯文档与腾讯乐享适配器在任务提交时绑定账号身份与选定范围，缓存按授权代次严格隔离。

### 2. 企业管理中心、部门授权与合规审计

企业中心（`web/platform/`）在 Linux 上独立部署，使用 FastAPI 和 PostgreSQL，支持平台账号密码、OIDC、OAuth2 和 LDAP。服务端先[迁移数据库](enterprise/deployment.md#数据存储与迁移说明)，再[分发桌面客户端](enterprise/admin-guide.md#客户端分发)。

- **模型调用方式**。数据库结构版本 12 为模型增加 `delivery`，原模型默认 `gateway`。仅管理员启用的 `direct` 模型允许桌面会话通过 `POST /api/v1/desktop/model-authorizations` 取得固定密钥。每次签发核对登录、成员、授权范围、模型版本及数据安全策略版本。普通模型列表、管理页读取和桌面 RPC 均不返回企业模型密钥。
- **本机授权与续期**。`core/enterprise_client.py` 使用系统凭据保护接口加密本机副本，绑定企业、员工、登录代次、服务地址、模型配置和数据安全策略。登录到期与模型授权到期取较早者。连接中断保留有效授权，明确拒绝、退出或变更身份会使旧授权不可用。`core/desktop_connections.py` 在后台按服务端比例续期。要求在线校验时每次直连前重新确认授权。
- **请求路径**。`core/llm/enterprise.py` 在 HTTP 传输层区分直连和转发。直连保留 SDK 生成的请求正文及工具顺序，向指定模型服务发送供应商认证头，不附加企业平台令牌或内部网关字段。两种方式沿用本机脱敏和审计队列。企业能力与团队项目的实时检查保持生效。普通聊天在企业中心失联时可以沿用仍有效且允许失联使用的直连授权。
- **授权范围**。`web/platform/server/departments.py` 计算多级部门继承。员工可用的资源包括全员开放、个人直接授权、所在部门和全部上级部门授权的资源。管理员可在多个全员模型中[指定一个默认模型](enterprise/admin-guide.md#选择全员模型和默认模型)。
- **[下发方式](enterprise/admin-guide.md#企业能力与聊天审计)**。`web/platform/server/capabilities.py` 在能力版本配置中保存 `policy`，缺省按 `default` 处理。桌面端只处理已授权的条目，按企业、成员和能力标识读取本机选择。`optional` 和 `default` 分别在没有个人选择时关闭或开启。`required` 始终开启，客户端拒绝切换。三者都要检查关联工具和所需凭据。沿用数据库结构版本 14，升级步骤见[部署指南](enterprise/deployment.md#从旧版本升级)。
- **能力分发**。管理员上传的 Skill / 专家 ZIP 由 `web/platform/server/capability_packages.py` 在内存中完成无解压安全校验（拒绝路径穿越、符号链接、加密包、私钥凭据及超过 `4 MiB` 的内容，专家包支持随附 1–8 个关联 Skill 草稿）。发送消息时，`core/enterprise_capabilities.py` 锁定本轮已发布能力版本并由 `core/enterprise_capability_runtime.py` 注入运行环境。企业 Streamable HTTP MCP 的员工个人 Bearer 令牌仅加密保存在桌面本机。
- **企业数据安全**。`web/platform/server/data_security.py` 管理策略，`core/data_security.py` 按当前企业身份和策略处理受保护的请求。企业模型以及使用企业能力或团队项目的自配模型任务适用[企业脱敏规则](enterprise/admin-guide.md#配置数据安全)。普通个人聊天使用自配模型时不执行企业脱敏。聊天审计单独配置。
- **脱敏最新请求审计**由 `core/enterprise_chat_audit.py` 采集实际请求的副本。客户端和服务端各自剥离凭据、密钥文本与内嵌文件或媒体二进制数据，再按紧凑 UTF-8 JSON 计量。单条正文上限为 `32 MiB`，超限仅保留元数据。客户端将加密副本写入 SQLite 待传队列，最多缓存 64 个会话，按退避策略重试并校验企业身份代次。**队列只重传审计副本，绝不重放模型推理请求**。服务端 `web/platform/server/chat_audit.py` 按“成员 + 会话”保留最新一条记录 **30 天**，平台管理操作记录独立保留 **90 天**。
- **审计查询**的列表、留存分布和 Excel 导出仅读取元数据。分布按浏览器本地日期边界在数据库聚合，时间段和精确模型筛选与导出共用。管理员点选记录后才读取正文并记录查阅事件。`web/platform/ui/audit.js` 按请求顺序展示 Chat Completions 和 Responses 的消息与工具内容，按调用标识关联返回，Anthropic 只显示原始正文。长文本分段展示，复制 JSON 使用完整审计副本。
- **企业品牌、登录有效期与 LDAP 资料库联动**：管理员发布的企业名称与标准化 PNG（浅/深色 Logo）保存在平台数据库并拥有独立品牌修订号，随企业客户端封装写入离线品牌种子（已有客户端联网按修订号增量同步，个人标准版桌面始终隔离不换标）。平台登录有效期由后台配置覆盖默认环境变量并自下次登录生效；LDAP 认证支持 `ldaps` / `starttls` / `plain` 及可选的 WeKnora v0.9.1 联动（建连失败不阻断企业登录，账号切换或退出时同步清理关联的资料库连接）。

### 3. 团队项目与访问边界

[团队空间](team-projects.md)在桌面端以团队项目呈现。服务端沿用 `team-spaces` 接口，客户端用企业、成员和空间三个标识生成项目键。个人项目和团队项目可以放在同一分组里，分组及置顶只影响本机侧栏。服务端按项目校验权限。

| 路径 | 状态与执行位置 | 关键约束 |
| --- | --- | --- |
| 项目内个人对话 | `core/team_projects.py` 绑定本机工作目录和会话，客户端按问题筛选资料目录、共享成果和近期讨论 | 个人提问和历史不提交给团队协作接口。模型请求另受企业数据安全与审计策略约束 |
| 共享对话 | `web/platform/server/team_spaces.py` 按对话分配消息序号。提问人的客户端根据共享内容生成并发布回答 | 仅发起人可重试本人的 `@Cowork` 问题。操作标识由原问题 ID 生成，服务端用唯一的 `reply_to` 限制每个问题只发布一条 AI 回答 |
| 项目文件 | `core/team_resources.py` 根据 `asset_id` 和 `revision_id` 获取指定版本，核对 SHA-256 后搜索或分段读取 | 共享消息的 `assets` 记录版本与可选页码。文件移入回收站后停止读取原文，已发布的消息保留 |
| 共享成果与能力 | `content_type` 区分成果、做法、Skill 和 MCP。工作台应用沿用 `cowork.shared.v1` 的 `app` 类别和版本化附件 | 成员[核对并保存应用](user-guide.md#分享和接收工作台应用)后才写入本机。项目共享的 Skill 只含正文，MCP 只含 HTTP 服务地址 |

共享回答只开放 `team_resource`，不挂载个人会话的工具集。检索关联知识库时核对当前成员的 WeKnora 连接与项目关联。列出或调用共享 MCP 工具前，需提问人逐次确认，再校验共享配置版本。请求不使用个人 MCP 凭据。

项目角色和知识库授权的关系见[员工指南](enterprise/employee-guide.md#关联-weknora-知识库)。数据库变更与升级顺序见[部署指南](enterprise/deployment.md#迁移范围与保留内容)。

---

## 构建与发布

### 开发与 Windows 构建

准备 Python 虚拟环境与随包运行时后，安装前端及离线编辑器依赖即可启动开发桌面：

```powershell
npm --prefix desktop ci
npm --prefix web/editors ci
node desktop/node_modules/electron/install.js
.\.venv\Scripts\python.exe scripts/run_desktop.py
# 前端无改动时可加 --no-build 快速启动；可用 --data-dir 指定隔离测试数据目录
```

> **开发与打包关键约束**：
> - Electron 的 npm 依赖包与二进制运行时分离，`npm ci` 后必须执行 `node desktop/node_modules/electron/install.js` 完成摘要校验安装。
> - Electron 启动后端服务时通过 `COWORK_ELECTRON_EXE` 传入自身路径，`run_node_code` 仅对目标子进程局部设置 `ELECTRON_RUN_AS_NODE=1` 复用宿主 Node.js 运行时，不污染 Python、Bash 或桌面主进程环境。
> - 随包 Python 环境（`python_env`）通过 `requirements-data-analysis.txt` 锁定完整科学计算、绘图、Notebook 与 Office/PDF 处理依赖。BrowserSkill 固定为 `0.5.0`，升级时须同步 `core/browser_skill_component.py`、`resources/browser_skill/bundle.json`、`scripts/fetch_runtimes.ps1`、`deepseek-cowork.spec` 与 `scripts/package_release.py` 五处的版本号及 SHA-256。

在 Windows 构建机生成正式发行包的完整命令：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\fetch_runtimes.ps1
$env:COWORK_PYTHON = (Resolve-Path .venv/Scripts/python.exe).Path
# 若默认输出目录有程序正在运行，可先指定新输出目录：$env:COWORK_PACKAGE_OUT_DIR = (Join-Path (Get-Location) 'dist/desktop-release')
npm --prefix desktop run package:win
```

Windows 打包脚本在独立目录运行 `scripts/package_dsh.py`，按依赖锁全新安装并启动探测。运行包只收录模块、桥接清单和依赖锁。原生会话、配置及凭据目录与构建输入隔离。安装后用冻结服务验证离线首次启用和宿主工具调用。

[发行包测试](../test/test_dsh_native.py) 通过真实桌面服务创建工作台，使用本机模拟模型顺序执行 Cowork → DSH → Cowork。逐轮检查重复提交、上一轮可见消息、所选文件、未保存草稿隔离、用量与请求快照。两个引擎还各执行一次定时任务和手动常用任务，校验选中技能、调度历史和重复提交回执。

```powershell
.\.venv\Scripts\python.exe -X utf8 -m unittest discover -s test -p test_desktop_service.py -v
npm --prefix desktop test
npm --prefix desktop run build
$env:COWORK_TEST_DESKTOP_SERVICE = (Resolve-Path "desktop/out/DeepSeek Cowork-win32-x64/resources/service/cowork-service.exe").Path
.\.venv\Scripts\python.exe -X utf8 -m unittest discover -s test -p test_desktop_service.py -v
.\.venv\Scripts\python.exe -X utf8 -B -m unittest discover -s test -p test_dsh_native.py -v
Remove-Item Env:COWORK_TEST_DESKTOP_SERVICE
```

### 1. 确定性打包审计、更新清单与安装器事务

#### Windows x64 发行文件

版本以 `core/app_version.py` 的 `APP_VERSION` 为准。升版同步更新 `desktop/package.json`、`desktop/package-lock.json` 的根版本、现行文档和[发布记录](releases/index.md)，保留历次版本说明。打包时从 `docs/releases/版本号.md` 读取本次说明写入清单的 `notes`。

| 产物 | 用途 |
| --- | --- |
| `cowork-desktop-v版本号-windows-x64.zip` | 含 Python、离线编辑器、DSH 和首次准备工具。用于新安装、旧版迁移、修复及企业后台导入 |
| `cowork-desktop-update-v版本号-windows-x64.zip` | 5.5.1 之后各版本生成一份，供已安装 5.5.1 或更高版本的用户升级。由更新器读取，无需解压 |
| `latest-desktop-windows-x64-v2.json` | 同一版本的发现与校验清单。记录平台、版本、发布说明以及每种包的文件名、字节数和 SHA-256。5.5.1 只列完整包 |

`desktop/scripts/package.mjs` 构建前端、离线编辑器、启动器和冻结 Python 服务。随后 `scripts/package_release.py` 验证科学计算、图表和文档导入，核对运行时摘要、许可证、空白配置和 Windows 路径长度。打包完成后在隔离目录还原并逐文件校验，成功后先放置 ZIP，最后替换清单。

#### 生成下一版

1. **保留上一正式版本的标准完整包**。后续构建默认在输出目录中寻找比目标版本低的最高版本。换机器或切换输出目录时，在运行上面的构建命令前用 `$env:COWORK_PREVIOUS_FULL` 指向上一正式版的标准完整 ZIP。不要把未发布候选包混入该目录。缺少基准时构建会停止。
2. **核对两种包**。在空目录验证首次启动，再用已安装的 5.5.1 和上一版本分别试装同一份增量包。确认更新后的版本、程序文件、DSH 启用和企业归属。完整包以 500 MB 为优化目标，小修复和常规更新分别以 2 MB、10 MB 为参考值。实际大小受累计变更和运行时替换影响，按清单字节数计量。
3. **分发同一构建**。GitHub 使用 `v版本号` 标签，上传本次清单和它列出的全部 ZIP。公共源把文件放在 `/updates/desktop-windows-x64/`，最后将清单发布为 `latest-v2.json`。旧版清单不能指向新格式。5.5.0 及更早版本按[手册](user-guide.md#检查安装更新与失败恢复)迁移。
4. **企业分发**。按[管理员指南](enterprise/admin-guide.md#客户端分发)只导入标准完整 ZIP 和新版清单。后台从同一个索引提取增量所需的数据组，追加同一份连接和品牌快照，按企业成品重新计算两份摘要。5.5.1 只生成完整包。离线交付配套企业清单，发布、推荐和撤下以记录为单位。

#### 还原与更新原理

- `scripts/desktop_blocks.py` 通过内容分块、去重和分组压缩生成 ZIP。外层目录固定为 `Cowork`，保留可直接启动的 `deepseek-cowork.exe`。启动器持有安装锁，调用 `scripts/desktop_first_run.py` 构建的独立工具。在同盘暂存目录还原原始文件和内置 DSH ZIP，逐项核对后写入 `desktop-files.json`。首次准备期间需为解压缓存和安装目录同时预留空间，建议在解压 ZIP 后再留出至少 4 GB。异常中断可从相同版本重试。
- `web/platform/server/desktop_bundle.py` 是打包、首次准备、客户端和企业后台共用的格式实现。每一版只复用 5.5.1 以来各版本在同一路径都有的数据块。曾被修改、删除或恢复的文件会带上无法从所有版本取得的内容。增量包跳过内置 DSH 归档和对应元数据，保留用户环境。适配层与其他程序文件照常更新。
- 普通版从公共源或 GitHub 的独立 v2 清单中选择包。公共源网络不可达时按原有重试策略改用 GitHub，已选包的版本、大小和摘要保持不变。增量校验失败保留当前安装，用户可以明确选择完整包。企业客户端根据 `enterprise_connection.json` 锁定企业源，以 `package_schema=2` 查询推荐版本，安装前再次确认。企业后台部署包仍由 `scripts/package_enterprise.py` 独立构建。

- **增量准备与独立安装器回滚状态机**：
  1. `core/desktop_update_payload.py` 对比目标清单与本机文件，只在暂存区重建、核验有差异的文件。删除范围取自上次安装清单。重启后核验已准备的更新，原文件缺失时可用完整包修复。
  2. 用户点击“重启并更新”后，宿主生成安装事务 ID，保存全部草稿与恢复副本，关闭新任务入口并启动独立安装器窗口。宿主每 `250 ms` 轮询握手，**最多等待 30 秒确认更新窗口就绪**后才退出旧版（超时或用户取消则安全终止准备进程并恢复旧版使用；更新期间重复启动应用会直接唤回已有更新窗口）。
  3. 握手成功后写入持久 `commit` 并退出主程序；安装器等待主进程完全释放文件（最长 45 秒，全程使用 Windows 扩展路径与独占访问检查），完成备份与原子替换后拉起新版本，通过单实例锁回传校验新窗口与后端服务版本一致后自动清理备份并退出。若新版未能就绪，自动回滚旧版并将诊断原因写入更新页；启动时若发现损坏或属于另一份安装的活动索引，原位改名留证而不阻塞当前恢复，无法自动恢复时保留可见恢复窗口供用户重试或手动确认重装结束旧事务。

### 2. 历史兼容与退役资源边界

历史数据库记录、用户配置与已生成文件按原存储边界长期兼容可读，但不再激活已下线的旧执行链路：

- **模型原生生图停用**：`LLMFactory` 统一关闭聊天主模型的原生 `image_generation` 附加工具（不改写用户已保存的旧配置文件，视觉看图输入与历史图片消息回放正常保留）；图片与视频生成统一由可选的 `multimedia` 技能通过标准工具调用独立配置的服务完成。
- **内置技能归一与退役组件**：旧 `document-reader` 由内置 `documents` 取代；旧 `favorites-manager` 在运行配置中自动归一为 `task-automation`，原常用任务与计划无缝保留。早期专属 PPT 助手模式、内置 Frontend Slides / Huashu Design / Guizang PPT 以及旧语音转文字技能均已下线（打包审计拒绝残留旧资源，打开历史 PPT 助手会话时提示后续按普通对话处理）。

### Mac 与统信原生构建

Apple Silicon macOS 与统信 UOS V25（`x86_64`）复用全部业务核心与前文[平台适配边界](#平台适配边界)，其 Electron 原生打包、签名公证与系统级安装流程须在对应真实硬件与目标操作系统上构建和验收（容器测试或 Windows 下跳过的 POSIX 用例不能替代目标机实测）。实机验收须逐项覆盖：首次启动、离线富文本/表格编辑器、中文输入法、明暗与自定义主题、系统密钥环加解密、并发文件保存锁、POSIX 终端启停清理、LibreOffice 页面预览、后台长任务以及覆盖升级后的数据完整保留。

### 3. 开发与测试验证

在本地运行自动化测试前，先将临时目录与应用数据目录指向仓库 `.tmp/` 下的隔离空间（符合仓库卫生规范，且绝不触碰本机日常使用的真实聊天库与凭据）：

```powershell
# 首次测试按需安装 pytest：.\.venv\Scripts\python.exe -m pip install pytest
$taskRoot = Join-Path (Get-Location) '.tmp/local-tests'
New-Item -ItemType Directory -Force -Path "$taskRoot/temp", "$taskRoot/appdata", "$taskRoot/localappdata" | Out-Null
$env:TEMP = "$taskRoot/temp"
$env:TMP = "$taskRoot/temp"
$env:APPDATA = "$taskRoot/appdata"
$env:LOCALAPPDATA = "$taskRoot/localappdata"
$env:PYTHONDONTWRITEBYTECODE = '1'
$env:PYTHONUTF8 = '1'
$env:COWORK_EXTERNAL_BACKGROUND_SERVICES = '0'
$env:COWORK_QA_ROOT = $taskRoot
```

按改动影响面运行对应测试集：

| 验证领域 | 测试入口 |
| --- | --- |
| **文档版本、链接、配图与源码路径** | `scripts/check_docs.py`、`test/test_documentation.py` |
| **执行引擎、会话交接与插件** | `test/test_execution_engines.py`、`test/test_dsh_native.py`，运行条件见[引擎与插件](#执行引擎与原生插件) |
| **工具连接、常用文本和任务填写项** | `test/test_desktop_management.py`、`test/test_app_variables.py`、`desktop/tests/expert-method.test.mjs`、`desktop/tests/navigation.test.mjs` |
| **回答草稿、创造模式与应用后台** | `test/test_desktop_reviews.py`、`test/test_desktop_studio.py`、`test/test_desktop_app_backend.py` |
| **会话运行、账本与子任务可靠性** | `test/test_desktop_service.py`、`test/test_desktop_reconnect.py`、`test/test_runtime_tasks.py`、`test/test_runtime_ledger.py`、`test/test_subagent_reliable_runtime.py` |
| **草稿恢复、宿主状态与 UI 插件** | `test/test_desktop_upgrade.py`、`desktop/tests/drafts.test.mjs`、`desktop/tests/runtime.test.mjs`、`desktop/tests/host.test.mjs`、`desktop/tests/plugins.test.mjs`、`desktop/tests/plugin-page.test.mjs` |
| **工作区文件、差异、阅读器与网页** | `test/test_desktop_workbench.py`、`test/test_document_render.py`、`test/test_document_review.py`、`desktop/tests/files.test.mjs`、`desktop/tests/turn-files.test.mjs`、`desktop/tests/pdf-reader.test.mjs`、`desktop/tests/editor-bridge.test.mjs`、`desktop/tests/browser.test.mjs` |
| **图片、Mermaid 与多媒体任务** | `desktop/tests/attachments.test.mjs`、`desktop/tests/mermaid.test.mjs`、`desktop/tests/media-preview.test.mjs`、`test/test_multimedia.py` |
| **模型协议、工具注册与 Skill 系统** | `test/test_desktop_management.py`、`test/test_tool_registry.py`、`test/test_skill_system_v2.py`、`test/test_skill_catalog.py` |
| **电脑操作、授权与接管** | `test/test_computer_use.py`，Windows 实机验证见[电脑操作](#电脑操作) |
| **打包审计与更新回滚事务** | `test/test_package_release.py`、`test/test_package_default_config.py`、`test/test_packaging_runtime.py`、`test/test_update_coordinator.py`、`test/test_updater.py` |
| **企业管理平台、客户端与部署** | `test/test_enterprise_platform.py`、`test/test_enterprise_capability_packages.py`、`test/test_enterprise_deployment.py`、`test/test_enterprise_client.py` |
| **团队项目、资料版本与知识库** | `test/test_team_space_client.py`、`test/test_team_spaces.py`、`test/test_knowledge_library.py` |
| **跨平台底层适配** | `test/test_cross_platform.py`、`test/test_platform_integration.py` |

完成文档或版本号更新后，检查现行文档版本、仓库内的链接和标题、图片引用及空白格式。打包测试使用最小样例核对更新清单中的版本和[发布说明](releases/index.md)全文。

```powershell
.\.venv\Scripts\python.exe -X utf8 -B scripts/check_docs.py --skip-protected-diff
.\.venv\Scripts\python.exe -X utf8 -B -m pytest -q -p no:cacheprovider test/test_documentation.py test/test_package_release.py
git diff --check
```

评估运行核心与 SQLite 账本在多会话并发及慢速 UI 消费场景下的吞吐与延迟基线时，可执行确定性本地压测（测试数据自动隔离在 `.tmp/benchmark_runtime/`）：

```powershell
.\.venv\Scripts\python.exe -X utf8 -B scripts/benchmark_runtime.py --sessions 1 --children --slow-ui-ms 5
.\.venv\Scripts\python.exe -X utf8 -B scripts/benchmark_runtime.py --sessions 8 --children --slow-ui-ms 5
.\.venv\Scripts\python.exe -X utf8 -B scripts/benchmark_runtime.py --sessions 32 --children --slow-ui-ms 5
```
