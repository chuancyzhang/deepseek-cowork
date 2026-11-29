// Reuse the framework-free parsing/rendering layer, without editor UI or React.
import {createDefaultRegistry, createTranslator} from 'ooxml-ui/pptx/dom';
export {loadPresentation, renderSlideStage, disposePptxRenderStage, revokeBlobUrls, buildEmbeddedFontStyles} from 'ooxml-ui/pptx/dom';
export const registry=createDefaultRegistry();
export const translate=createTranslator('zh-CN');
