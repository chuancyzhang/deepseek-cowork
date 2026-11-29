# 上游来源

- 项目：https://github.com/WecomTeam/wecom-unified
- 固定提交：`cae8a5befac67d96bfe573b1675c5faab474758e`
- 许可证：MIT，见 `LICENSE`
- CLI：`@wecom/cli-win32-x64@1.3.4`，由 Cowork 固定版本并随安装包提供
- 核对日期：2026-11-29

同步官方 Skill、业务参考、模板与辅助脚本。Cowork 保留原生 CLI 工具和能力中心授权，显式固定 `tool_refs` 主执行面；build_docx 使用 Cowork 当前工作区及随包 python-docx。PPT 渲染和表格重算的上游辅助脚本仍需要 LibreOffice，不影响 CLI 与 Word 生成。
