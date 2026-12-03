// Moodle crawler: reads courses with the logged-in session, builds the Course > Section > Item tree,
// and downloads files (resumable) in the background.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { EventEmitter } = require('events');
const cheerio = require('cheerio');
const { classifyUrl } = require('./lib/classify');
const { parseDue, parseSubmitted } = require('./lib/due');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;
const safe = s => { // Windows-safe folder/file name
  let t = (s || 'untitled').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80).replace(/[. ]+$/, '');
  if (!t) t = 'untitled';
  return RESERVED.test(t) ? '_' + t : t;
};
const safeFile = n => { const e = path.extname(n).slice(0, 10); return safe(path.basename(n, e)).slice(0, 70) + e; };
const sha = s => crypto.createHash('sha1').update(s).digest('hex');
const WANTED = new Set(['resource', 'folder', 'page', 'url', 'book', 'assign', 'forum', 'lesson', 'quiz']);
const KIND = { assign: 'assignment', quiz: 'quiz', forum: 'forum', folder: 'folder', page: 'page', book: 'book', lesson: 'page', resource: 'file', url: 'link' };

function fileName(res) {
  const m = (res.headers.get('content-disposition') || '').match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i);
  if (m) { try { return decodeURIComponent(m[1]); } catch { return m[1]; } }
  try { return decodeURIComponent(new URL(res.url).pathname.split('/').pop()) || 'file'; } catch { return 'file'; }
}

class Crawler extends EventEmitter {
  constructor(ses, base, hostDir) {
    super();
    this.ses = ses; this.base = base; this.host = new URL(base).hostname;
    this.root = hostDir; fs.mkdirSync(this.root, { recursive: true });
    this.mf = path.join(this.root, 'manifest.json');
    this.items = fs.existsSync(this.mf) ? JSON.parse(fs.readFileSync(this.mf, 'utf8')) : {};
    this.taken = new Set(Object.values(this.items).map(r => r.file));
    this.queue = []; this.queued = new Set(); this.links = {};
    this.stats = { found: 0, done: 0, failed: 0 };
    this.scanning = false; this.stopped = false;
  }
  save() { fs.writeFileSync(this.mf, JSON.stringify(this.items)); }
  tick(msg) { this.emit('progress', { ...this.stats, msg }); }
  text(rel, content) { const p = path.join(this.root, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, content); }

