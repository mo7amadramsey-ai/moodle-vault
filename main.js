const { app, BrowserWindow, Menu, ipcMain, session, shell, net } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { Crawler } = require('./crawler');
const Lock = require('./lock');
const { Store } = require('./lib/store');
const { netFetch } = require('./lib/netfetch');

const ROOT = () => path.join(app.getPath('documents'), 'MoodleVault');
const CFG = () => path.join(app.getPath('userData'), 'config.json');
const loadCfg = () => { try { return JSON.parse(fs.readFileSync(CFG(), 'utf8')); } catch { return {}; } };
let win, store = null, running = false, needsRetry = false, lastProgress = null;
const send = (ch, d) => win && !win.isDestroyed() && win.webContents.send(ch, d);

function normalize(input) {
  let u = input.trim();
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
  return u.replace(/\/(login|my|course)(\/.*)?$/, '').replace(/\/+$/, '');
}
// true only if p is root itself or inside it (a plain startsWith would also match sibling folders)
const inside = (root, p) => { const r = path.relative(root, p); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
const hostDir = base => path.join(ROOT(), new URL(base).hostname);
function openStore() { const c = loadCfg(); store = c.domain ? new Store(hostDir(c.domain)) : null; }
const snapshot = () => store ? store.state({ syncing: running, progress: lastProgress }) : null;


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

const partition = () => session.fromPartition('persist:moodle');
const moodleFetch = () => ({ fetch: netFetch(partition()) }); // what the crawler uses (keeps the final URL and the session cookies)
// true = logged in, false = Moodle answered but we are not logged in, null = no network / unreachable
async function isLoggedIn(base) {
  try {
    const res = await moodleFetch().fetch(base + '/my/');
    const html = await res.text();
    return new URL(res.url).hostname === new URL(base).hostname && !/\/login\//.test(res.url) && /logout\.php/.test(html);
  } catch { return null; }
}

// Opens the college's own sign-in page in an app window. We open /my/courses.php: Moodle (or its SSO) sends a
// signed-out student to the right login page and, after sign-in, lands on the courses page by itself.
function login(base) {
  return new Promise(resolve => {
    const host = new URL(base).hostname;
    const w = new BrowserWindow({ width: 1000, height: 780, parent: win, title: 'تسجيل الدخول إلى المنصة', webPreferences: { partition: 'persist:moodle' } });
    w.setMenuBarVisibility(false);
    let done = false;
    const js = `(() => location.hostname === ${JSON.stringify(host)} && !location.pathname.includes('/login/') && !!document.querySelector('a[href*="logout.php"],.usermenu,[data-region="usermenu"]'))()`;
    const t = setInterval(async () => {
      if (done) return;
      try { if (await w.webContents.executeJavaScript(js)) { done = true; setTimeout(() => { if (!w.isDestroyed()) w.close(); }, 1500); } } catch {}
    }, 1000);
    w.on('closed', () => { clearInterval(t); resolve(done); });
    w.loadURL(base + '/my/courses.php').catch(() => {});
  });
}

async function start(base) {
  if (running) return;
  running = true; needsRetry = false; lastProgress = null;
  if (!store) openStore();
  send('state', snapshot());
  const note = msg => { lastProgress = { found: 0, done: 0, failed: 0, msg }; send('progress', lastProgress); };
  try {
    note('فحص تسجيل الدخول…');
    let li = await isLoggedIn(base);
    if (li === null) { running = false; needsRetry = true; send('error', 'تعذّر الوصول إلى المنصة. تحقق من الإنترنت أو من الدومين'); send('state', snapshot()); return; }
    if (li === false) {
      note('افتح نافذة تسجيل الدخول وسجّل دخولك…');
      if (!(await login(base))) { running = false; send('error', 'لم يكتمل تسجيل الدخول'); send('state', snapshot()); return; }
    }
    const crawler = new Crawler(moodleFetch(), base, hostDir(base));
    crawler.on('progress', p => { lastProgress = p; send('progress', p); });
    const { ok, tree } = await crawler.run();
    store.mergeFresh(tree); // content layer only: your edits live in study.json and are never touched
    needsRetry = !ok;
  } catch (e) {
    running = false;
    if (e.message === 'LOGIN') { if (await login(base)) return start(base); send('error', 'لم يكتمل تسجيل الدخول'); send('state', snapshot()); return; }
    needsRetry = true; send('error', e.message);
  }
  running = false; lastProgress = null;
  send('state', snapshot());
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
  // keep in sync: on launch, retry after failures every 20s, full refresh every 30 min, whenever the internet is available
  openStore();
  { const c = loadCfg(); if (c.domain && net.isOnline()) start(c.domain); }
  setInterval(() => { const c = loadCfg(); if (c.domain && !running && needsRetry && net.isOnline()) start(c.domain); }, 20000);
  setInterval(() => { const c = loadCfg(); if (c.domain && !running && net.isOnline()) start(c.domain); }, 30 * 60000);
});
app.on('window-all-closed', () => app.quit());

ipcMain.handle('cfg', () => loadCfg());
ipcMain.handle('state', () => snapshot());
ipcMain.handle('begin', (_, domain) => { const base = normalize(domain); fs.mkdirSync(path.dirname(CFG()), { recursive: true }); fs.writeFileSync(CFG(), JSON.stringify({ domain: base })); store = null; openStore(); start(base); return loadCfg(); });
ipcMain.handle('sync', () => { const c = loadCfg(); if (c.domain) start(c.domain); });
ipcMain.handle('act', (_, op) => { if (store) store.act(op); return snapshot(); });
ipcMain.handle('open', (_, { local, url } = {}) => {
  const locked = !!(lock && lock.active);
  if (local && store) {
    const p = path.resolve(store.dir, local);
    if (!inside(path.resolve(store.dir), p)) return;
    if (!locked) return shell.openPath(p);                       // normal mode: system app
    const ext = path.extname(p).slice(1).toLowerCase();
    if (!VIEWABLE.has(ext)) return 'NOVIEW';                      // locked: only what opens inside the app
    return openViewer(p, ext);
  }
  if (url && /^https?:\/\//i.test(url)) return locked ? 'NOVIEW' : shell.openExternal(url);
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
