import { app, BrowserWindow, nativeTheme, shell, dialog } from 'electron';
import { startServer } from '../server/index.js';

let server;
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.whenReady().then(async () => {
    server = await startServer({ port: 0 });
    nativeTheme.themeSource = 'dark';
    const win = new BrowserWindow({ width: 1360, height: 860, minWidth: 420, minHeight: 480, title: 'Verf', autoHideMenuBar: true, backgroundColor: '#191c1d', titleBarStyle: 'hidden', titleBarOverlay: { color: '#191c1d', symbolColor: '#a0a7a5', height: 52 }, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
    const home = new URL(server.url).origin;
    // Ссылки из ответов модели открываются в обычном браузере, а не внутри приложения.
    const outside = (url) => { if (/^https?:\/\//.test(url)) shell.openExternal(url); };
    win.webContents.setWindowOpenHandler(({ url }) => { outside(url); return { action: 'deny' }; });
    win.webContents.on('will-navigate', (e, url) => { if (new URL(url).origin !== home) { e.preventDefault(); outside(url); } });
    win.webContents.on('will-prevent-unload', (e) => {
      if (dialog.showMessageBoxSync(win, { type: 'question', buttons: ['Остаться', 'Закрыть без сохранения'], cancelId: 0, message: 'В редакторе есть несохранённые изменения.' }) === 1) e.preventDefault();
    });
    app.on('second-instance', () => { if (win.isMinimized()) win.restore(); win.focus(); });
    await win.loadURL(server.url);
  }).catch((e) => { dialog.showErrorBox('Verf не запустился', e.message); app.quit(); });
  app.on('window-all-closed', async () => { await server?.close(); app.quit(); });
}
