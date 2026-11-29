import { createUniver, LocaleType, mergeLocales, LifecycleStages } from "@univerjs/presets";
import { UniverSheetsCorePreset } from "@univerjs/preset-sheets-core";
import zhCN from "@univerjs/preset-sheets-core/locales/zh-CN";
import "@univerjs/preset-sheets-core/lib/index.css";

let bridge = null;
let sessionId = "";
let univer = null;
let univerAPI = null;
let workbook = null;
let commandListener = null;
let suppressDirty = true;
let cleanSnapshot = "";
let dirtyCheckScheduled = false;
let readOnly = false;
let loadListener = null;
let previewSnapshot = null, findQuery = '', findHits = [], findIndex = 0;

function errorText(error) {
  return error instanceof Error ? error.message : String(error);
}

function reportError(error) {
  if (bridge) bridge.reportError(errorText(error));
}

function sheetEditorStylesReady() {
  try {
    const stylesheet = document.getElementById("sheet-editor-styles");
    return Boolean(stylesheet && stylesheet.sheet && stylesheet.sheet.cssRules.length);
  } catch (_error) {
    return false;
  }
}

function dispose() {
  loadListener?.dispose(); loadListener = null;
  previewSnapshot = null; findQuery = ''; findHits = []; findIndex = 0;
  suppressDirty = true;
  cleanSnapshot = "";
  dirtyCheckScheduled = false;
  if (commandListener && commandListener.dispose) commandListener.dispose();
  commandListener = null;
  if (workbook && workbook.dispose) workbook.dispose();
  workbook = null;
  if (univer && univer.dispose) univer.dispose();
  univer = null;
  univerAPI = null;
  document.getElementById("sheet-root").replaceChildren();
}

function serializedWorkbook() {
  if (!workbook) throw new Error("表格模型尚未加载完成。");
  return JSON.stringify(workbook.save());
}

function scheduleDirtyCheck() {
  if (suppressDirty || dirtyCheckScheduled || !bridge || !workbook) return;
  dirtyCheckScheduled = true;
  queueMicrotask(() => {
    dirtyCheckScheduled = false;
    if (!suppressDirty && bridge && workbook) {
      bridge.setDirty(sessionId, serializedWorkbook() !== cleanSnapshot);
    }
  });
}

function trackWorkbookMutation(command) {
  // Univer type 2 is MUTATION: persisted model data changed. Selection,
  // focus, scrolling, and other view-only operations must not mark dirty.
  if (command && command.type === 2) scheduleDirtyCheck();
}

function markClean() {
  cleanSnapshot = serializedWorkbook();
  if (bridge) bridge.setDirty(sessionId, false);
}

function loadWorkbook(snapshot) {
  try {
    const created = createUniver({
      locale: LocaleType.ZH_CN,
      locales: { [LocaleType.ZH_CN]: mergeLocales(zhCN) },
      presets: [
        UniverSheetsCorePreset({
          container: "sheet-root",
          header: !readOnly,
          toolbar: !readOnly,
          footer: true,
          disableForceStringAlert: true,
          disableForceStringMark: true
        })
      ]
    });
    univer = created.univer;
    univerAPI = created.univerAPI;
    suppressDirty = true;
    workbook = univerAPI.createWorkbook(snapshot);
    if (snapshot.coworkActiveSheet && workbook.getSheetBySheetId(snapshot.coworkActiveSheet)) {
      workbook.setActiveSheet(workbook.getSheetBySheetId(snapshot.coworkActiveSheet));
    }
    if (readOnly) workbook.setEditable(false);
    commandListener = univerAPI.addEvent(
      univerAPI.Event.CommandExecuted,
      trackWorkbookMutation
    );
    const currentWorkbook = workbook;
    const ready = () => {
      if (workbook !== currentWorkbook) return;
      cleanSnapshot = serializedWorkbook();
      suppressDirty = false;
      bridge.setDirty(sessionId, false);
      bridge.editorLoaded(sessionId);
    };
    if (readOnly) {
      const rendered = () => {
        if (univerAPI.getCurrentLifecycleStage() < LifecycleStages.Rendered) return;
        loadListener?.dispose(); loadListener = null;
        // Finish lifecycle subscribers before enabling commands. A pending
        // preview iframe is hidden and cannot supply animation frames yet.
        window.setTimeout(ready, 0);
      };
      loadListener = univerAPI.addEvent(univerAPI.Event.LifeCycleChanged, rendered);
      rendered();
    } else window.setTimeout(ready, 0);
  } catch (error) {
    reportError(error);
  }
}

function requestSave() {
  if (readOnly) return;
  try {
    if (!workbook) throw new Error("表格模型尚未加载完成。");
    bridge.payload(sessionId, "sheet", workbook.save());
  } catch (error) {
    reportError(error);
  }
}

function setTheme(theme) {
  for (const [key, value] of Object.entries(theme || {})) {
    document.documentElement.style.setProperty(`--cowork-${key}`, value);
  }
}

window.coworkEditor = {
  setReadOnly(value) { readOnly = !!value; },
  getViewState() {
    if (!workbook) return {};
    const data = workbook.save();
    const sheet = workbook.getActiveSheet();
    return { session:sessionId, activeSheet: sheet?.getSheetId(), sheets: Object.fromEntries(
      Object.entries(data.sheets || {}).map(([id, value]) => [id, {scrollTop:value.scrollTop, scrollLeft:value.scrollLeft, zoomRatio:value.zoomRatio}])) };
  },
  load(id, value) {
    dispose();
    sessionId = id;
    previewSnapshot = value;
    return loadWorkbook(value);
  },
  requestSave,
  markClean,
  command(value) {
    if (value.type !== 'find' || !readOnly || !workbook) return;
    const query = String(value.query || '').toLocaleLowerCase();
    if (query !== findQuery) {
      findQuery = query; findHits = []; findIndex = 0;
      if (query) for (const [id, sheet] of Object.entries(previewSnapshot.sheets || {})) {
        if (sheet.hidden) continue;
        for (const [row, cells] of Object.entries(sheet.cellData || {})) for (const [column, cell] of Object.entries(cells)) {
          if (String(cell.v ?? cell.p?.body?.dataStream ?? '').toLocaleLowerCase().includes(query)) findHits.push({id,row:Number(row),column:Number(column)});
        }
      }
    }
    if (findHits.length) {
      findIndex = (findIndex + (value.step || 0) + findHits.length) % findHits.length;
      const match = findHits[findIndex], sheet = workbook.getSheetBySheetId(match.id);
      workbook.setActiveSheet(sheet); sheet.getRange(match.row,match.column,1,1).activate(); sheet.scrollToCell(match.row,match.column);
    }
    bridge.previewState(sessionId,{matches:findHits.length,hit:findHits.length?findIndex+1:0});
  },
  dispose,
  setTheme
};

window.connectDesktopBridge("deliverableEditorBridge", nativeBridge => {
  bridge = nativeBridge;
  if (!sheetEditorStylesReady()) {
    bridge.reportError("表格编辑器样式资源加载失败，请修复安装后重试。");
    return;
  }
  bridge.ready("sheet");
});

document.addEventListener('keydown',event=>{
  if(readOnly&&(event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='f'){
    event.preventDefault();event.stopImmediatePropagation();bridge.previewFind(sessionId);
  }
},true);
