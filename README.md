# DeepSeek Cowork

[中文](README_CN.md) | [English](README.md) | [Documentation](docs/README.md) | [User guide](docs/user-guide.md) | [Enterprise overview](docs/enterprise/README.md) | [Technical guide](docs/technical-design.md)

DeepSeek Cowork is a local Windows desktop agent workspace that brings conversations, project files, code and tool execution, specialized skills, and deliverable editing into one window. State your goal, attach source files, follow each step live, and review or edit the resulting files right beside the chat.

This is an independent personal project, unaffiliated with DeepSeek.

Documented version: **5.5.1** · [Version notes](docs/releases/5.5.1.md) · [Release history](docs/releases/index.md)

## Key capabilities

- **Two execution engines**. Cowork is the default. On Windows x64, [switch to DeepSeek Harness (DSH)](docs/user-guide.md#切换执行引擎) in the same conversation to use [native DSH plugins](docs/user-guide.md#导入和管理-dsh-插件). The change takes effect on the next turn. Running and queued tasks keep their original engine.
- **Conversations and multitasking**. Start a standalone chat or connect several local folders to a project. Click the sidebar bell to [see running tasks across projects](docs/user-guide.md#跨项目查看运行任务) and return to any chat to add instructions. Use a [side chat](docs/user-guide.md#让两边的-ai-配合) to review the main task and follow parallel tools and subtasks as they run.
- **File reading, editing, and change tracking**: preview Word and PPT files natively offline without launching Office software (or switch to Print Layout when checking page breaks) alongside PDF reading and AI layout checks, edit spreadsheets, code, HTML, and Markdown in place, inspect wide Excel sheets in region-reading mode, and review either per-turn file changes or live Git working-tree diffs.
- **Data analysis, charts, and media**: run data analysis and Jupyter notebooks with bundled Python libraries, render Mermaid diagrams, interactive Visualize views, and sandboxed HTML/JavaScript previews, and configure dedicated models for image and video generation or video understanding.
- **Knowledge libraries and extensions**. Browse local and WeKnora documents by folder or cover, take notes beside the source, and [draft a summary across files](docs/user-guide.md#用-ai-整理资料). Connect Tencent Docs and Lexiang, [install Skills or add MCP servers](docs/README.md#选择工具或扩展), and choose tools or experts from chat. Automate the built-in browser, Chrome, or Edge.
- **[Computer use](docs/user-guide.md#电脑操作)**. Find and launch apps, fill several fields in the background, and verify results. Preview a window or take control from chat. The skill and system input are off by default. Tested on Windows. Apple Silicon Mac support awaits hardware validation.
- **Schedules and messaging**. Add [fields to fill in at run time](docs/user-guide.md#设置任务填写项) to reusable tasks. Give [scheduled runs](docs/user-guide.md#保存常用任务与定时计划) their own instructions and review results in Run History. Send tasks and receive results through Feishu, DingTalk, WeCom, QQ, or WeChat.
- **Enterprise collaboration**. In a [team project](docs/enterprise/employee-guide.md#共同完成任务), draft privately with shared materials, invite `@Cowork` into a group discussion, and share selected results or workflows. The [enterprise console](docs/enterprise/README.md) manages department access, models, [activation policies for Skills, MCP services and experts](docs/enterprise/admin-guide.md#企业能力与聊天审计), branding, session lifetimes, WeKnora integration through LDAP, and chat request audits.
- **From a reply to a workspace of your own**. Turn a reply into a file, reusable task, or Skill. In [Creation Mode](docs/user-guide.md#创造模式界面主题与插件), describe an app, try the preview, and save it when it works for you. Use it on its own or across projects, with an optional Python backend.

## Get started

1. Extract the full `cowork-desktop-vVERSION-windows-x64.zip` archive to a new folder. Launch `Cowork/deepseek-cowork.exe` and let offline setup finish. For 5.5.0 or earlier, keep the old folder and [migrate portable data](docs/user-guide.md#检查安装更新与失败恢复) before first launch.
2. On first launch, paste your DeepSeek API key and click **Verify and connect**, choose another provider, import settings, or connect to your organization. Enterprise builds start with **Sign in to your organization**. If you skip setup, you can resume it from the chat composer. Upgrades keep your local settings and history.
3. Start a new chat. Pick a project below the composer when working on existing local folders (single or multi-folder), attach your reference files, and describe what you want produced.
4. Follow the execution timeline, add follow-up instructions if needed, and click any generated file to inspect, edit, and save it in the right-hand workspace.

Try the [first task](docs/user-guide.md#开始第一项任务) in the Chinese user guide to compare two proposals in Excel. Continue with [price checks, review, and delivery](docs/README.md#完成一项工作). If you are upgrading, see [where familiar tools and settings moved](docs/user-guide.md#管理技能连接器与专家).

## Run from source

The desktop app combines **Electron + React/TypeScript + Python + SQLite**: Electron hosts the native window and webviews, React renders the workbench and plugin surfaces, Python drives model protocols and tools, and SQLite stores local history. See the [workspace overview](docs/user-guide.md#认识工作台) and [build and release guide](docs/technical-design.md#构建与发布).

Install Python 3.12+ (the Windows release bundles Python 3.14) and Node.js 22.12+ with npm, then run from the repository root:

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

## Build a release

Fetch the pinned bundled runtimes in a Windows build environment, then build the desktop executable and release archive:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\fetch_runtimes.ps1
$env:COWORK_PYTHON = (Resolve-Path .venv/Scripts/python.exe).Path
npm --prefix desktop run package:win
```

Packaging outputs the runnable directory, `cowork-desktop-vVERSION-windows-x64.zip`, and `latest-desktop-windows-x64-v2.json` under `desktop/out/`. Releases after 5.5.1 also produce one cumulative update ZIP. Signing and publishing to [GitHub Releases](https://github.com/chuancyzhang/deepseek-cowork/releases) are separate steps. Apple Silicon macOS and UOS V25 builds require native packaging and verification on target hardware. See [build and release instructions](docs/technical-design.md#构建与发布).

## Design principles

- **Everything is Tool**: executable actions share one tool registration, authorization, execution, and result pipeline; Skills package workflows and references, while experts combine roles with selected capabilities.
- **Design as you work**. Start with a real task, try changes with sample data, and decide which workflows, layouts, and themes to keep. See [the thinking behind Creation Mode](docs/creation-mode.md).
- **Draft privately with your team's knowledge**. Use shared work to get started, try a few versions on your own, and choose what to pass on. See [the thinking behind team projects](docs/team-projects.md).
- **Experience over fine-tuning**: chat history preserves the exact process, long-term memory stores durable facts, experience records proven methods, and Skills turn recurring workflows into reusable assets.

## Documentation

The [documentation hub](docs/README.md) organizes the Chinese guides by task and role.

- [User guide](docs/user-guide.md) · [Reuse and share your work](docs/README.md#把这次的成果留给下次用) · [Updates and troubleshooting](docs/README.md#升级与排查)
- [Employee guide](docs/enterprise/employee-guide.md) · [Administrator guide](docs/enterprise/admin-guide.md) · [Linux deployment](docs/enterprise/deployment.md)
- [Technical guide](docs/technical-design.md) · [UI SDK](desktop/sdk/README.md) · [Development, testing, and releases](docs/README.md#开发与发布)

## License

Apache-2.0
