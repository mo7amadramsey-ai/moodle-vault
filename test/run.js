// Offline tests: due parsing, planner, chapters, crawler vs a mock Moodle, merge/sync flags, store state
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const { parseDue, parseSubmitted } = require('../lib/due');
const { explicitChapter } = require('../lib/chapters');
const { Crawler } = require('../crawler');
const { Store } = require('../lib/store');

// ---- due ----
const d = parseDue('<body>Due: Monday, 7 December 2026, 11:59 PM</body>');
assert(d && d.getMonth() === 11 && d.getDate() === 7 && d.getHours() === 23 && d.getMinutes() === 59, 'due en');
const d2 = parseDue('<body>تاريخ التسليم: الاثنين، 7 كانون الأول 2026، 11:59 م</body>');
assert(d2 && d2.getMonth() === 11 && d2.getHours() === 23, 'due ar');
assert.strictEqual(parseSubmitted('<body>Submission status No attempt</body>'), false);
assert.strictEqual(parseSubmitted('<body>حالة التسليم تم التسليم للتقييم</body>'), true);
assert.strictEqual(explicitChapter('الشابتر ٣ - مقدمة'), 3);
console.log('due/chapters ok');

// ---- mock moodle ----
let phase = 1;
const page = (b) => `<html><body><div id="region-main">${b}</div></body></html>`;
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'); const p = u.pathname;
  const send = (code, body, type = 'text/html') => { res.writeHead(code, { 'content-type': type }); res.end(body); };
  if (p === '/my/') return send(200, '<a href="/login/logout.php?sesskey=abc123">out</a><script>M.cfg={"sesskey":"abc123"}</script>');
  if (p === '/lib/ajax/service.php') return send(200, JSON.stringify([{ data: { courses: [{ id: 2, fullname: 'Programming 1' }] } }]), 'application/json');
  if (p === '/course/view.php') return send(200, `<html><body>
    <li class="section" id="section-0"><h3 class="sectionname">General</h3><a href="/mod/page/view.php?id=12"><span class="instancename">Intro page <span>Page</span></span></a></li>
    <li class="section" id="section-1"><h3 class="sectionname">Chapter 1</h3>
      <a href="/mod/resource/view.php?id=10"><span class="instancename">Lecture 1 <span>File</span></span></a>
      <a href="/mod/assign/view.php?id=11"><span class="instancename">Homework 1 <span>Assignment</span></span></a>
      ${phase === 2 ? '<a href="/mod/resource/view.php?id=14"><span class="instancename">Lecture 2 <span>File</span></span></a>' : '<a href="/mod/resource/view.php?id=13"><span class="instancename">Old slides <span>File</span></span></a>'}
    </li></body></html>`);
  if (p === '/mod/resource/view.php') { res.writeHead(303, { location: `/pluginfile.php/1/mod_resource/content/0/file${u.searchParams.get('id')}.pdf` }); return res.end(); }
  if (p.startsWith('/pluginfile.php')) {
    const body = Buffer.alloc(5000, 7), range = req.headers.range;
    if (range) { const s = +/bytes=(\d+)-/.exec(range)[1]; res.writeHead(206, { 'content-type': p.endsWith('.mp4') ? 'video/mp4' : 'application/pdf' }); return res.end(body.subarray(s)); }
    res.writeHead(200, { 'content-type': p.endsWith('.mp4') ? 'video/mp4' : 'application/pdf' }); return res.end(body);
  }
  if (p === '/mod/assign/view.php') return send(200, page('Submission status No attempt. Due: Monday, 7 December 2026, 11:59 PM'));
  if (p === '/mod/page/view.php') return send(200, page('<video><source src="/pluginfile.php/1/mod_page/content/v1.mp4"></video><iframe src="https://www.youtube.com/embed/abc"></iframe>'));
  send(404, 'no');
});