  // fetch with the Moodle session cookies; waits and retries while offline
  async f(url, o = {}) {
    for (let i = 0; ; i++) {
      try { return await this.ses.fetch(url, { redirect: 'follow', ...o }); }
      catch (e) {
        if (this.stopped || i > 60) throw e;
        this.tick('لا يوجد اتصال… سيُستأنف تلقائياً');
        await sleep(Math.min(30000, 2000 * (i + 1)));
      }
    }
  }
  async sesskey() {
    const res = await this.f(this.base + '/my/');
    const html = await res.text();
    if (/\/login\//.test(res.url) || !/logout\.php/.test(html)) throw new Error('LOGIN'); // not signed in (also covers SSO redirects and guest pages)
    const m = html.match(/"sesskey":"(\w+)"/);
    if (!m) throw new Error('sesskey not found');
    return m[1];
  }
  async courses(sk) {
    try {
      const body = [{ index: 0, methodname: 'core_course_get_enrolled_courses_by_timeline_classification',
        args: { offset: 0, limit: 0, classification: 'all', sort: 'fullname', customfieldname: '', customfieldvalue: '' } }];
      const r = await this.f(`${this.base}/lib/ajax/service.php?sesskey=${sk}&info=core_course_get_enrolled_courses_by_timeline_classification`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const cs = (await r.json())[0].data.courses;
      if (cs && cs.length) return cs.map(c => ({ id: String(c.id), name: c.fullname }));
    } catch {}
    const $ = cheerio.load(await (await this.f(this.base + '/my/courses.php')).text()); const m = new Map();
    $('a[href*="course/view.php?id="]').each((_, a) => {
      const id = (($(a).attr('href') || '').match(/id=(\d+)/) || [])[1];
      if (id && !m.has(id)) m.set(id, { id, name: $(a).text().trim() || 'course-' + id });
    });
    return [...m.values()];
  }

  enqueue(url, dir, course) {
    if (this.queued.has(url)) return;
    this.queued.add(url); this.stats.found++;
    const rec = this.items[url];
    if (rec && rec.status === 'done' && fs.existsSync(path.join(this.root, rec.file))) { this.stats.done++; return; }
    this.queue.push({ url, dir, course });
  }

  // files (pluginfile) and external links found inside a page -> child items; files are queued for download
  refs($, pageUrl, dir, course) {
    const out = [], seen = new Set();
    const scope = $('#region-main, [role=main]').first();
    (scope.length ? scope : $('body')).find('a[href],source[src],video[src],audio[src],embed[src],iframe[src],object[data]').each((_, e) => {
      const raw = $(e).attr('href') || $(e).attr('src') || $(e).attr('data');
      if (!raw || raw.startsWith('#') || raw.startsWith('javascript:')) return;
      let u; try { u = new URL(raw, pageUrl); } catch { return; }
      if (!/^https?:$/.test(u.protocol)) return;
      const text = $(e).text().replace(/\s+/g, ' ').trim();
      if (/pluginfile\.php/.test(u.pathname)) {
        const url = u.href.split('#')[0];
        if (seen.has(url)) return; seen.add(url);
        let name = 'file'; try { name = decodeURIComponent(u.pathname.split('/').pop()); } catch {}
        out.push({ id: 'f' + sha(url).slice(0, 10), title: text && text.length < 120 ? text : name, url, fileUrl: url, kind: classifyUrl(url, this.host), children: [] });
        this.enqueue(url, dir, course);
      } else if (u.hostname !== this.host) {
        if (seen.has(u.href)) return; seen.add(u.href);
        (this.links[course] ||= new Set()).add(u.href);
        out.push({ id: 'l' + sha(u.href).slice(0, 10), title: text && text.length < 120 ? text : u.hostname, url: u.href, kind: classifyUrl(u.href, this.host), children: [] });
      }
    });
    return out;
  }

  async buildItem(m, dir, course) {
    const item = { id: 'm' + m.id, title: m.name, url: m.url, kind: KIND[m.type] || 'other', children: [] };
    if (m.type === 'url') { // external link: record it, never follow
      const $ = cheerio.load(await (await this.f(m.url + '&redirect=0')).text());
      const href = $('.urlworkaround a').attr('href');
      if (href) { item.url = href; item.kind = classifyUrl(href, this.host); (this.links[course] ||= new Set()).add(href); }
      return item;
    }
    const res = await this.f(m.url);
    if (/\/login\/index\.php/.test(res.url)) throw new Error('LOGIN');
    if (!(res.headers.get('content-type') || '').includes('text/html')) { // the activity is directly a file
      try { await res.body?.cancel(); } catch {}
      item.url = res.url; item.fileUrl = res.url; item.kind = classifyUrl(res.url, this.host);
      this.enqueue(res.url, dir, course);
      return item;
    }
    const html = await res.text();
    const $ = cheerio.load(html);
    this.text(path.join(dir, safe(m.name) + '.html'), html);
    const main = $('#region-main, [role=main]').first();
    this.text(path.join(dir, safe(m.name) + '.txt'), (main.length ? main : $('body')).text().replace(/\n\s*\n+/g, '\n\n').trim());
    if (m.type === 'assign' || m.type === 'quiz') {
      const d = parseDue(html); if (d) item.due = d.toISOString();
      if (m.type === 'assign') { const s = parseSubmitted(html); if (s !== null) item.submitted = s; }
    }
    item.children = this.refs($, res.url, dir, course);
    if (m.type === 'book') {
      const toc = new Map();
      $('.book_toc a[href*="chapterid"]').each((_, a) => toc.set(new URL($(a).attr('href'), m.url).href, $(a).text().trim()));
      for (const [u, title] of toc) {
        const sub = await this.f(u), sh = await sub.text();
        const chId = (u.match(/chapterid=(\d+)/) || [])[1];
        item.children.push({ id: 'c' + chId, title: title || 'chapter ' + chId, url: u, kind: 'page', children: this.refs(cheerio.load(sh), sub.url, path.join(dir, safe(m.name)), course) });
      }
    }
    if (m.type === 'resource' && item.children.length === 1 && item.children[0].fileUrl) { // html wrapper around one file
      const c = item.children[0]; item.kind = c.kind; item.fileUrl = c.fileUrl; item.children = [];
    }
    return item;
  }

  async scanCourse(c) {
    const url = `${this.base}/course/view.php?id=${c.id}`;
    const res = await this.f(url);
    if (/\/login\//.test(res.url)) throw new Error('LOGIN');
    const html = await res.text(), $ = cheerio.load(html), cdir = safe(c.name);
    this.text(path.join(cdir, '_course.html'), html);
    const seen = new Set();
    const collect = (scope, key, title) => {
      const mods = [];
      scope.find('a[href*="/mod/"]').each((_, a) => {
        const href = $(a).attr('href') || '', m = href.match(/\/mod\/(\w+)\/view\.php\?id=(\d+)/);
        if (!m || !WANTED.has(m[1]) || seen.has(m[2])) return;
        seen.add(m[2]);
        const label = $(a).find('.instancename').first().clone().children().remove().end().text() || $(a).text();
        mods.push({ type: m[1], id: m[2], url: new URL(href, url).href, name: label.replace(/\s+/g, ' ').trim() || 'activity ' + m[2] });
      });
      return { key, title, mods };
    };
    const groups = [], els = $('li.section[id^="section-"]');
    if (els.length) els.each((_, el) => {
      const e = $(el), num = (e.attr('id') || '').replace('section-', '');
      const title = e.find('.sectionname, [data-for="section_title"]').first().text().replace(/\s+/g, ' ').trim() || e.attr('data-sectionname') || (num === '0' ? 'عام' : 'القسم ' + num);
      groups.push(collect(e, 's' + num, title));
    });
    else groups.push(collect($('body'), 's0', 'عام'));

    const sections = [];
    for (const g of groups) {
      if (this.stopped) break;
      const dir = path.join(cdir, safe(g.title)), items = [];
      for (const m of g.mods) {
        this.tick(c.name + ' — ' + m.name);
        try { items.push(await this.buildItem(m, dir, c.name)); }
        catch (e) { if (e.message === 'LOGIN') throw e; this.stats.failed++; items.push({ id: 'm' + m.id, title: m.name, url: m.url, kind: KIND[m.type] || 'other', children: [] }); }
      }
      if (items.length) sections.push({ key: g.key, title: g.title, items });
    }
    return { id: String(c.id), title: c.name, sections };
  }

  async worker() {
    while (!this.stopped) {
      const t = this.queue.shift();
      if (!t) { if (!this.scanning) break; await sleep(200); continue; }
      await this.download(t);
    }
  }
  // resumable download (.part + Range), retries across network drops
  async download(t) {
    const part = path.join(this.root, '.parts', sha(t.url) + '.part');
    fs.mkdirSync(path.dirname(part), { recursive: true });
    for (let a = 0; a < 30 && !this.stopped; a++) {
      try {
        const have = fs.existsSync(part) ? fs.statSync(part).size : 0;
        const res = await this.f(t.url, { headers: have ? { Range: `bytes=${have}-` } : {} });
        if (res.status === 416) { fs.rmSync(part, { force: true }); continue; }
        if (!res.ok) { const e = new Error('HTTP ' + res.status); e.fatal = res.status < 500; throw e; }
        if ((res.headers.get('content-type') || '').includes('text/html')) { const e = new Error('html'); e.fatal = true; throw e; }
        let rel = path.join(t.dir, safeFile(fileName(res)));
        await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(part, { flags: res.status === 206 ? 'a' : 'w' }));
        // same name from a different url: add a short hash instead of overwriting
        const mine = this.items[t.url] && this.items[t.url].file;
        if (rel !== mine && this.taken.has(rel)) { const e = path.extname(rel); rel = rel.slice(0, rel.length - e.length) + '-' + sha(t.url).slice(0, 6) + e; }
        this.taken.add(rel);
        const dest = path.join(this.root, rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.renameSync(part, dest);
        this.items[t.url] = { status: 'done', file: rel, course: t.course };
        this.stats.done++; this.tick(rel);
        if (this.stats.done % 10 === 0) this.save();
        return;
      } catch (e) {
        if (e.fatal) break;
        await sleep(Math.min(30000, 2000 * (a + 1)));
      }
    }
    this.stats.failed++; this.tick();
  }
  stop() { this.stopped = true; }

  // returns { ok, tree }  (tree.courses[].ok = false when that course could not be read)
  async run() {
    this.stopped = false; this.scanning = true;
    const workers = [1, 2, 3].map(() => this.worker());
    const courses = [];
    try {
      this.tick('جارٍ قراءة المنصة…');
      const list = await this.courses(await this.sesskey());
      for (const c of list) {
        if (this.stopped) break;
        try { courses.push({ ...(await this.scanCourse(c)), ok: true }); }
        catch (e) { if (e.message === 'LOGIN') throw e; this.stats.failed++; courses.push({ id: String(c.id), title: c.name, ok: false }); }
      }
    } finally { this.scanning = false; }
    await Promise.all(workers);
    for (const [c, set] of Object.entries(this.links)) this.text(path.join(safe(c), '_links.txt'), [...set].join('\n'));
    this.save(); this.tick('اكتمل');
    return { ok: this.stats.failed === 0, tree: { base: this.base, courses } };
  }
}
module.exports = { Crawler };
