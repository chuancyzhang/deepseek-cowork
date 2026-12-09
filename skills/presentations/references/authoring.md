# 原生制作与版式

先确定每页要回答的问题。用比较、图表或流程表达关系，避免每页套用相同卡片。主题介绍直接点题，有数据支持时写结论。固定页边距和对齐线，用字号、字重、留白区分标题、正文和注释。用户参考图优先于默认风格。

## 常用写法

```python
from pptx import Presentation
from pptx.util import Inches, Pt
from pptx.enum.text import MSO_ANCHOR, PP_ALIGN
from cowork_pptx import set_east_asian_font, add_connector, fit_image

deck = Presentation()
deck.slide_width, deck.slide_height = Inches(13+1/3), Inches(7.5)
slide = deck.slides.add_slide(deck.slide_layouts[6])
box = slide.shapes.add_textbox(Inches(.6), Inches(.3), Inches(12), Inches(.7))
frame = box.text_frame
frame.vertical_anchor = MSO_ANCHOR.MIDDLE
p = frame.paragraphs[0]
p.alignment = PP_ALIGN.LEFT
run = p.add_run()
run.text = "业务概览"
run.font.name, run.font.size = "Microsoft YaHei", Pt(28)
set_east_asian_font(run, "Microsoft YaHei")
```

中文显式设置 East Asian 字体，英文使用 run.font.name。保留文字内边距，密集图可减小内边距并按原稿断行。检查实际渲染，不靠字数猜是否放得下。用 deck.save(path) 保存，读取已有主题时优先继承有效字体。

- 坐标用 python-pptx 的 EMU 长度（Inches、Pt）。add_connector(slide, (x1,y1), (x2,y2), arrow_end=True, color="19395D", width_pt=1.0) 创建原生直线，箭头指向终点。折线分段，只有末段加箭头。
- fit_image(slide, path, left, top, width, height, mode="contain") 完整等比居中。允许裁边时用 "cover"。不要裁掉数据、标识和人物主体。
- 先画背景再放文字。用 slide.shapes.add_group_shape(shapes) 组合同一模块相邻对象并命名。组合会移到前景，留意层级。
- 用 slide.shapes.add_table(...).table 创建表格，add_chart 配合 ChartData 创建真实图表。核对类别、单位、轴、标签和图例。复杂图只能用图片时说明可编辑范围。
- 新稿用 slide.notes_slide.notes_text_frame.text 写入来源，保留已有稿件中用户的备注。