(async () => {
  await new Promise(r => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mv-'));
  const ses = { fetch: (u, o) => fetch(u, o) };
  const store = new Store(dir);

  let cr = new Crawler(ses, base, dir);
  let out = await cr.run();
  assert(out.ok, 'crawl 1 ok');
  const c = out.tree.courses[0];
  assert.strictEqual(c.sections.length, 2);
  const items = c.sections.flatMap(s => s.items);
  const kinds = Object.fromEntries(items.map(i => [i.title, i.kind]));
  assert.strictEqual(kinds['Lecture 1'], 'pdf'); assert.strictEqual(kinds['Homework 1'], 'assignment'); assert.strictEqual(kinds['Intro page'], 'page');
  const hw = items.find(i => i.title === 'Homework 1');
  assert(hw.due && new Date(hw.due).getDate() === 7 && hw.submitted === false, 'assign due/submitted');
  const pg = items.find(i => i.title === 'Intro page');
  assert(pg.children.some(x => x.kind === 'video' && x.fileUrl) && pg.children.some(x => x.kind === 'video' && !x.fileUrl), 'page children: mp4 + youtube');
  const man = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  assert(Object.values(man).every(m => m.status === 'done' && fs.existsSync(path.join(dir, m.file))), 'files downloaded');
  assert.strictEqual(Object.keys(man).length, 3, 'lecture1, old slides, mp4');
  console.log('crawl 1 ok:', Object.keys(man).length, 'files');

  store.mergeFresh(out.tree);
  let st = store.state();
  assert(st.courses[0].sections[0].items.every(i => !i.isNew), 'baseline items are not "new"');
  assert(st.plan.days.length > 0 && st.plan.report.totalMin > 0, 'plan built');

  // ---- second sync: Lecture 2 added, Old slides removed ----
  phase = 2;
  cr = new Crawler(ses, base, dir); out = await cr.run();
  store.mergeFresh(out.tree);
  st = store.state();
  const all = st.courses[0].sections.flatMap(s => s.items);
  assert(all.find(i => i.title === 'Lecture 2').isNew, 'Lecture 2 is new');
  assert(all.find(i => i.title === 'Old slides').removed, 'Old slides flagged removed');
  assert(all.find(i => i.title === 'Lecture 1').local, 'local file path resolved');
  console.log('merge ok');

  // ---- user layer survives sync ----
  const l1 = all.find(i => i.title === 'Lecture 1');
  store.act({ t: 'overlay', scope: 'items', key: l1.key, patch: { title: 'محاضرة 1 (معدّلة)', pinned: true, note: 'مهمة' } });
  store.act({ t: 'overlay', scope: 'items', key: all.find(i => i.title === 'Old slides').key, patch: { hidden: true } });
  store.act({ t: 'done', key: l1.key, done: true });
  store.act({ t: 'seen', keys: [all.find(i => i.title === 'Lecture 2').key] });
  cr = new Crawler(ses, base, dir); out = await cr.run(); store.mergeFresh(out.tree);
  st = new Store(dir).state();
  const all2 = st.courses[0].sections.flatMap(s => s.items);
  const l1b = all2.find(i => i.key === l1.key);
  assert(l1b.title === 'محاضرة 1 (معدّلة)' && l1b.pinned && l1b.note === 'مهمة' && l1b.done, 'overlay + done survive a sync');
  assert(!all2.find(i => i.title === 'Old slides') || all2.find(i => i.title === 'Old slides').hidden, 'hidden stays hidden');
  assert(!all2.find(i => i.title === 'Lecture 2').isNew, 'seen acknowledged');
  assert(st.deadlines.length === 1 && st.deadlines[0].title === 'Homework 1', 'deadline listed');
  assert(st.plan.days[0].slots.length >= 0 && st.plan.report.progress > 0, 'plan progress');
  console.log('overlay/survive ok');
  server.close(); fs.rmSync(dir, { recursive: true, force: true });
  console.log('ALL OK');
})().catch(e => { console.error('FAIL', e); process.exit(1); });
