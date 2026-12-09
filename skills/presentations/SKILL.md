---
name: presentations
description: Author and edit local PowerPoint slides, including editable reconstructions and template-based decks.
description_cn: 创建、编辑和套用模板制作可编辑 PPTX，并检查逐页内容与版式。
type: builtin
source_type: builtin
default_enabled: true
metadata:
  author: deepseek-cowork team
  version: "1.1"
allowed-tools: [document_read, document_render, document_copy, run_python_code, run_skill_script, view_image, review_draft]
---

# 演示文稿

用户只问内容时用 document_read 读取回答。制作或修改时按要求交付本地可编辑 .pptx，明确指定 HTML 时遵循该交付格式。信息足够直接做，不强制选模板或审批大纲。

## 选择制作方式

按任务用 text_file_read 读取 References 中相应的指南，使用列出的实际路径。

- 有参考截图并要求照图制作时，先看图并读 reference-rebuild.md。保留原图比例、层级、配色和连线，逐块重建可编辑文字与形状。仅借鉴风格时按新内容组织。
- 套用 PPTX 模板或修改原稿时，先用 document_copy 创建任务副本，读 template-editing.md，保留非目标页面。任务副本不等于系统写入隔离。
- 新建或重排页面时读 authoring.md。用 run_python_code、随包 python-pptx 和可选的 cowork_pptx 辅助方法制作。遵守指定页数、顺序、尺寸和主题。无参考默认 16:9，不给单页任务加封面。

文字、表格、形状、连接线及支持的图表保持原生可编辑。图片保持比例，标识使用原素材。数据沿用 data-analysis 核验结果，来源放在相关页或备注，影响判断的限制留在页面。

## 核对并交付

1. 新建或实质性修改后，用 run_skill_script(skill_name="presentations", script_name="validate_pptx", args=["--input","成品.pptx"]) 重新打开并检查。按实际要求追加 "--expected-slides","1"、"--require-editable"、"--require-text","指定原文" 或 "--size-mm","宽","高"。`--require-text` 只检查页面正文，演讲者备注用 document_read 核对。路径相对当前工作区。读 stdout 中的页数、对象统计与问题。只改少量文字时重新打开核对即可。
2. 参考图还原用 document_render(review=false, pages="1", path=...)，再用 view_image 查看返回的页面图片，与原图逐项对照。只渲染不算看过。其他需要版式检查的任务用 document_render(review=true, constraints=...) 独立审图，优先改动页和复杂页。每批细节最多 4 页，续批沿用同一 renderer 和约束。overview 仅看跨页风格。无需默认重复执行两种审图。
3. 检查中文换行、缺字、遮挡、图例和裁切。有明确问题才修正并复查受影响页，拥挤时优先调整布局。渲染不可用、模型不能看图或预算用完时，保留可打开的文件，说明实际检查范围、失败原因和未完成项。

普通任务只交付最终 PPTX。已有办公稿审阅上下文时使用 review_draft(kind="office", file_path=..., draft_id=...)，沿用已有保存流程。
