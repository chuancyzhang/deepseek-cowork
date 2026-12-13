# Cowork UI SDK 2

文档适用版本：**5.4.5**；界面协议仍为 **SDK 2**。

界面插件组合现有业务能力。执行扩展仍使用 Tool、Skill 或 MCP；界面插件不直接调用模型、访问数据库或维护第二套发送队列。

开发顺序：选择贡献点 → 声明能力 → 调用宿主 SDK → 预览并检查 → 应用。自动试跑细节见[实时预览](live-preview.md)，业务运行与发布边界见[技术文档](../../docs/technical-design.md)。

## 从示例开始

在“能力 → 插件 → 添加本地插件”或“创造模式 → 插件”中选择以下目录，预览后应用：

- [完整工作台](../examples/workbench)：对话选择、输入、发送与停止，复用宿主草稿。
- [任务笔记](../examples/panel)：追加任务面板、替换文本编辑器并注册菜单命令。

示例只使用包内资源，可直接安装。修改后重新选择目录生成新候选，预览和应用固定为同一份内容快照。包内 `client.js` 来自本目录，更新 SDK 时同时更新示例。内置工作台的 React 源码在 [BuiltinWorkbench.tsx](../src/plugins/BuiltinWorkbench.tsx)；其清单是宿主注册描述，不是可单独导出的完整网页。

## 清单与包

```json
{
  "id": "example.focus",
  "name": "专注工作台",
  "version": "2.0.0",
  "hostApi": 2,
  "stateVersion": 1,
  "entry": "index.html",
  "capabilities": ["conversations.read", "drafts.read", "drafts.write", "runs.control"],
  "contributes": [{"id": "main", "kind": "workbench", "target": "main"}]
}
```

`id` 和贡献点 `id` 必须稳定，`stateVersion` 隔离不兼容的插件视图状态；修改状态结构时明确升版。每个贡献点可指定自己的 `entry`，缺省使用包入口。包最多 512 个文件、总计 16 MiB、单文件 4 MiB；拒绝符号链接、路径越界及不允许的资源类型。整个包内容进入版本指纹。

| kind | target | 规则 |
| --- | --- | --- |
| workbench | main | 一个整体布局 |
| page | chat、settings、capabilities、library、favorites、team、plugins | 每个页面一个实现 |
| panel | workspace、files、tasks、browser、terminal | 默认替换；`mode: "append"` 追加 |
| editor | text、html、Office 文件类型或 `*` | 按类型选择，通用实现使用 `*` |
| command | workspace 等命令区域 | 声明全局唯一 `command`、显示 `title` |
| menu | workspace 等菜单区域 | 引用已注册 `command` |
| toolbar | chat | 内置聊天顶部的用量统计按钮，可显示生成速度 |

同一命令 ID 冲突会拒绝安装。清单的能力决定可调用操作以及快照里包含哪些数据。

## 使用 SDK

```js
import {createCowork} from './client.js';
const cowork = createCowork();
await cowork.ready();
const render = snapshot => {
  input.value = snapshot.draft?.text || '';
};
render(await cowork.snapshot());
const unsubscribe = cowork.subscribe(render);
input.addEventListener('input', () => {
  cowork.drafts.change({text: input.value, attachments: []}).catch(showError);
});
send.addEventListener('click', () => cowork.runs.send().catch(showError));
// 销毁时 unsubscribe() 和 cowork.dispose()。
```

`drafts.change` 保留当前宿主输入及本机恢复副本，`drafts.save` 确保该副本写入；两者不向后台同步草稿，不需要处理草稿 revision。新建聊天携带未发送输入，切换已有聊天恢复各自的输入，发送成功后只消费已提交部分。

实际表单应保留输入光标，不用每个快照重设正在输入的 DOM。调用失败显示具体原因，保留输入；不要换用其他后端方法或重新生成提交 ID 自动重发。

完整方法和类型见 [client.d.ts](client.d.ts)，实现见 [client.js](client.js)。

| 领域 | 能力 | 保存与归属 |
| --- | --- | --- |
| conversations、projects、history | conversations.read / conversations.write | 读取、选择、重命名、归档、分支、带版本守卫的历史修订 |
| runs、tasks | runs.control，读取任务需 conversations.read | 发送宿主草稿、停止指定运行、回复交互、查看子任务 |
| drafts | drafts.read / drafts.write | 修改宿主草稿；save 等待本机恢复副本写入；send 共用原发送队列 |
| editors | document.read / document.edit；打开文件需 files.read | 编辑会话属于宿主；change 只改草稿，save 才写入文件 |
| files | files.read / files.write | 限定工作目录与现有文件能力 |
| management | management.read / management.write | `ManagementRead/Write` 明确枚举操作，不接受任意 RPC 名称 |
| navigation、state、commands | navigation | 路由、版本化插件展示状态及已注册命令 |
| theme | theme | 设置 light / dark / system；读取快照中的实际主题 |
| dialogs | dialogs；附件需 files.read | 使用宿主确认、文件与目录选择 |
| desktop | desktop | 宿主管理的网页、终端、控制权、剪贴板和系统定位 |

