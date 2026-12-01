const { app, BrowserWindow, ipcMain, session, shell, net } = require('electron');
const path = require('path');
const fs = require('fs');
const { Crawler } = require('./crawler');

const ROOT = () => path.join(app.getPath('documents'), 'MoodleVault');
const CFG = () => path.join(app.getPath('userData'), 'config.json');
const loadCfg = () => { try { return JSON.parse(fs.readFileSync(CFG(), 'utf8')); } catch { return {}; } };
let win, running = false, needsRetry = false;
const send = (ch, d) => win && !win.isDestroyed() && win.webContents.send(ch, d);

function normalize(input) {
  let u = input.trim();
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
  return u.replace(/\/(login|my|course)(\/.*)?$/, '').replace(/\/+$/, '');
}
// true only if p is root itself or inside it (a plain startsWith would also match sibling folders)
const inside = (root, p) => { const r = path.relative(root, p); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
const libRoot = () => { const c = loadCfg(); return c.domain ? path.join(ROOT(), new URL(c.domain).hostname) : ROOT(); };

// opens Moodle in an app window; resolves true once the user is logged in
function login(base) {
  return new Promise(resolve => {
    const w = new BrowserWindow({ width: 1000, height: 760, parent: win, title: 'تسجيل الدخول', webPreferences: { partition: 'persist:moodle' } });
    let done = false;
    const js = `(() => location.href.startsWith(${JSON.stringify(base)}) && !location.pathname.includes('/login/') && !!document.querySelector('a[href*="logout.php"],.usermenu,[data-region="usermenu"]'))()`;
    const t = setInterval(async () => { try { if (await w.webContents.executeJavaScript(js)) { done = true; w.close(); } } catch {} }, 1500);
    w.on('closed', () => { clearInterval(t); resolve(done); });
    w.loadURL(base + '/login/index.php');
  });
}

async function start(base) {
  if (running) return;
  running = true; needsRetry = false;
  const crawler = new Crawler(session.fromPartition('persist:moodle'), base, ROOT());
  crawler.on('progress', p => send('progress', p));
  try {
    const ok = await crawler.run();
    needsRetry = !ok;
    send('done', { ok });
  } catch (e) {
    running = false;
    if (e.message === 'LOGIN') { if (await login(base)) return start(base); send('error', 'لم يكتمل تسجيل الدخول'); return; }
    needsRetry = true; send('error', e.message);
  }
  running = false;
}

app.whenReady().then(() => {
  win = new BrowserWindow({ width: 980, height: 700, webPreferences: { preload: path.join(__dirname, 'preload.js') } });
  win.setMenuBarVisibility(false);
  win.loadFile('renderer/index.html');
  // retry automatically whenever the internet is back
  setInterval(() => { const c = loadCfg(); if (c.domain && !running && needsRetry && net.isOnline()) start(c.domain); }, 20000);
});
app.on('window-all-closed', () => app.quit());

ipcMain.handle('cfg', () => loadCfg());
ipcMain.handle('begin', (_, domain) => { const base = normalize(domain); fs.writeFileSync(CFG(), JSON.stringify({ domain: base })); start(base); });
ipcMain.handle('resume', () => { const c = loadCfg(); if (c.domain) start(c.domain); });
ipcMain.handle('ls', (_, rel) => {
  const root = libRoot(); const dir = path.resolve(root, rel || '');
  if (!inside(root, dir) || !fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter(d => !d.name.startsWith('.') && d.name !== 'manifest.json')
    .map(d => ({ name: d.name, dir: d.isDirectory(), rel: path.join(rel || '', d.name) }));
});
ipcMain.handle('open', (_, rel) => { const p = path.resolve(libRoot(), rel); if (inside(libRoot(), p)) return shell.openPath(p); });
