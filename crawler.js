// Moodle crawler: scans courses with the logged-in session, downloads files with resume support.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { EventEmitter } = require('events');
const cheerio = require('cheerio');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;
const safe = s => {
  let t = (s || 'untitled').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 80).replace(/[. ]+$/, '');
  if (!t) t = 'untitled';
  return RESERVED.test(t) ? '_' + t : t;
};
const safeFile = n => { const e = path.extname(n).slice(0, 10); return safe(path.basename(n, e)).slice(0, 70) + e; };
const sha = s => crypto.createHash('sha1').update(s).digest('hex');
// activity types we crawl (quiz/chat/etc. are skipped on purpose)
const WANTED = new Set(['resource', 'folder', 'page', 'url', 'book', 'assign', 'forum', 'lesson']);

function fileName(res) {
  const cd = res.headers.get('content-disposition') || '';
  const m = cd.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i);
  if (m) { try { return decodeURIComponent(m[1]); } catch { return m[1]; } }
  try { return decodeURIComponent(new URL(res.url).pathname.split('/').pop()) || 'file'; } catch { return 'file'; }
}

class Crawler extends EventEmitter {
  constructor(ses, base, root) {
    super();
    this.ses = ses; this.base = base;
    this.root = path.join(root, new URL(base).hostname);
    fs.mkdirSync(this.root, { recursive: true });
    this.mf = path.join(this.root, 'manifest.json');
    this.items = fs.existsSync(this.mf) ? JSON.parse(fs.readFileSync(this.mf, 'utf8')) : {};
    this.taken = new Set(Object.values(this.items).map(r => r.file));
    this.queue = []; this.queued = new Set(); this.links = {};
    this.stats = { found: 0, done: 0, failed: 0 };
    this.scanning = false; this.stopped = false;
  }
  save() { fs.writeFileSync(this.mf, JSON.stringify(this.items)); }
  tick(msg) { this.emit('progress', { ...this.stats, msg }); }
  text(rel, content) {
    const p = path.join(this.root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }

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
    if (/\/login\//.test(res.url)) throw new Error('LOGIN');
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
      if (cs && cs.length) return cs.map(c => ({ id: c.id, name: c.fullname }));
    } catch {}
    // fallback: scrape the "my courses" page
    const html = await (await this.f(this.base + '/my/courses.php')).text();
    const $ = cheerio.load(html); const m = new Map();
    $('a[href*="course/view.php?id="]').each((_, a) => {
      const id = ($(a).attr('href').match(/id=(\d+)/) || [])[1];
      if (id && !m.has(id)) m.set(id, { id, name: $(a).text().trim() || 'course-' + id });
    });
    return [...m.values()];
  }

  enqueue(url, dir, course, name) {
    if (this.queued.has(url)) return;
    this.queued.add(url); this.stats.found++;
    const rec = this.items[url];
    if (rec && rec.status === 'done' && fs.existsSync(path.join(this.root, rec.file))) { this.stats.done++; return; }
    this.queue.push({ url, dir, course, name });
  }

  // collect downloadable files (pluginfile) and external links from a page
  media($, pageUrl, dir, course) {
    const host = new URL(this.base).host;
    const scope = $('#region-main, [role=main]').first();
    (scope.length ? scope : $('body')).find('a[href],source[src],video[src],audio[src],img[src],embed[src],iframe[src],object[data]').each((_, e) => {
      const raw = $(e).attr('href') || $(e).attr('src') || $(e).attr('data');
      if (!raw || raw.startsWith('#') || raw.startsWith('javascript:')) return;
      let u; try { u = new URL(raw, pageUrl); } catch { return; }
      if (/pluginfile\.php/.test(u.pathname)) this.enqueue(u.href.split('#')[0], dir, course);
      else if (/^https?:$/.test(u.protocol) && u.host !== host) (this.links[course] ||= new Set()).add(u.href);
    });
  }

