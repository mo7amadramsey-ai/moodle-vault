// Crawler against a tiny fake Moodle: two resources with the same file name must both survive.
const test = require('node:test'), assert = require('node:assert/strict');
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path');
const { Crawler } = require('../crawler');

function fakeMoodle() {
  return http.createServer((req, res) => {
    const u = req.url, html = b => { res.setHeader('content-type', 'text/html'); res.end(b); };
    if (u.startsWith('/my/courses')) return html('');
    if (u.startsWith('/my/')) return html('<a href="/login/logout.php?sesskey=abc123">out</a><script>var c={"sesskey":"abc123"}</script>');
    if (u.startsWith('/lib/ajax/service.php')) { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify([{ data: { courses: [{ id: 7, fullname: 'Course. ' }] } }])); }
    if (u.startsWith('/course/view.php')) return html('<div id="region-main"><ul><li class="section"><span class="sectionname">Week 1.</span>' +
      '<a href="/mod/resource/view.php?id=11"><span class="instancename">A</span></a><a href="/mod/resource/view.php?id=12"><span class="instancename">B</span></a>' +
      '<a href="/mod/url/view.php?id=13"><span class="instancename">V</span></a></li></ul></div>');
    const redirect = to => { res.statusCode = 302; res.setHeader('location', to); res.end(); };
    if (u.startsWith('/mod/resource/view.php?id=11')) return redirect('/pluginfile.php/1/mod_resource/content/1/lecture.pdf');
    if (u.startsWith('/mod/resource/view.php?id=12')) return redirect('/pluginfile.php/2/mod_resource/content/1/lecture.pdf');
    if (u.startsWith('/mod/url/view.php')) return html('<div class="urlworkaround"><a href="https://youtu.be/xyz">go</a></div>');
    if (u.startsWith('/pluginfile.php/')) { res.setHeader('content-type', 'application/pdf'); return res.end(u.startsWith('/pluginfile.php/1/') ? 'FILE-ONE' : 'FILE-TWO'); }
    res.statusCode = 404; res.end();
  });
}

test('same-named files are both kept, names are Windows-safe, links are recorded', async () => {
  const srv = fakeMoodle(); await new Promise(r => srv.listen(0, r));
  const base = 'http://127.0.0.1:' + srv.address().port, root = fs.mkdtempSync(path.join(os.tmpdir(), 'mv-'));
  try {
    const { ok } = await new Crawler({ fetch: (u, o) => fetch(u, o) }, base, root).run();
    assert.equal(ok, true);
    const all = []; (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); e.isDirectory() ? walk(p) : all.push(p); } })(root);
    const pdfs = all.filter(f => f.endsWith('.pdf')).map(f => fs.readFileSync(f, 'utf8')).sort();
    assert.deepEqual(pdfs, ['FILE-ONE', 'FILE-TWO']);
    assert.ok(all.every(f => path.relative(root, f).split(path.sep).every(s => !/[. ]$/.test(s))), 'no trailing dot/space in names');
    assert.match(fs.readFileSync(all.find(f => f.endsWith('_links.txt')), 'utf8'), /youtu\.be\/xyz/);
  } finally { srv.close(); fs.rmSync(root, { recursive: true, force: true }); }
});
