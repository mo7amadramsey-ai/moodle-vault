// UI smoke test: render every screen with a real state, click through, make sure nothing throws
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { JSDOM } = require('jsdom');
const { Store } = require('../lib/store');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mvui-'));
const store = new Store(dir);
const it = (id, title, kind, extra = {}) => ({ id, title, url: 'https://m.test/x/' + id, kind, children: [], ...extra });
store.mergeFresh({ base: 'https://m.test', courses: [
  { id: '2', title: 'البرمجة 1', ok: true, sections: [
    { key: 's0', title: 'عام', items: [it('m1', 'تعريف المقرر', 'page')] },
    { key: 's1', title: 'الأسبوع 1', items: [it('m2', 'محاضرة 1 (45 min)', 'video'), it('m3', 'شابتر 2 شرح', 'pdf'), it('m4', 'واجب 1', 'assignment', { due: new Date(Date.now() + 2 * 864e5).toISOString(), submitted: false })] },
    { key: 's2', title: 'الأسبوع 2', items: [it('m5', 'سلايدات', 'document')] } ] },
  { id: '3', title: 'قواعد البيانات', ok: true, sections: [{ key: 's1', title: 'الأسبوع 1', items: [it('m9', 'مقدمة', 'pdf')] }] } ] });
store.act({ t: 'cfg', courseId: '2', patch: { exam: new Date(Date.now() + 9 * 864e5).toISOString() } });
const state = store.state({ syncing: false });
const html = fs.readFileSync(path.join(__dirname, '../renderer/index.html'), 'utf8').replace(/<link[^>]*>/, '').replace(/<script src[^>]*><\/script>/, '');
const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost/' });
const w = dom.window; let cur = state; const ops = [];
w.api = { lockMeta: async () => ({ caps: { general: 180, playlist: 90, video: 90 }, steps: [15, 30, 60] }), lockGet: async () => null, lockStart: async () => ({}), lockExtend: async () => ({}), cfg: async () => ({ domain: 'https://m.test' }), state: async () => cur, act: async op => { ops.push(op); store.act(op); cur = store.state(); return cur; }, begin: async () => ({}), sync: async () => {}, open: async () => {}, on: () => {} };
w.CSS = { escape: s => s }; w.HTMLElement.prototype.scrollIntoView = () => {};
w.eval(fs.readFileSync(path.join(__dirname, '../renderer/renderer.js'), 'utf8').replace('const $ =', 'var $ ='));
const tick = () => new Promise(r => setTimeout(r, 20));
(async () => {
  await tick();
  const v = () => ['todayBody', 'planBody', 'matBody', 'studySet'].map(i => w.document.getElementById(i).innerHTML).join('');
  const click = el => el.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  assert(/مهام اليوم/.test(v()) && /الامتحانات/.test(v()) && /مواعيد التسليم/.test(v()), 'today');
  assert(w.document.getElementById('lockIdle') && w.document.getElementById('lockPanel'), 'lock moved to More');
  click(w.document.querySelector('[data-tab=plan]')); assert(/متبقٍ/.test(v()) && /تُعاد من اليوم/.test(v()), 'plan');
  click(w.document.querySelector('[data-tab=materials]')); assert(/البرمجة 1/.test(v()), 'courses grid');
  click(w.document.querySelector('[data-act=course][data-id="2"]')); assert(/الأسبوع 1/.test(v()) && /واجب 1/.test(v()), 'course view');
  click(w.document.querySelector('[data-act=chap]')); assert(/الشابتر 2/.test(v()), 'chapters view'); click(w.document.querySelector('[data-act=chap]'));
  const cb = w.document.querySelector('input[data-act=done]'); cb.checked = true; cb.dispatchEvent(new w.Event('change', { bubbles: true })); await tick();
  assert(ops.some(o => o.t === 'done' && o.done), 'done toggled');
  click(w.document.querySelector('[data-act=hide][data-scope=items][data-on="1"]')); await tick();
  assert(ops.some(o => o.t === 'overlay' && o.patch.hidden), 'hide');
  click(w.document.querySelector('[data-act=down][data-parent^="s:"]')); await tick(); assert(ops.some(o => o.t === 'move'), 'move');
  click(w.document.querySelector('[data-tab=more]')); assert(/ساعات الدراسة/.test(v()), 'settings');
  const hrs = w.document.querySelector('[data-hours="0"]'); hrs.value = '6'; hrs.dispatchEvent(new w.Event('change', { bubbles: true })); await tick();
  assert(cur.settings.hours[0] === 6, 'hours saved');
  console.log('UI OK');
  fs.rmSync(dir, { recursive: true, force: true });
})().catch(e => { console.error('UI FAIL', e); process.exit(1); });