  // save a page as html + plain text; if it is really a file, queue it for download
  async page(url, dir, name, course) {
    const res = await this.f(url);
    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('text/html')) { try { await res.body?.cancel(); } catch {} this.enqueue(res.url, dir, course); return null; }
    if (/\/login\/index\.php/.test(res.url)) throw new Error('LOGIN');
    const html = await res.text();
    const $ = cheerio.load(html);
    this.text(path.join(dir, safe(name) + '.html'), html);
    const main = $('#region-main, [role=main]').first();
    this.text(path.join(dir, safe(name) + '.txt'), (main.length ? main : $('body')).text().replace(/\n\s*\n+/g, '\n\n').trim());
    this.media($, res.url, dir, course);
    return $;
  }

  async mod(m, dir, course) {
    if (m.type === 'url') { // external link: record it, don't follow
      const $ = cheerio.load(await (await this.f(m.url + '&redirect=0')).text());
      const href = $('.urlworkaround a').attr('href');
      if (href) (this.links[course] ||= new Set()).add(href);
      return;
    }
    const $ = await this.page(m.url, dir, m.name, course);
    if ($ && m.type === 'book') {
      const toc = new Set();
      $('.book_toc a[href*="chapterid"]').each((_, a) => toc.add(new URL($(a).attr('href'), m.url).href));
      let i = 1;
      for (const u of toc) await this.page(u, path.join(dir, safe(m.name)), 'chapter-' + i++, course);
    }
  }

  async crawlCourse(c) {
    const cdir = safe(c.name);
    const url = `${this.base}/course/view.php?id=${c.id}`;
    const html = await (await this.f(url)).text();
    const $ = cheerio.load(html);
    this.text(path.join(cdir, '_course.html'), html);
    this.media($, url, cdir, c.name);
    const mods = new Map();
    $('a[href*="/mod/"]').each((_, a) => {
      const href = $(a).attr('href') || '';
      const m = href.match(/\/mod\/(\w+)\/view\.php\?id=(\d+)/);
      if (!m || !WANTED.has(m[1]) || mods.has(m[2])) return;
      const sec = $(a).closest('li.section, [data-for="section"]');
      const sname = safe(sec.find('.sectionname, [data-for="section_title"]').first().text());
      const label = $(a).find('.instancename').first().clone().children().remove().end().text() || $(a).text();
      mods.set(m[2], { type: m[1], url: new URL(href, url).href, sec: sname, name: label });
    });
    for (const m of mods.values()) {
      if (this.stopped) return;
      this.tick(c.name + ' — ' + safe(m.name));
      const dir = path.join(cdir, m.sec === 'untitled' ? 'عام' : m.sec);
      try { await this.mod(m, dir, c.name); }
      catch (e) { if (e.message === 'LOGIN') throw e; this.stats.failed++; }
    }
  }

  async worker() {
    while (!this.stopped) {
      const t = this.queue.shift();
      if (!t) { if (!this.scanning) break; await sleep(300); continue; }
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
        const base = path.join(t.dir, safeFile(t.name || fileName(res)));
        await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(part, { flags: res.status === 206 ? 'a' : 'w' }));
        // same name from a different url: add a short hash instead of overwriting
        let rel = base;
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

  async run() {
    this.stopped = false; this.scanning = true;
    const workers = [1, 2, 3].map(() => this.worker());
    try {
      this.tick('جارٍ قراءة المنصة…');
      const courses = await this.courses(await this.sesskey());
      for (const c of courses) { if (this.stopped) break; await this.crawlCourse(c); }
      for (const [c, s] of Object.entries(this.links)) this.text(path.join(safe(c), '_links.txt'), [...s].join('\n'));
    } finally { this.scanning = false; }
    await Promise.all(workers);
    this.save(); this.tick('اكتمل');
    return this.stats.failed === 0;
  }
}
module.exports = { Crawler };
