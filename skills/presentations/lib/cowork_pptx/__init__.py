"""Small authoring helpers. All coordinates use python-pptx lengths (EMU)."""


def set_east_asian_font(run, name):
    from pptx.oxml.xmlchemy import OxmlElement

    props = run._r.get_or_add_rPr()
    ea = props.find("{http://schemas.openxmlformats.org/drawingml/2006/main}ea")
    if ea is None:
        ea = OxmlElement("a:ea")
        props.insert_element_before(ea, "a:cs", "a:sym", "a:hlinkClick", "a:hlinkMouseOver", "a:rtl", "a:extLst")
    ea.set("typeface", name)


def add_connector(slide, start, end, *, arrow_end=True, color="19395D", width_pt=1.0):
    from pptx.dml.color import RGBColor
    from pptx.enum.shapes import MSO_CONNECTOR
    from pptx.oxml.xmlchemy import OxmlElement
    from pptx.util import Pt

    shape = slide.shapes.add_connector(MSO_CONNECTOR.STRAIGHT, *start, *end)
    shape.line.width = Pt(width_pt)
    shape.line.color.rgb = RGBColor.from_string(color)
    if arrow_end:
        arrow = OxmlElement("a:tailEnd")
        arrow.set("type", "triangle")
        shape._element.spPr.get_or_add_ln().append(arrow)
    return shape


def fit_image(slide, image_path, left, top, width, height, mode="contain"):
    from os import PathLike, fspath

    if mode not in ("contain", "cover"):
        raise ValueError("mode must be contain or cover")
    source = fspath(image_path) if isinstance(image_path, PathLike) else image_path
    pic = slide.shapes.add_picture(source, left, top, width, height)
    w, h = pic.image.size
    ratio = (w * height) / (h * width)
    if mode == "contain":
        if ratio > 1:
            pic.height = round(height / ratio)
            pic.top = top + (height - pic.height) // 2
        else:
            pic.width = round(width * ratio)
            pic.left = left + (width - pic.width) // 2
    elif ratio > 1:
        pic.crop_left = pic.crop_right = (1 - 1 / ratio) / 2
    else:
        pic.crop_top = pic.crop_bottom = (1 - ratio) / 2
    return pic
