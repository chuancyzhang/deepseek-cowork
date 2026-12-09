"""Shared read-only extraction for the host preview, document reader and CLI."""


def leaf_shapes(shapes):
    for shape in shapes:
        if hasattr(shape, "shapes"):
            yield from leaf_shapes(shape.shapes)
        else:
            yield shape


def _chart_lines(chart):
    if chart.has_title and chart.chart_title.has_text_frame:
        yield chart.chart_title.text_frame.text
    # Read cached values only. Some charts (e.g. scatter) have no category axis.
    labels = {"tx": "系列", "cat": "类别", "val": "数值", "xVal": "X", "yVal": "Y"}
    for series in chart._chartSpace.xpath(".//c:ser"):
        for tag, label in labels.items():
            points = series.xpath(f"./c:{tag}//c:pt/c:v")
            if tag == "tx" and not points:
                points = series.xpath("./c:tx/c:v")
            if points:
                # A blank observation can be absent from the cache. Keep its index explicit.
                values = [(p.getparent().get("idx"), p.text or "") for p in points]
                sparse = any(idx not in (None, str(i)) for i, (idx, _) in enumerate(values))
                yield label + "：" + " | ".join(
                    f"[{idx}] {value}" if sparse else value for idx, value in values
                )


def slide_text(slide, *, include_notes=False):
    lines = []
    for shape in leaf_shapes(slide.shapes):
        if shape.has_table:
            lines.append("[Table]")
            for row in shape.table.rows:
                lines.append("\t".join("" if c.is_spanned else c.text for c in row.cells))
        elif shape.has_chart:
            lines.append("[Chart]")
            lines.extend(_chart_lines(shape.chart))
        elif shape.has_text_frame and shape.text.strip():
            lines.append(shape.text)
    if include_notes and slide.has_notes_slide:
        frame = slide.notes_slide.notes_text_frame
        if frame is not None and frame.text.strip():
            lines.extend(("[Notes]", frame.text))
    return "\n".join(lines)
