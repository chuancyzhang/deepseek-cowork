const {app, BrowserWindow} = require('electron');
const {monitorDiagnosticStreams} = require('../electron/diagnostic-streams.cjs');

app.setPath('userData', process.env.COWORK_APP_DATA_DIR);
// Fail the test without showing Electron's uncaught-exception dialog.
process.on('uncaughtException', error => {
  process.stdout.write('UNCAUGHT ' + error.code + '\n', () => app.exit(2));
});
const timeout = setTimeout(() => app.exit(3), 15000);
app.whenReady().then(async () => {
  const win = new BrowserWindow({show: false});
  await win.loadURL('data:text/html,<title>still alive</title>');
  monitorDiagnosticStreams(async name => {
    const title = await win.webContents.executeJavaScript('document.title');
    clearTimeout(timeout);
    process.stdout.write(name + ' disconnected ' + title + '\n', () => app.exit(0));
  });
  win.webContents.on('console-message', ({message}) => {
    if (message === 'pipe-test') console.warn(message);
  });
  await win.webContents.executeJavaScript("console.warn('pipe-test')");
});
