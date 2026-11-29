# Source

- Official SkillHub publisher: https://skillhub.cn/skills/tencent-adm/tencent-docs
- Snapshot: `tencent-adm/tencent-docs@1.0.42`, verified 2026-11-29.
- Previous Git mirror: https://github.com/zrong/skills/tree/main/tencent-docs (upstream removed this directory).
- License status: no explicit package license was provided in this snapshot.

Cowork preserves upstream reference and template content, replaces setup/mcporter and the shell slide-inspection wrapper with five managed HTTP MCP presets and direct host tool calls, and uses native Python import/OCR/AI-slide helpers. `references/slide_references.md` retains the previous snapshot's `create_slide`/`slide_progress` contract for the compatibility helper; the current primary PPT workflow is JSX + the slide MCP service. The pure local `aipage_pack.js` remains a Node entry.
