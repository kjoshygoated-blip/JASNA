const { app, BrowserWindow, ipcMain, dialog, Menu } = require('electron');
const fs = require('fs'), path = require('path');

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  const w = new BrowserWindow({ width: 1500, height: 900, title: 'Jason Engine',
    webPreferences: { nodeIntegration: true, contextIsolation: false } });
  w.maximize(); w.loadFile('editor.html');
  w.webContents.on('before-input-event', (e, i) => {
    if (i.type === 'keyDown' && i.key === 'F12') w.webContents.toggleDevTools();
  });
});
app.on('window-all-closed', () => app.quit());

ipcMain.handle('open', (e, filters) => (dialog.showOpenDialogSync({ filters, properties: ['openFile'] }) || [])[0]);
ipcMain.handle('save', (e, def) => dialog.showSaveDialogSync({ defaultPath: def, filters: [{ name: 'Project', extensions: ['json'] }] }));
ipcMain.handle('folder', () => (dialog.showOpenDialogSync({ properties: ['openDirectory', 'createDirectory'] }) || [])[0]);
ipcMain.handle('downloads', () => app.getPath('downloads'));
ipcMain.handle('confirm', (e, m) => dialog.showMessageBoxSync({ type: 'question', buttons: ['Yes', 'Cancel'], defaultId: 1, message: m }) === 0);
ipcMain.handle('export', (e, project, outDir) => exportGame(project, outDir));

function exportGame(project, outDir) {
  const safe = (project.name || 'Game').replace(/[^\w\- ]/g, '_');
  const dest = path.join(outDir, safe);
  fs.rmSync(dest, { recursive: true, force: true });
  // Copy the Electron runtime we are running on (exe, dlls, pak files...)
  const exeDir = path.dirname(process.execPath);
  fs.cpSync(exeDir, dest, { recursive: true });
  const exeName = path.basename(process.execPath);
  fs.renameSync(path.join(dest, exeName), path.join(dest, safe + path.extname(exeName)));
  const res = path.join(dest, 'resources');
  for (const f of ['app.asar', 'default_app.asar', 'app.asar.unpacked', 'app'])
    fs.rmSync(path.join(res, f), { recursive: true, force: true });
  const appDir = path.join(res, 'app');
  fs.mkdirSync(path.join(appDir, 'assets'), { recursive: true });

  // game files
  fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify({ name: safe, version: '1.0.0', main: 'main.js' }));
  fs.copyFileSync(path.join(__dirname, 'runtime', 'gamemain.js'), path.join(appDir, 'main.js'));
  fs.copyFileSync(path.join(__dirname, 'runtime', 'game.html'), path.join(appDir, 'game.html'));
  fs.copyFileSync(path.join(__dirname, 'runtime', 'engine.js'), path.join(appDir, 'engine.js'));

  // three.js (from /vendor)
  fs.cpSync(path.join(__dirname, 'vendor', 'three'), path.join(appDir, 'lib', 'three'), { recursive: true });

  // assets
  const used = new Map();
  const copyAsset = p => {
    if (used.has(p)) return used.get(p);
    const base = path.basename(p); let n = base, i = 1;
    while ([...used.values()].includes('assets/' + n)) n = (i++) + '_' + base;
    fs.copyFileSync(p, path.join(appDir, 'assets', n));
    used.set(p, 'assets/' + n); return 'assets/' + n;
  };
  const out = JSON.parse(JSON.stringify(project));
  for (const o of out.objects) {
    if (o.file) o.file = copyAsset(o.file);
    for (const c of o.clips || []) c.file = copyAsset(c.file);
  }
  fs.writeFileSync(path.join(appDir, 'scene.json'), JSON.stringify(out));
  fs.writeFileSync(path.join(dest, 'HOW TO PLAY.txt'),
    'WASD - move\nShift - run\nSpace - jump\nMouse - look (click the window first)\nF11 - fullscreen\nEsc - release mouse\n');
  return { dest, exe: path.join(dest, safe + path.extname(exeName)) };
}
