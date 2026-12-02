// Real Electron smoke test (run under a virtual screen): xvfb-run -a npx electron --no-sandbox test/smoke.js
const { app, BrowserWindow } = require('electron');
const path = require('path'), fs = require('fs'), os = require('os');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mvsmoke-'));
app.setPath('userData', path.join(tmp, 'ud')); app.setPath('documents', path.join(tmp, 'docs'));
fs.mkdirSync(path.join(tmp, 'ud'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'ud', 'config.json'), JSON.stringify({ domain: 'https://m.test' }));
const { Store } = require('../lib/store');
const st = new Store(path.join(tmp, 'docs', 'MoodleVault', 'm.test'));
const it = (id, title, kind, extra = {}) => ({ id, title, url: 'https://m.test/x/' + id, kind, children: [], ...extra });
st.mergeFresh({ base: 'https://m.test', courses: [{ id: '2', title: 'البرمجة 1', ok: true, sections: [
  { key: 's1', title: 'الأسبوع 1', items: [it('m2', 'محاضرة 1 (45 min)', 'video'), it('m3', 'شابتر 2 شرح', 'pdf'), it('m4', 'واجب 1', 'assignment', { due: new Date(Date.now() + 2 * 864e5).toISOString(), submitted: false })] }] },
  { id: '3', title: 'قواعد البيانات', ok: true, sections: [{ key: 's1', title: 'الأسبوع 1', items: [it('m9', 'مقدمة', 'pdf')] }] }] });
st.act({ t: 'cfg', courseId: '2', patch: { exam: new Date(Date.now() + 9 * 864e5).toISOString() } });
require('../main.js');
const out = process.env.SHOTS || tmp, errs = [];
app.whenReady().then(() => setTimeout(async () => {
  const w = BrowserWindow.getAllWindows()[0], wc = w.webContents, sleep = ms => new Promise(r => setTimeout(r, ms));
  wc.on('console-message', (_, lvl, msg) => { if (lvl >= 2) errs.push(msg); });
  const run = s => wc.executeJavaScript(s);
  for (const t of ['today', 'plan', 'materials', 'more']) {
    await run(`document.querySelector('[data-tab=${t}]').click()`); await sleep(400);
    if (t === 'materials') { await run(`document.querySelector('[data-act=course]').click()`); await sleep(300); }
    fs.writeFileSync(path.join(out, t + '.png'), (await wc.capturePage()).toPNG());
  }
  console.log('title:', await run('document.title'), '| tabs ok | errors:', JSON.stringify(errs));
  app.exit(errs.length ? 1 : 0);
}, 3000));
