const { app, BrowserWindow, Menu, ipcMain, session, shell, net } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { Crawler } = require('./crawler');
const Lock = require('./lock');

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


// ---- study lock: state lives here in the main process, so reloading the page never ends it ----
const LOCKF = () => path.join(app.getPath('userData'), 'lock.json');
let lock = null, lockTimer = null, lastMono = 0, quitting = false;
const pub = () => (lock && lock.active ? { type: lock.type, remaining: lock.remaining, total: lock.total, room: Lock.room(lock) } : null);
const saveLock = () => { try { const t = LOCKF() + '.tmp'; fs.writeFileSync(t, JSON.stringify(lock)); fs.renameSync(t, LOCKF()); } catch {} };
const dropLockFile = () => { try { fs.rmSync(LOCKF(), { force: true }); } catch {} };

function applyLock(on) {
  if (!win || win.isDestroyed()) return;
  win.setKiosk(on); win.setAlwaysOnTop(on, 'screen-saver');
  if (on) win.focus();
}
function endLock(finished) {
  clearInterval(lockTimer); lock = null; dropLockFile(); applyLock(false);
  BrowserWindow.getAllWindows().forEach(w => { if (w !== win && w.getParentWindow() === win) w.close(); });
  send('lock', null); if (finished) send('lock-finished');
}
function runLock() {
  clearInterval(lockTimer); lastMono = performance.now(); let n = 0;
  lockTimer = setInterval(() => {
    const t = performance.now(); Lock.tick(lock, t - lastMono); lastMono = t; n++;
    if (!lock.active) return endLock(true);
    if (n % 5 === 0) saveLock();
    send('lock', pub());
  }, 1000);
}
function beginLock(s) { lock = s; saveLock(); applyLock(true); runLock(); send('lock', pub()); }

// files the in-app viewer can show while the lock is on (others need Office-style readers, later)
const VIEWABLE = new Set(['pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'mp4', 'webm', 'mp3', 'ogg', 'wav', 'm4a', 'txt', 'html', 'htm']);
function openViewer(p, ext) {
  const v = new BrowserWindow({ parent: win, width: 1100, height: 780, title: path.basename(p), backgroundColor: '#0B1020',
    webPreferences: { sandbox: true, javascript: !(ext === 'html' || ext === 'htm') } });
  v.setMenuBarVisibility(false);
  v.webContents.on('will-navigate', e => e.preventDefault());
  v.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  v.loadURL(pathToFileURL(p).href);
}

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
  Menu.setApplicationMenu(null);
  win = new BrowserWindow({ width: 1180, height: 780, minWidth: 900, minHeight: 600, title: 'المُلزم', backgroundColor: '#0B1020',
    webPreferences: { preload: path.join(__dirname, 'preload.js') } });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  // nothing closes the window while a study session is running
  win.on('close', e => { if (lock && lock.active && !quitting) e.preventDefault(); });
  win.on('session-end', () => { quitting = true; });
  win.on('blur', () => setTimeout(() => { if (lock && lock.active && !BrowserWindow.getFocusedWindow()) win.focus(); }, 200));
  // a session that was running when the app closed continues; bad or finished state is dropped
  win.webContents.once('did-finish-load', () => {
    try { const s = Lock.restore(JSON.parse(fs.readFileSync(LOCKF(), 'utf8'))); if (s) beginLock(s); else dropLockFile(); }
    catch { dropLockFile(); }
  });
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
ipcMain.handle('open', (_, rel) => {
  const root = libRoot(), p = path.resolve(root, rel);
  if (!inside(root, p)) return;
  if (!(lock && lock.active)) return shell.openPath(p);      // normal mode: system app
  const ext = path.extname(p).slice(1).toLowerCase();
  if (!VIEWABLE.has(ext)) return 'NOVIEW';                    // locked: only what can open inside the app
  openViewer(p, ext);
});
ipcMain.handle('stats', () => {
  const root = libRoot(); let courses = 0, files = 0;
  try { courses = fs.readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory() && !d.name.startsWith('.')).length; } catch {}
  try { files = Object.values(JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'))).filter(r => r.status === 'done').length; } catch {}
  return { courses, files };
});
ipcMain.handle('lock:meta', () => ({ caps: Lock.CAPS, steps: Lock.EXTEND_STEPS }));
ipcMain.handle('lock:get', () => pub());
ipcMain.handle('lock:start', (_, type, minutes) => {
  if (lock && lock.active) return { error: 'توجد جلسة نشطة بالفعل' };
  try { beginLock(Lock.create(type, minutes)); return { ok: true }; } catch (e) { return { error: e.message }; }
});
ipcMain.handle('lock:extend', (_, minutes) => {
  try { Lock.extend(lock || { active: false }, minutes); saveLock(); send('lock', pub()); return { ok: true }; } catch (e) { return { error: e.message }; }
});