优先显式传入 `conversationId` 与文件路径，异步操作保持其原始归属。省略时采用贡献点绑定的会话／文件，整体工作台采用当前会话。终端输入还需当前 `control_revision`；插件不能绕过接管与交还规则。

## 实例、预览与切换

插件页面运行在 `sandbox="allow-scripts"` iframe。`cowork-plugin:` 只提供已校验包内资源，允许本地 JS 模块与 CSS；CSP 禁止联网、Node 和任意本机文件。SDK 校验消息来源、能力和实例租约。

预览只读示例快照。候选加载期间不能修改真实业务数据，只有发出 `ready` 且所有目标区域就绪后才能切换。宿主先等待旧实例操作结束，再保存草稿、文件编辑恢复副本及表单恢复状态；失败保留原界面。失效实例的迟到结果不能覆盖当前编辑状态。

切换、重载、退出和更新共用保存协调。恢复副本与正式文件／设置保存边界不同；插件不应把保留恢复副本显示成“文件已保存”。`state.change` 仅更新视图状态，不能存放第二套会话历史、运行状态或发送队列。

停用与恢复内置界面由独立宿主入口提供。恢复上一版只恢复代码，不回滚用户数据。`hostApi: 1` 仅适配内置 `cowork.writing` 的 `document.read/change/save/render`，新插件使用版本 2。

### 完整工作台与「我的应用」

包含 `workbench:main` 的界面可以保存成应用。窗口顶部的返回按钮、位置选择和应用菜单由宿主提供，应用可以自由安排内容区。每个应用都有自己的名称、版本、设计任务和上次使用的聊天。另存为副本时，两份应用可以引用同一份界面文件，各自保存视图状态。请通过 SDK 读取当前会话，不要假定打开应用时会带入原聊天的草稿。

从项目打开应用时，聊天列表和搜索按当前项目归属筛选，新建聊天使用项目目录。明确移入项目的对话保留自己的工作目录。独立打开时只列出本应用的独立聊天。应用调用 `conversations.create` 时归属由宿主决定。应用在不同项目和独立打开时分别保存视图状态。使用 `state.get` 和 `state.change` 读写本次视图，切换范围后重新读取。项目归属用于组织工作，文件访问仍遵循宿主权限。

在团队空间分享应用会打包这个版本清单内的界面文件。请使用虚构示例，把实际业务记录留在用户自己的工作目录。接收方会先看到权限说明和示例预览，主动保存后才能从应用列表打开。

在「能力 → 应用」可以导出可编辑源码、预览历史版本或找回旧版只留下的本地工作台。恢复内置界面会切回聊天首页并保留应用清单。局部面板、编辑器和工具栏继续使用原来的插件管理方式。

## 创造模式与模式插件

“+ → 模式 → 创造模式”由内置 `cowork.creation` 插件提供。宿主创建独立设计会话，把 SDK 和工作台示例放在该会话的 `reference/sdk`、`reference/workbench`。AI 用 `apply_patch` 提交 `interface/` 中的候选，宿主试跑该快照并回传实际画面、操作检查和错误。试跑通过的候选出现在预览区，用户可以应用该快照。设计请求作为该会话的用户任务发送。详见[实时预览与顶部工具栏](live-preview.md)。

内置 `cowork.grilling` 注册运行策略，负责拷问提示、问卷校验及确认执行的状态迁移。`core/mode_plugins.py` 统一提供模式描述和启停目录，插件管理与输入区读取同一目录。启停仅约束新任务，运行实例保留原策略；消息、提交队列、权限和恢复仍由宿主管理。

模式插件是随应用交付的宿主扩展；外部 SDK 2 包继续使用上表中的界面贡献点，不能通过清单注入运行策略。创造模式复用现有 `PluginRegistry` 的快照、就绪检测、保存及安装事务，不另建发送链路。主题候选按设计会话保存，应用使用候选 ID 和 revision 校验；跨会话不能应用或丢弃另一份候选。

## 验证

```powershell
npm --prefix desktop test
npm --prefix desktop run build
```

测试覆盖包快照、整包指纹、命令冲突、停用再启用、候选失败保留状态、迟到异步回调隔离，以及真实 Electron 中的本地模块和 CSS 加载。交付前还需用真实窗口检查输入、未保存文件、主题、小窗口、恢复入口和后台任务连续性。
