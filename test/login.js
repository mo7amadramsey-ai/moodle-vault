// Real Electron login-flow test (virtual screen): xvfb-run -a npx electron --no-sandbox test/login.js
// A signed-out student must get the college sign-in window; after signing in the crawler runs by itself.
const { app, BrowserWindow, ipcMain } = require('electron');
const http = require('http'), path = require('path'), fs = require('fs'), os = require('os');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mvlogin-'));
app.setPath('userData', path.join(tmp, 'ud')); app.setPath('documents', path.join(tmp, 'docs'));
let loginHits = 0;
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), authed = /MoodleSession=ok/.test(req.headers.cookie || '');
  const send = (code, body, type = 'text/html') => { res.writeHead(code, { 'content-type': type }); res.end(body); };
  if (u.pathname === '/login/index.php') {
    if (u.searchParams.get('do')) { res.writeHead(302, { 'set-cookie': 'MoodleSession=ok; Path=/', location: '/my/courses.php' }); return res.end(); }
    loginHits++; return send(200, '<title>Log in</title><h1>Sign in</h1>');
  }
  if (u.pathname === '/my/' || u.pathname === '/my/courses.php') {
    if (!authed) { res.writeHead(302, { location: '/login/index.php' }); return res.end(); }
    return send(200, '<a href="/login/logout.php?sesskey=abc">Log out</a><script>M.cfg={"sesskey":"abc"}</script>');
  }
  if (!authed) return send(403, 'no');
  if (u.pathname === '/lib/ajax/service.php') return send(200, JSON.stringify([{ data: { courses: [{ id: 2, fullname: 'Programming 1' }] } }]), 'application/json');
  if (u.pathname === '/course/view.php') return send(200, '<li class="section" id="section-1"><h3 class="sectionname">Week 1</h3><a href="/mod/resource/view.php?id=10"><span class="instancename">Lecture 1</span></a></li>');
  if (u.pathname === '/mod/resource/view.php') { res.writeHead(303, { location: '/pluginfile.php/1/mod_resource/content/0/l1.pdf' }); return res.end(); }
  if (u.pathname.startsWith('/pluginfile.php')) return send(200, 'PDFDATA', 'application/pdf');
  send(404, 'no');
});
const fail = m => { console.error('LOGIN TEST FAIL:', m); app.exit(1); };
server.listen(0, () => {
  const base = 'http://127.0.0.1:' + server.address().port;
  require('../main.js');
  app.whenReady().then(() => setTimeout(async () => {
    const win = BrowserWindow.getAllWindows().find(w => !w.getParentWindow());
    win.webContents.on('console-message', (_, l, m) => console.log('[renderer]', m)); win.webContents.executeJavaScript(`api.on('error', e => console.log('ERR ' + e)); api.on('progress', p => console.log('PROG ' + p.msg)); api.begin(${JSON.stringify(base)})`);
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    let lw = null;
    for (let i = 0; i < 40 && !lw; i++) { await sleep(250); lw = BrowserWindow.getAllWindows().find(w => w.getParentWindow()); }
    if (!lw) return fail('no sign-in window opened');
    await sleep(800);
    if (!/\/login\/index\.php/.test(lw.webContents.getURL())) return fail('sign-in window is not on the login page: ' + lw.webContents.getURL());
    lw.loadURL(base + '/login/index.php?do=1'); // the student signs in
    const db = path.join(tmp, 'docs', 'MoodleVault', '127.0.0.1', 'db.json');
    for (let i = 0; i < 60 && !fs.existsSync(db); i++) await sleep(500);
    if (!fs.existsSync(db)) return fail('crawler did not run after sign-in');
    const d = JSON.parse(fs.readFileSync(db, 'utf8'));
    if (!d.courses[0] || d.courses[0].sections[0].items[0].title !== 'Lecture 1') return fail('unexpected tree ' + JSON.stringify(d));
    const man = path.join(tmp, 'docs', 'MoodleVault', '127.0.0.1', 'manifest.json');
    for (let i = 0; i < 20 && !fs.existsSync(man); i++) await sleep(300);
    const m = fs.existsSync(man) ? Object.values(JSON.parse(fs.readFileSync(man, 'utf8'))) : [];
    if (!m.length || !/l1\.pdf$/.test(m[0].file) || fs.readFileSync(path.join(tmp, 'docs', 'MoodleVault', '127.0.0.1', m[0].file), 'utf8') !== 'PDFDATA') return fail('file not downloaded with its real name: ' + JSON.stringify(m));
    console.log('LOGIN FLOW OK: window opened on the login page, crawl ran after sign-in, login page hits =', loginHits);
    app.exit(0);
  }, 2500));
});
