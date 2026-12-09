const { app, BrowserWindow, Menu } = require('electron');
app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  const w = new BrowserWindow({ width: 1280, height: 720, backgroundColor: '#000',
    webPreferences: { nodeIntegration: true, contextIsolation: false } });
  w.loadFile('game.html');
  w.webContents.on('before-input-event', (e, i) => {
    if (i.type === 'keyDown' && i.key === 'F11') w.setFullScreen(!w.isFullScreen());
  });
});
app.on('window-all-closed', () => app.quit());
