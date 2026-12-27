// DSH Client modules share their Host's release and a private in-memory browser
// partition. The Host credential is only attached in main, never to the UI IPC.
const { BrowserWindow, session } = require('electron');
const { randomUUID } = require('node:crypto');

class DshClient {
  async open(parent, connection) {
    const {url, secret} = connection;
    const target = new URL(url);
    if (target.hostname !== '127.0.0.1' || target.protocol !== 'http:' || !target.port ||
        target.username || target.password || !/^[A-Za-z0-9_-]{43}$/.test(secret)) {
      throw new Error('DSH 本地客户端连接无效。');
    }
    if (this.window && !this.window.isDestroyed() && this.origin === target.origin) {
      this.window.show();
      this.window.focus();
      return;
    }
    this.close();
    const isolated = session.fromPartition('dsh-' + randomUUID());
    const origins = new Set([target.origin, 'ws://' + target.host]);
    isolated.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    isolated.webRequest.onBeforeSendHeaders((details, done) => {
      const headers = details.requestHeaders;
      if (origins.has(new URL(details.url).origin)) {
        headers.Cookie = 'dsh-desktop-session=' + secret;
      }
      done({requestHeaders: headers});
    });
    const client = new BrowserWindow({
      parent, width: 1140, height: 800, minWidth: 780, minHeight: 560, show: false,
      title: 'DeepSeek Harness · 插件', autoHideMenuBar: true,
      webPreferences: {session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false},
    });
    this.window = client;
    this.origin = target.origin;
    client.webContents.setWindowOpenHandler(() => ({action: 'deny'}));
    const guard = (event, url) => { if (new URL(url).origin !== target.origin) event.preventDefault(); };
    client.webContents.on('will-navigate', guard);
    client.webContents.on('will-redirect', guard);
    client.on('closed', () => {
      isolated.webRequest.onBeforeSendHeaders(null);
      isolated.setPermissionRequestHandler(null);
      if (this.window === client) this.window = undefined;
    });
    try {
      await client.loadURL(target.href);
      const ready = await client.webContents.executeJavaScript(`
        new Promise(resolve => {
          const finish = () => {
            if (document.documentElement.dataset.coworkSurface !== 'plugins' || !document.querySelector('[data-global-panel]')) return;
            observer.disconnect(); clearTimeout(timer); resolve(true);
          };
          const timer = setTimeout(() => {observer.disconnect(); resolve(false);}, 30000);
          const observer = new MutationObserver(finish);
          observer.observe(document.documentElement, {childList: true, subtree: true, attributes:true, attributeFilter:['data-cowork-surface','data-global-panel']});
          finish();
        })
      `);
      if (!ready) throw new Error('DSH 原生插件管理器未就绪，请检查版本与插件配置。');
      if (!client.isDestroyed()) client.show();
    } catch (error) {
      if (!client.isDestroyed()) client.destroy();
      throw error;
    }
  }

  close() {
    if (this.window && !this.window.isDestroyed()) this.window.destroy();
  }
}

module.exports = { DshClient };
