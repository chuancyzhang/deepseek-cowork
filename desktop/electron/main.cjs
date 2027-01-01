const { app, BrowserWindow, ipcMain, dialog, shell, Menu, protocol, Tray, nativeImage, nativeTheme, net, clipboard, Notification } = require('electron');
const { TaskNotifications } = require('./task-notifications.cjs');
const path = require('node:path');
const fs = require('node:fs/promises');
const { pathToFileURL } = require('node:url');
const {monitorDiagnosticStreams} = require('./diagnostic-streams.cjs');
monitorDiagnosticStreams(stream => {
  // Do not report a failed diagnostic write back to the same pipe.
  void fs.mkdir(path.join(dataDir, 'logs'), {recursive: true})
    .then(() => fs.appendFile(path.join(dataDir, 'logs', 'desktop-main.log'),
      new Date().toISOString() + ' diagnostic_pipe_closed stream=' + stream + ' code=EPIPE\n'))
    .catch(() => {});
});
const {defaults:defaultBrand,readBrand} = require('./branding.cjs');
let brand = defaultBrand;
let brandRead = 0;
const { Backend } = require('./backend.cjs');
const {applicationMenu} = require('./application-menu.cjs');
const { PluginHost } = require('./plugins.cjs');
const { CreationPreview, refreshSdk } = require('./creation-preview.cjs');
const { BrowserHost } = require('./browser.cjs');
const { DshClient } = require('./dsh-client.cjs');
const dshClient = new DshClient();
const { FileHost } = require('./files.cjs');
const fileHost = new FileHost({releaseNative: lease => backend.call('file.release_native', {lease})});
const { resolveDataDirectory } = require('./data-path.cjs');
const {prepareInstall,commitInstall,startupRequest,UpdateStartup,sameDirectory} = require('./updates.cjs');
protocol.registerSchemesAsPrivileged([{ scheme: 'cowork-local', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } }, require('./plugins.cjs').PLUGIN_SCHEME, { scheme: 'cowork-editor', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
const visualizationPages = new Map();
const {SnippetHost} = require('./snippets.cjs');
const snippetHost = new SnippetHost({diagnostic:(event,details)=>{
  void fs.mkdir(path.join(dataDir,'logs'),{recursive:true})
    .then(()=>fs.appendFile(path.join(dataDir,'logs','desktop-preview.log'),`${new Date().toISOString()} ${event} ${JSON.stringify(details)}\n`))
    .catch(error=>console.error('preview_diagnostic_write_failed',error.message));
}});
function servePlugin(plugin) {
  return { ...plugin, html: undefined, url: plugin.entry ? `cowork-plugin://${plugin.hash}/${plugin.entry}` : undefined };
}

app.setName('DeepSeek Cowork');
const root = app.isPackaged ? process.resourcesPath : path.resolve(__dirname, '../..');
const dataDir = resolveDataDirectory({ explicit: process.env.COWORK_APP_DATA_DIR,
  packaged: app.isPackaged, executable: app.getPath('exe'), repository: root, appData: app.getPath('appData') });
app.setPath('userData', path.join(dataDir, 'desktop-browser'));
const entry = pathToFileURL(path.join(__dirname, '../dist/index.html')).href;
const allowed = new Set(['app.bootstrap', 'conversation.create', 'conversation.list', 'conversation.get', 'conversation.questions', 'conversation.usage', 'conversation.rename', 'conversation.promote_sidebar',
  'conversation.archive', 'conversation.send', 'conversation.stop', 'conversation.steer', 'input.imported', 'view.save', 'view.layout', 'view.get', 'interaction.respond',
  'settings.get', 'settings.save_model', 'settings.select_model', 'settings.permission', 'settings.theme', 'settings.context', 'workspace.list', 'workspace.changes', 'workspace.diff', 'workspace.file_history',
  'workspace.create', 'workspace.attach', 'workspace.attach_data', 'workspace.read_pasted_text', 'file.open', 'file.save', 'skills.list', 'workbench.result']);
for (const method of ['project.list', 'project.save', 'project.edit', 'project.archive', 'project.restore', 'conversation.search',
  'sidebar.create_group', 'sidebar.rename_group', 'sidebar.delete_group', 'sidebar.reorder_group',
  'sidebar.move', 'sidebar.move_many', 'sidebar.pin_project',
  'conversation.pin', 'conversation.restore', 'conversation.delete', 'conversation.preferences', 'conversation.export',
  'conversation.links', 'conversation.copy', 'conversation.side_context', 'conversation.reference', 'conversation.branch', 'conversation.side_open', 'conversation.side_list', 'conversation.end_supervision', 'conversation.location', 'conversation.scope_list', 'conversation.move_to_project', 'history.prepare', 'history.edit', 'history.delete', 'history.undo',
  'agent.list', 'agent.get', 'agent.send', 'agent.stop', 'agent.resume', 'conversation.receipt', 'conversation.workspace']) allowed.add(method);
for (const method of require('./management-methods.cjs')) allowed.add(method);
allowed.add('task.inspect');
allowed.add('task.output');
allowed.add('updates.abort_install');
allowed.add('task.context');
for (const method of ['file.render', 'file.render_result', 'file.renderers', 'file.review_records', 'file.review_batch', 'file.review_image', 'file.install_renderer']) allowed.add(method);
for (const method of ['reviews.create', 'reviews.list', 'reviews.get', 'reviews.update', 'reviews.generate', 'reviews.open', 'reviews.save', 'reviews.rebase']) allowed.add(method);
allowed.add('host.recovery.get'); allowed.add('host.recovery.save');
for (const method of ['home.get', 'home.propose', 'home.apply', 'studio.versions', 'studio.trial', 'studio.extract', 'studio.plan', 'studio.table', 'studio.get', 'studio.set', 'studio.origin', 'studio.simplify', 'studio.compare']) allowed.add(method);
for (const method of ['modes.list', 'modes.enable', 'creation.candidate']) allowed.add(method);
allowed.add('visualization.get'); allowed.add('visualization.state');
for (const method of ['workbench.list', 'workbench.profiles', 'workbench.open', 'workbench.close', 'workbench.control', 'workbench.read', 'workbench.input', 'workbench.reply', 'workbench.resize', 'workbench.activate', 'file.save_copy']) allowed.add(method);
let window, backend, plugins, tray, browserHost, creationPreview, quitting = false, quitPending = false, uiReady = false;
function notificationWindowState() {
  if (quitting || quitPending || !window || window.isDestroyed()) return 'unavailable';
  return !window.isVisible() || window.isMinimized() || !window.isFocused() ? 'background' : 'foreground';
}
function reportNotificationFailure(stage, details) {
  const directory = path.join(dataDir, 'logs');
  const record = {time:new Date().toISOString(), stage, ...details};
  void fs.mkdir(directory, {recursive:true})
    .then(() => fs.appendFile(path.join(directory, 'task-notifications.log'), JSON.stringify(record) + '\n'))
    .catch(error => console.error('task_notification_log_failed', record, error.message));
}
const taskNotifications = new TaskNotifications({
  windowState: notificationWindowState,
  reportFailure: reportNotificationFailure,
  create: options => {
    if (process.platform !== 'win32') return null;
    if (!Notification.isSupported()) throw new Error('Windows 原生通知不可用。');
    return new Notification({...options, icon:path.join(root, app.isPackaged ? 'logo.ico' : 'images/logo.ico')});
  },
  open: task => {
    if (notificationWindowState() === 'unavailable') return;
    if (window.isMinimized()) window.restore();
    window.show(); window.focus();
    publish({event:'task_notification_open', data:task});
  },
  changed: unread => publish({event:'task_unread', data:unread}),
});
let filePreviewGeneration = 0;
function releaseFilePreviews() {
  filePreviewGeneration++;
  fileHost.releaseTransient();
}
let eventQueue = [], batch;
const startup = new UpdateStartup({installDir: app.isPackaged ? path.dirname(app.getPath('exe')) : root,
  version:app.getVersion(), call:(...args)=>backend.call(...args), diagnostic:(event,details)=>{
    void fs.mkdir(path.join(dataDir,'logs'),{recursive:true})
      .then(()=>fs.appendFile(path.join(dataDir,'logs','update.log'),`${new Date().toISOString()} ${event} ${JSON.stringify(details)}\n`))
      .catch(error=>console.error('update_diagnostic_write_failed',error.message));
  }});
const initialStartupRequest = startupRequest(process.env, startup.installDir);
startup.accept(initialStartupRequest);
let installPending = false;
function trayImage() {
  const url = nativeTheme.shouldUseDarkColorsForSystemIntegratedUI ? brand.dark : brand.light;
  return url ? nativeImage.createFromDataURL(url) : path.join(root, app.isPackaged ? 'logo.ico' : 'images/logo.ico');
}
function showMainWindow() { window?.restore(); window?.show(); window?.focus(); }
function refreshTray() {
  if (!tray || tray.isDestroyed()) return;
  tray.setImage(trayImage());
  tray.setToolTip(brand.name);
  tray.setContextMenu(Menu.buildFromTemplate([
    {label:'打开 '+brand.name, click:showMainWindow}, {type:'separator'},
    {label:'退出应用', click:()=>{showMainWindow();void requestExit();}}
  ]));
}
async function loadBrand() {
  const sequence = ++brandRead;
  const snapshot = await readBrand(app.isPackaged ? path.dirname(process.resourcesPath) : (process.env.COWORK_DESKTOP_INSTALL_DIR || root), dataDir);
  if (sequence === brandRead) brand = snapshot;
}
function publish(event) {
  if (event.event === 'branding_changed') {
    void loadBrand().then(()=>{refreshTray();window?.setTitle(brand.name);publish({event:'branding_applied',data:brand});});
    return;
  }
  if (event.event === 'browser_host') { void browserHost?.handle(event.data); return; }
  if (event.event === 'creation_preview_request') {
    void creationPreview.handle(event).catch(error => console.warn('creation_preview_transport_failed', {conversation_id:event.conversation_id,run_id:event.run_id,message:error.message}));
    return;
  }
  if (event.event === 'creation_preview_cancelled') { creationPreview.cancel(event.data.id); return; }
  eventQueue.push(event);
  if (!batch) batch = setTimeout(() => {
    const events = eventQueue; eventQueue = []; batch = null;
    if (window && !window.isDestroyed()) window.webContents.send('cowork:events', events);
  }, 24);
}
async function quit({serviceStopped=false}={}) {
  if (quitting || quitPending) return;
  quitPending = true;
  try {
    if (serviceStopped) await backend.waitStopped();
    else await backend.stop();
    await plugins?.apps.closeTransfers();
    dshClient.close(); backend.detach(); quitting = true; tray?.destroy(); app.quit();
  } finally { quitPending = false; }
}
async function requestExit() {
  window?.show();
  if (uiReady) { publish({event:'close_requested'}); return; }
  try { await quit(); }
  catch(error) { await dialog.showMessageBox(window,{type:'error',title:'尚未完成退出',message:error.message,detail:'应用保持打开，已有数据仍保留。'}); }
}
async function createWindow() {
  window = new BrowserWindow({ width: 1400, height: 930, minWidth: 850, minHeight: 620,
    backgroundColor: '#fafafa', title: brand.name, show: false, autoHideMenuBar:true,
    ...(process.platform === 'win32' ? {titleBarStyle:'hidden', titleBarOverlay:{color:'#fafafa',symbolColor:'#303030',height:40}} : {}),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false } });
  if (app.isPackaged && process.platform === 'win32') {
    const launcher = path.join(startup.installDir,'deepseek-cowork.exe');
    window.setAppDetails({appId:'DeepSeek.Cowork', relaunchCommand:'"'+launcher+'"',
      relaunchDisplayName:'DeepSeek Cowork',appIconPath:launcher});
  }
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.setMenuBarVisibility(false);
  snippetHost.attach(window.webContents);
  window.webContents.on('console-message', details => {
    if (!['conversation_state ', 'workbench_render_failed ', 'message_projection_unplaced ', 'native_preview_started ', 'native_preview_ready ', 'native_preview_failed ', 'native_preview_layout ', 'native_preview_warning '].some(prefix=>details.message?.startsWith(prefix))) return;
    // Persist explicit renderer diagnostics only, never general page console output.
    void fs.mkdir(path.join(dataDir, 'logs'), {recursive:true})
      .then(() => fs.appendFile(path.join(dataDir, 'logs', 'desktop-renderer.log'), `${new Date().toISOString()} ${details.message}\n`))
      .catch(error => console.error('renderer_diagnostic_write_failed', error.message));
  });
  window.on('page-title-updated', event => event.preventDefault());
  window.webContents.on('context-menu', (_event, params) => {
    if (!params.isEditable && !params.selectionText && params.mediaType !== 'image') return;
    const flags = params.editFlags;
    const actions = params.isEditable ? [
      {label:'撤销', role:'undo', enabled:flags.canUndo},
      {label:'重做', role:'redo', enabled:flags.canRedo},
      {type:'separator'},
      {label:'剪切', role:'cut', enabled:flags.canCut},
      {label:'复制', role:'copy', enabled:flags.canCopy},
      {label:'粘贴', role:'paste', enabled:flags.canPaste},
      {type:'separator'},
      {label:'全选', role:'selectAll', enabled:flags.canSelectAll},
    ] : params.selectionText ? [{label:'复制', role:'copy', enabled:flags.canCopy}] : [];
    if (params.mediaType === 'image') {
      if (actions.length) actions.push({type:'separator'});
      actions.push({label:'复制图片', enabled:params.hasImageContents,
        click:() => window.webContents.copyImageAt(params.x, params.y)});
    }
    Menu.buildFromTemplate(actions).popup({window, frame:params.frame || undefined});
  });
  window.webContents.on('did-start-loading', () => { uiReady = false; startup.ready = false; });
  window.on('focus', () => taskNotifications.readVisible());
  window.webContents.on('did-start-navigation', details => {
    if (details.isMainFrame && !details.isSameDocument) { releaseFilePreviews(); taskNotifications.view(''); }
  });
  window.webContents.on('render-process-gone', releaseFilePreviews);
  window.webContents.on('will-navigate', (event, url) => { if (url !== entry) event.preventDefault(); });
  window.webContents.on('will-frame-navigate', event => {
    const current = event.frame?.url;
    if (current && ['cowork-plugin:', 'cowork-editor:'].includes(new URL(current).protocol)
        && !event.url.startsWith(new URL(current).protocol+'//'+new URL(current).host+'/')) {
      event.preventDefault();
    }
  });
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  window.once('ready-to-show', () => window.show());
  window.on('close', event => {
    if (quitting) return;
    event.preventDefault();
    window.hide();
    window.webContents.send('cowork:events', [{ event: 'window_hidden' }]);
  });
  await window.loadURL(entry);
}
const packagedRuntime = process.platform === 'win32' && app.isPackaged && path.basename(process.execPath).toLowerCase() === 'cowork-app.exe';
const windowsAppId = 'DeepSeek.Cowork';
if (packagedRuntime) {
  app.setAppUserModelId(windowsAppId);
  app.setToastActivatorCLSID('{D62CF08A-094B-47A2-9501-9EBD0D492D9B}');
}
async function registerNotificationShortcut() {
  // The ZIP distribution has no installer to register its Start menu identity.
  const folder = path.join(app.getPath('appData'), 'Microsoft/Windows/Start Menu/Programs/DeepSeek Cowork');
  const shortcut = path.join(folder, 'DeepSeek Cowork.lnk');
  const launcher = path.join(startup.installDir, 'deepseek-cowork.exe');
  await fs.access(launcher);
  await fs.mkdir(folder, {recursive:true});
  let existing;
  try { await fs.access(shortcut); existing = shell.readShortcutLink(shortcut); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const clsid = app.toastActivatorCLSID;
  if (existing?.target === launcher && existing.appUserModelId === windowsAppId &&
      existing.toastActivatorClsid?.toLowerCase() === clsid.toLowerCase()) return;
  if (!shell.writeShortcutLink(shortcut, existing ? 'update' : 'create',
    {target:launcher, icon:launcher, iconIndex:0, appUserModelId:windowsAppId, toastActivatorClsid:clsid})) {
    throw new Error('Windows 通知快捷方式写入失败。');
  }
}
function forwardUpdateLaunch() {
  if (!packagedRuntime) return false;
  const active = path.join(startup.installDir,'.cowork-update','active.json');
  const disk = require('node:fs');
  const interrupted = process.env.COWORK_INTERRUPTED_UPDATE;
  delete process.env.COWORK_INTERRUPTED_UPDATE;
  if (!disk.existsSync(active)) return false;
  if (interrupted) {
    try {
      const index = JSON.parse(disk.readFileSync(active,'utf8').replace(/^\uFEFF/,''));
      if (interrupted === index.id) return false;
    } catch (error) { console.error('update_interrupted_launch_failed', error.message); }
  }
  if (initialStartupRequest && startup.pending.has(initialStartupRequest.id)) {
    try {
      const read = file => JSON.parse(disk.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
      const index = read(active);
      const directory = path.join(dataDir,'updates','desktop','transactions',index.id);
      if (index.id === initialStartupRequest.id && sameDirectory(index.root,directory)
          && path.basename(initialStartupRequest.receipt).toLowerCase() === 'opened.json'
          && sameDirectory(path.dirname(initialStartupRequest.receipt),directory)
          && ['installed','installed_not_opened','rolled_back','failed'].includes(read(path.join(directory,'transaction.json')).phase)) return false;
    } catch (error) { console.error('update_relaunch_check_failed',error.message); }
  }
  const child = require('node:child_process').spawn(path.join(startup.installDir,'deepseek-cowork.exe'),[],
    {detached:true,stdio:'ignore',windowsHide:true});
  child.on('error',error=>console.error('update_launcher_failed',error)); child.unref();
  return true;
}
if (forwardUpdateLaunch() || !app.requestSingleInstanceLock({update:initialStartupRequest})) app.quit();
else {
  app.on('second-instance', (_event,_argv,_cwd,data) => {
    if (window) { window.restore(); window.show(); window.focus(); }
    startup.accept(data?.update);
    void startup.flush().catch(error=>publish({event:'service_error',error:error.message}));
  });
  app.whenReady().then(async () => {
    if (packagedRuntime) await registerNotificationShortcut().catch(error => reportNotificationFailure('registration', {reason:error.message}));
    protocol.handle('cowork-local', request => fileHost.response(request, net.fetch));
    protocol.handle('cowork-editor', async request => {
      const url = new URL(request.url);
      const filename = decodeURIComponent(url.pathname.slice(1));
      if (url.host !== 'builtin' || !/^[a-zA-Z0-9_.-]+$/.test(filename)) return new Response('Not found', { status: 404 });
      const response = await net.fetch(pathToFileURL(path.join(root, 'web/editors/dist', filename)).href);
      const headers = new Headers(response.headers);
      // HTML editing retains its existing linked styles/images and srcdoc canvas.
      // Office readers and the other built-ins remain entirely offline.
      const linked = filename === 'html.html' ? ' cowork-local: https:' : '';
      headers.set('Content-Security-Policy', `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'${linked}; img-src 'self' data: blob:${linked}; font-src 'self' data: blob:${linked}; media-src data: blob:; connect-src 'self' cowork-local:; worker-src 'self' data: blob:; frame-src ${filename === 'html.html' ? "'self' about:" : "'none'"}; object-src 'none'; base-uri 'none'; form-action 'none'`);
      headers.set('X-Content-Type-Options', 'nosniff');
      return new Response(response.body, {status:response.status, headers});
    });
    protocol.handle('cowork-plugin', request => {
      const url = new URL(request.url);
      if (url.hostname.startsWith('snippet-')) return snippetHost.response(url);
      if (url.host === 'visualization') {
        const html = visualizationPages.get(url.pathname.slice(1));
        return new Response(html || 'Not found', {status:html ? 200:404,headers:{'Content-Type':'text/html; charset=utf-8'}});
      }
      const asset = plugins?.asset(url.host, decodeURIComponent(url.pathname.slice(1)), url.searchParams.has('design-pick'));
      return new Response(asset?.body || 'Plugin resource not available', {status:asset ? 200:404,
        headers:{'Content-Type':asset?.type || 'text/plain','Access-Control-Allow-Origin':'*','X-Content-Type-Options':'nosniff'}});
    });
    const menuFailure = error => {
      console.error('application_menu_failed', error.message);
      publish({event:'navigation_error',error:error.message});
    };
    Menu.setApplicationMenu(Menu.buildFromTemplate(applicationMenu({
      command: command => publish({event:'navigation_command',data:{command}}),
      exit: () => void requestExit(),
      logs: () => void shell.openPath(path.join(dataDir,'logs')).then(error => {if(error)throw Error(error);}).catch(menuFailure),
      guide: () => void shell.openExternal('https://github.com/chuancyzhang/deepseek-cowork/blob/main/docs/user-guide.md').catch(menuFailure),
      recover: () => publish({event:'plugins_recover_requested'}),
      reload: () => publish({event:'reload_requested'}),
    })));
    plugins = new PluginHost(dataDir, path.join(__dirname, '../plugins/writing'));
    try { backend = new Backend({ root, dataDir, resources: app.isPackaged ? process.resourcesPath : null, publish }); }
    catch (error) { await dialog.showMessageBox({ type: 'error', message: error.message }); quitting = true; app.quit(); return; }
    backend.ready.catch(error => publish({ event: 'service_error', error: error.message }));
    creationPreview = new CreationPreview({entry,plugins,call:(...args)=>backend.call(...args),publish});
    browserHost = new BrowserHost({ root, backend, getWindow: () => window, diagnostic: (event, details) => {
      void fs.mkdir(path.join(dataDir, 'logs'), {recursive:true})
        .then(() => fs.appendFile(path.join(dataDir, 'logs', 'desktop-browser.log'), `${new Date().toISOString()} ${event} ${JSON.stringify(details)}\n`))
        .catch(error => console.error('browser_diagnostic_write_failed', error.message));
    } });
    await loadBrand();
    tray = new Tray(trayImage());
    refreshTray();
    nativeTheme.on('updated', refreshTray);
    ipcMain.on('cowork:initial-brand',event=>{
      event.returnValue = event.sender === window?.webContents && event.senderFrame === window.webContents.mainFrame && event.senderFrame.url === entry ? brand : defaultBrand;
    });
    tray.on('double-click', showMainWindow);

    ipcMain.handle('cowork:call', async (event, method, params = {}) => {
      if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame || event.senderFrame.url !== entry) throw new Error('无效的界面连接。');
      if (typeof method !== 'string' || typeof params !== 'object' || params === null) throw new Error('无效请求。');
      if (method === 'task.notify') return taskNotifications.receive(params);
      if (method === 'task.notification_resolved') return taskNotifications.resolved(params);
      if (method === 'task.visible_chat') {
        taskNotifications.view(params.conversationId);
        publish({event:'task_unread', data:taskNotifications.snapshot()});
        return;
      }
      if (method === 'media.preview') {
        const generation = filePreviewGeneration;
        const file = await backend.call(method, params);
        if (generation !== filePreviewGeneration) throw new Error('页面已重新载入，请重新打开预览。');
        return file.missing ? file : fileHost.register(file, true);
      }
      if (method === 'media.release_preview' || method === 'file.release_preview') return fileHost.release(params.url);
      if (['file.open', 'file.review_image', 'reviews.open'].includes(method)) {
        const generation = filePreviewGeneration, transient = Boolean(params.transient);
        const file = await backend.call(method, params);
        if ((transient || file.payload.native_snapshot) && generation !== filePreviewGeneration) {
          if(file.payload.native_lease)await backend.call('file.release_native',{lease:file.payload.native_lease});
          throw new Error('页面已重新载入，请重新打开预览。');
        }
        return fileHost.register(file, transient);
      }
      if (['file.save_copy', 'workspace.create', 'file.render_result', 'file.preview'].includes(method)) return fileHost.register(await backend.call(method, params));
      if (method === 'team.read_result' || method === 'library.read_result' || (['library.read', 'library.edit_open'].includes(method) && params.source === 'local')) {
        const generation = filePreviewGeneration;
        const file = await backend.call(method, params);
        if (file.payload?.native_snapshot && generation !== filePreviewGeneration) {
          await backend.call('file.release_native', {lease:file.payload.native_lease});
          throw new Error('页面已重新载入，请重新打开预览。');
        }
        return fileHost.register(file, method !== 'library.edit_open');
      }
      if (method === 'project.open_folder') {
        const folder = await backend.call('project.folder', params);
        try {
          const failure = await shell.openPath(folder.path);
          if (failure) throw new Error(failure);
          console.info('project_folder_opened');
          return {opened: true};
        } catch {
          console.warn('project_folder_open_failed');
          throw new Error('无法打开项目目录，请确认该文件夹可访问后重试。');
        }
      }
      if (method === 'library.open_folder' && params.source === 'local') {
        const item = await backend.call('library.folder', params);
        const failure = await shell.openPath(item.path);
        if (failure) throw new Error(failure);
        return {opened:true};
      }
      if (method === 'library.external' && params.source === 'local') {
        const item = await backend.call('library.reference', params);
        const failure = await shell.openPath(item.path);
        if (failure) throw new Error(failure);
        return {opened:true};
      }
      if (method === 'library.reveal' && params.source === 'local') {
        const item = await backend.call('library.locate', params);
        shell.showItemInFolder(item.path);
        return {revealed: true};
      }
      if (method === 'file.external') {
        const file = await backend.call('file.describe', params);
        return shell.openPath(file.path);
      }
      if (method === 'file.reveal') { const file = await backend.call('file.describe', params); shell.showItemInFolder(file.path); return { revealed: true }; }
      if (method === 'file.describe') return backend.call(method, params);
      if (method === 'file.preview_draft') return fileHost.draft(params.url, params.text);
      if (method === 'visualization.get') {
        const value = await backend.call(method, params);
        visualizationPages.set(value.token, value.html);
        return {...value, html: undefined, url: `cowork-plugin://visualization/${value.token}`};
      }
      if (method === 'visualization.release') { visualizationPages.delete(params.token); return {released:true}; }
      if (method === 'snippet.create') return snippetHost.create(event.sender,params);
      if (method === 'snippet.start') return snippetHost.start(event.sender,params.token);
      if (method === 'snippet.event') return snippetHost.event(event.sender,params);
      if (method === 'snippet.release') return snippetHost.release(event.sender,params.token);
      if (method === 'app.bootstrap' && initialStartupRequest && /^[0-9a-f]{32}$/.test(initialStartupRequest.id)) {
        const state = await backend.call(method,params);
        const directory = path.join(dataDir,'updates','desktop','transactions',initialStartupRequest.id);
        if (path.resolve(initialStartupRequest.receipt || '').toLowerCase() === path.join(directory,'opened.json').toLowerCase()) {
          try {
            const record = JSON.parse(await fs.readFile(path.join(directory,'commit.json'),'utf8'));
            if (record.id === initialStartupRequest.id) state.update_conversation = record.conversation_id;
          } catch (error) { console.error('update_view_restore_failed',error.message); }
        }
        return state;
      }
      if (method==='creation.candidate'&&params.prepare_sdk) {
        const {workspace,path:candidate}=await backend.call(method,params);
        await refreshSdk(workspace);
        return {path:candidate};
      }
      if (method === 'settings.action' && params.page === 'engine' && params.action === 'engine.plugins') {
        await dshClient.open(window, await backend.call('engine.client', {}));
        return {};
      }
      if (method === 'settings.action' && ['engine.update', 'engine.rollback', 'engine.import'].includes(params.action) && dshClient.window) {
        throw new Error('请先关闭 DSH 插件窗口。');
      }
      if (allowed.has(method)) return backend.call(method, params);
      if (['browser.open', 'browser.navigate', 'browser.close', 'browser.command'].includes(method)) return backend.call(method, params);
      if (method === 'browser.surface') return browserHost.show(params);
      if (method === 'clipboard.read') return clipboard.readText();
      if (method === 'clipboard.write') { await clipboard.writeText(String(params.text || '')); return { ok: true }; }
      if (method === 'dialog.choose') {
        const filters = params.kind === 'skill' ? [{ name: '技能包', extensions: ['zip'] }]
          : params.kind === 'board' ? [{ name: '表格', extensions: ['csv','tsv','xlsx'] }]
          : params.kind === 'theme' ? [{ name: '主题', extensions: ['cowork-theme', 'json'] }] : [];
        const result = await dialog.showOpenDialog(window, { title: params.kind === 'folder' ? '选择要上传的文件夹' : '选择文件',
          filters, properties: params.kind === 'folder' ? ['openDirectory'] : params.kind === 'files' ? ['openFile','multiSelections'] : ['openFile'] });
        return params.kind === 'files' ? (result.canceled ? [] : result.filePaths) : result.canceled ? null : result.filePaths[0];
      }
      if (method === 'dialog.save') {
        const result = await dialog.showSaveDialog(window, { title: '保存文件', defaultPath: path.basename(String(params.name || '导出文件')) });
        return result.canceled ? null : result.filePath;
      }
      if (method === 'dialog.workspace') {
        const defaultPath = typeof params.default_path === 'string' && path.isAbsolute(params.default_path) ? params.default_path : undefined;
        if (params.multiple) {
          const result = await dialog.showOpenDialog(window, {title:'添加工作区文件夹', defaultPath, properties:['openDirectory', 'multiSelections']});
          return result.canceled ? [] : result.filePaths;
        }
        const result = await dialog.showOpenDialog(window, { title: '选择工作目录', defaultPath, properties: ['openDirectory', 'createDirectory'] });
        return result.canceled ? null : result.filePaths[0];
      }
      if (method === 'dialog.attach') {
        const result = await dialog.showOpenDialog(window, { title: '添加资料', properties: ['openFile', 'multiSelections'] });
        return result.canceled ? [] : backend.call('workspace.attach', { ...params, paths: result.filePaths });
      }
      if (method === 'dialog.import_settings') {
        const result = await dialog.showOpenDialog(window, { title: '导入旧版模型设置', defaultPath: path.join(app.getPath('appData'), 'DeepSeekCowork', 'config.json'), filters: [{ name: '配置文件', extensions: ['json'] }], properties: ['openFile'] });
        return result.canceled ? null : backend.call('settings.import', { path: result.filePaths[0] });
      }
      if (method.startsWith('plugins.')) await backend.ready;
      if (method === 'plugins.list') return plugins.list();
      if (method === 'plugins.inventory') return {...await plugins.inventory(), modes:await backend.call('modes.list',{})};
      if (method === 'plugins.apps_transfer') return plugins.apps.transfer(params);
      if (method === 'plugins.apps_receive') return servePlugin(await plugins.apps.receive(params));
      if (method === 'plugins.apps_release') return plugins.apps.release(params.token);
      if (method === 'plugins.apps_discover') return plugins.apps.discover();
      if (method === 'plugins.apps_preview') return servePlugin(await plugins.apps.preview(params));
      if (method === 'plugins.apps_save') return plugins.apps.save(params);
      if (method === 'plugins.app_backend') return plugins.apps.backend(params,(...args)=>backend.call(...args));
      if (method === 'plugins.apps_change') {
        if(params.action==='delete')await backend.call('backend.forget',{app:params.id});
        return plugins.apps.change(params);
      }
      if (method === 'creation.prepare') {
        const editing=params.app_id && params.new_design===true;
        let appName;
        if(editing){
          const state=await plugins.state(),app=state.apps.find(item=>item.id===params.app_id);
          if(!app||app.versions[0].hash!==params.app_hash)throw Error('应用已变更，请重新打开设计。');
          if(params.project_path||params.design_project){
            if(!params.project_path||!state.projectLinks?.[params.design_project]?.includes(app.id))
              throw Error('应用已不在这个项目中，请重新关联。');
          }
          appName=app.name;
        }
        const session = await backend.call('creation.open', {...params,app_name:appName});
        if (editing) {
          await plugins.apps.seed(params.app_id,params.app_hash,session.workspace);
          await plugins.apps.change({action:'design',id:params.app_id,hash:params.app_hash,designId:session.conversation_id,project:params.design_project});
        }
        const reference = path.join(session.workspace, 'reference');
        await fs.mkdir(reference, {recursive:true});
        // Seed SDK references without overwriting edited examples or candidates.
        await fs.cp(path.join(__dirname,'../sdk'), path.join(reference,'sdk'), {recursive:true,force:false,errorOnExist:false});
        await fs.cp(path.join(__dirname,'../examples/workbench'), path.join(reference,'workbench'), {recursive:true,force:false,errorOnExist:false});
        console.info('creation_prepared', {conversation_id:session.conversation_id});
        return session;
      }
      if (method === 'creation.preview_state') return creationPreview.state(params.conversation_id);
      if (method === 'creation.check') return creationPreview.check(params.conversation_id, params.hash, params.button, params.text);
      if (method === 'creation.preview_use') return servePlugin(creationPreview.use(params.conversation_id,params.hash));
      if (method === 'creation.preview_clear') return creationPreview.clear(params.conversation_id,params.hash);
      if (method === 'creation.preview') {
        const candidate = await backend.call('creation.candidate',params);
        await creationPreview.run(params.conversation_id,candidate.path,undefined,new AbortController().signal);
        return creationPreview.state(params.conversation_id);
      }
      if (method === 'plugins.load') return servePlugin(await plugins.load(params.id));
      if (method === 'plugins.preview') {
        const result = await dialog.showOpenDialog(window, { title: '选择插件源代码文件夹', properties: ['openDirectory'] });
        return result.canceled ? null : servePlugin(await plugins.preview(result.filePaths[0]));
      }
      if (method === 'plugins.install') return plugins.install(params.token);
      if (method === 'plugins.stage') return servePlugin(await plugins.stage(params.token));
      if (method === 'plugins.discard') { plugins.discard(params.token); return {discarded:true}; }
      if (method === 'plugins.rollback_preview') return servePlugin(await plugins.rollbackPreview(params.id));
      if (method === 'plugins.enable_preview') return servePlugin(await plugins.enablePreview(params.id));
      if (method === 'plugins.recover') return plugins.recover(params);
      if (method === 'plugins.disable') return plugins.disable(params.id);
      if (method === 'plugins.rollback') return plugins.rollback(params.id);
      if (method === 'plugins.export') {
        const result = await dialog.showOpenDialog(window, { title: '将可编辑插件源码保存到工作目录', properties: ['openDirectory', 'createDirectory'] });
        return result.canceled ? null : plugins.export(params.id, result.filePaths[0]);
      }
      if (method === 'app.quit') { await quit(); return { accepted: true }; }
      if (method === 'app.ui_ready') { uiReady = true; return {ready:true}; }
      if (method === 'app.startup_status') return backend.startupState;
      if (method === 'app.reload') { window.webContents.reload(); return { accepted: true }; }
      if (method === 'app.menu_state') {
        Menu.getApplicationMenu().getMenuItemById('export-chat').enabled = Boolean(params.canExport);
        return {accepted:true};
      }
      if (method === 'app.menu') {
        if (!['file','edit','view','help'].includes(params.menu)) throw Error('菜单不存在。');
        const submenu = Menu.getApplicationMenu().getMenuItemById(params.menu).submenu;
        const zoom = window.webContents.getZoomFactor();
        const bounds = window.getContentBounds();
        const x = Math.max(0,Math.min(bounds.width,Math.round(Number(params.x || 0)*zoom)));
        const y = Math.max(0,Math.min(bounds.height,Math.round(Number(params.y || 0)*zoom)));
        return new Promise(resolve => submenu.popup({window,x,y,callback:()=>resolve({closed:true})}));
      }
      if (method === 'app.export_conversation') {
        const value = await backend.call('conversation.export', {conversation_id:params.conversation_id});
        const target = await dialog.showSaveDialog(window,{title:'导出当前聊天',defaultPath:value.name,filters:[{name:'聊天记录',extensions:['txt']}]});
        if (target.canceled) return {cancelled:true};
        await fs.writeFile(target.filePath,value.text,'utf8');
        console.info('conversation_exported',{conversation_id:params.conversation_id});
        return {saved:true};
      }
      if (method === 'app.titlebar') {
        if (process.platform === 'win32' && /^#[0-9a-f]{6}$/i.test(params.background) && /^#[0-9a-f]{6}$/i.test(params.foreground)) window.setTitleBarOverlay({color:params.background,symbolColor:params.foreground,height:40});
        return {accepted:true};
      }
      if (method === 'app.reconnect') {
        // A bootstrap RPC can fail while the authenticated transport is healthy.
        if (!backend.initialized || !backend.socket?.writable) backend.ready = backend.start();
        await backend.ready;
        await startup.flush();
        publish({event:'service_reconnected'});
        return {connected:true};
      }
      if (method === 'app.ready') {
        startup.ready=true;
        void backend.ready.then(ready => {
          if (ready.deferred_skills) return backend.call('skills.preload');
        }).catch(error => console.warn('skill_preload_request_failed', error.message));
        const result=await startup.flush();
        if (!result.acknowledged) return backend.call('updates.acknowledge',{host_version:app.getVersion()});
        return result;
      }
      if (method === 'app.install_update') {
        if (installPending) throw new Error('正在准备安装，请稍候。');
        installPending=true;
        try { return await prepareInstall(backend,process.pid); }
        finally { installPending=false; }
      }
      if (method === 'app.commit_update') {
        try { return await commitInstall(backend,params,dataDir,quit); }
        catch (error) { window?.show(); window?.focus(); throw error; }
      }
      if (method === 'app.logs') return shell.openPath(path.join(dataDir, 'logs'));
      if (method === 'system.open_path') {
        const base = await fs.realpath(dataDir), target = await fs.realpath(String(params.path || ''));
        const relative = path.relative(base, target);
        if (relative.startsWith('..') || path.isAbsolute(relative) || !(await fs.stat(target)).isDirectory()) throw new Error('只能打开应用的数据目录。');
        const error = await shell.openPath(target);
        if (error) throw new Error(error);
        return { opened: true };
      }
      if (method === 'external.open') {
        const url = new URL(params.url);
        if (!['https:', 'http:'].includes(url.protocol)) throw new Error('链接协议不受支持。');
        return shell.openExternal(url.href);
      }
      throw new Error('不支持的桌面操作。');
    });
    await createWindow();
  });
}
app.on('before-quit', event => { if (!quitting && backend) { event.preventDefault(); void requestExit(); } });
app.on('window-all-closed', () => { if (quitting) app.quit(); });
