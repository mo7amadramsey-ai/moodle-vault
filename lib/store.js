// Two layers on disk, per Moodle host:
//   db.json     = content crawled from Moodle (Course > Section > Item > children), merged on every sync
//   study.json  = YOUR layer: renames, hidden, pinned, notes, order, done flags, planner settings (sync never touches it)
const fs = require('fs');
const path = require('path');
const { dOnly, dayDiff } = require('./util');
const { isStudyable, estimateMinutes, buildTasks, buildPlan, walk } = require('./planner');
const { groupChapters } = require('./chapters');

const read = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const write = (f, o) => { fs.mkdirSync(path.dirname(f), { recursive: true }); const t = f + '.tmp'; fs.writeFileSync(t, JSON.stringify(o)); fs.renameSync(t, f); };

function defaultStudy() {
  const d = new Date(); d.setDate(d.getDate() + 14);
  return { settings: { deadline: d.toISOString(), hours: [4, 4, 4, 4, 4, 4, 4], bufferDays: 2, videoFactor: 1.5, tired: false, windowStart: 480, windowEnd: 1320, showHidden: false },
    courseCfg: {}, items: {}, seen: {}, overlay: { items: {}, sections: {}, courses: {}, order: {} } };
}

const itemHash = i => [i.title, i.url, i.due || '', i.kind].join('|');

// Merge a fresh crawl into the stored tree: keeps firstSeen, flags changes, keeps items deleted on the platform
function merge(old, fresh, now) {
  const first = !old || !(old.courses || []).length;
  const oldCourses = new Map((old && old.courses || []).map(c => [c.id, c]));
  const out = [], done = new Set();
  for (const c of fresh.courses) {
    const oc = oldCourses.get(c.id);
    done.add(c.id);
    if (!c.ok) { out.push(oc || { id: c.id, title: c.title, sections: [] }); continue; } // failed scan: keep what we had
    const oldById = new Map();
    if (oc) for (const s of oc.sections) for (const i of walk(s.items)) oldById.set(i.id, i);
    const freshIds = new Set();
    for (const s of c.sections) for (const i of walk(s.items)) freshIds.add(i.id);
    for (const s of c.sections) for (const i of [...walk(s.items)]) {
      const o = oldById.get(i.id);
      if (o) {
        i.firstSeen = o.firstSeen; i.baseline = o.baseline;
        i.changedAt = o.hash !== itemHash(i) ? now : o.changedAt;
        for (const oc2 of o.children || []) if (!freshIds.has(oc2.id)) i.children.push({ ...oc2, removed: true });
      } else { i.firstSeen = now; i.baseline = first; }
      i.hash = itemHash(i);
    }
    if (oc) for (const os of oc.sections) for (const o of os.items) {
      if (freshIds.has(o.id)) continue;
      let sec = c.sections.find(s => s.key === os.key);
      if (!sec) { sec = { key: os.key, title: os.title, items: [] }; c.sections.push(sec); }
      sec.items.push({ ...o, removed: true });
    }
    out.push({ id: c.id, title: c.title, sections: c.sections });
  }
  for (const [id, oc] of oldCourses) if (!done.has(id)) out.push({ ...oc, removed: true });
  return { base: fresh.base || (old && old.base), courses: out, lastSync: now };
}

// ---- overlay: apply the user's layer on top of the crawled tree ----
function sortList(list, orderIds) {
  const idx = new Map((orderIds || []).map((id, i) => [id, i]));
  return list.map((x, i) => [x, i]).sort((a, b) => {
    const pa = a[0].pinned ? 0 : 1, pb = b[0].pinned ? 0 : 1;
    if (pa !== pb) return pa - pb;
    const ia = idx.has(a[0].id) ? idx.get(a[0].id) : 1e6 + a[1], ib = idx.has(b[0].id) ? idx.get(b[0].id) : 1e6 + b[1];
    return ia - ib;
  }).map(x => x[0]);
}
function decorate(i, ckey, st, manifest, includeHidden) {
  const ov = st.overlay, key = `${ckey}|${i.id}`, o = ov.items[key] || {};
  if (o.hidden && !includeHidden) return null;
  const kids = sortList(i.children.map(c => decorate(c, ckey, st, manifest, includeHidden)).filter(Boolean), ov.order['i:' + key]);
  const m = i.fileUrl ? manifest[i.fileUrl] : null;
  const seenAt = st.seen[key];
  const node = { ...i, key, title: o.title || i.title, orig: i.title, hidden: !!o.hidden, pinned: !!o.pinned, note: o.note || '',
    local: m && m.status === 'done' ? m.file : null, children: kids,
    isNew: !i.baseline && !seenAt && !i.removed, isUpdated: !!(i.changedAt && seenAt && seenAt < i.changedAt) };
  node.studyable = isStudyable(node);
  return node;
}
function visibleTree(db, st, manifest, includeHidden) {
  const ov = st.overlay;
  const courses = db.courses.map(c => {
    const co = ov.courses[c.id] || {};
    if (co.hidden && !includeHidden) return null;
    const secs = c.sections.map(s => {
      const so = ov.sections[`${c.id}|${s.key}`] || {};
      if (so.hidden && !includeHidden) return null;
      const items = sortList(s.items.map(i => decorate(i, c.id, st, manifest, includeHidden)).filter(Boolean), ov.order[`s:${c.id}|${s.key}`]);
      return { key: s.key, id: s.key, skey: `${c.id}|${s.key}`, title: so.title || s.title, orig: s.title, hidden: !!so.hidden, items };
    }).filter(Boolean);
    return { id: c.id, title: co.title || c.title, orig: c.title, hidden: !!co.hidden, removed: !!c.removed, sections: sortList(secs, ov.order['c:' + c.id]) };
  }).filter(Boolean);
  return { courses };
}

class Store {
  constructor(dir) {
    this.dir = dir;
    this.dbf = path.join(dir, 'db.json'); this.sf = path.join(dir, 'study.json'); this.mf = path.join(dir, 'manifest.json');
    this.db = read(this.dbf, { courses: [] });
    this.study = { ...defaultStudy(), ...read(this.sf, {}) };
    this.study.settings = { ...defaultStudy().settings, ...this.study.settings };
    this.study.overlay = { ...defaultStudy().overlay, ...this.study.overlay };
    this.study.seen = this.study.seen || {};
  }
  saveStudy() { write(this.sf, this.study); }
  mergeFresh(fresh) { this.db = merge(this.db, fresh, new Date().toISOString()); write(this.dbf, this.db); }

  act(op) {
    const st = this.study, ov = st.overlay, now = new Date().toISOString();
    switch (op.t) {
      case 'done': st.items[op.key] = { ...st.items[op.key], done: !!op.done, doneAt: op.done ? now : null }; break;
      case 'minutes': st.items[op.key] = { ...st.items[op.key], minutes: op.minutes > 0 ? Math.round(op.minutes) : null }; break;
      case 'overlay': {
        const bag = ov[op.scope]; const cur = { ...bag[op.key], ...op.patch };
        for (const k of Object.keys(cur)) if (cur[k] === '' || cur[k] === false || cur[k] == null) delete cur[k];
        if (Object.keys(cur).length) bag[op.key] = cur; else delete bag[op.key];
        break;
      }
      case 'move': {
        const ids = op.ids.slice(), i = ids.indexOf(op.id), j = i + op.dir;
        if (i < 0 || j < 0 || j >= ids.length) break;
        [ids[i], ids[j]] = [ids[j], ids[i]];
        ov.order[op.parent] = ids;
        break;
      }
      case 'cfg': st.courseCfg[op.courseId] = { ...st.courseCfg[op.courseId], ...op.patch }; break;
      case 'settings': st.settings = { ...st.settings, ...op.patch }; break;
      case 'seen': for (const k of op.keys) st.seen[k] = now; break;
    }
    this.saveStudy();
  }

  state(extra = {}) {
    const st = this.study, db = this.db, manifest = read(this.mf, {});
    const base = { ...extra, domain: db.base, settings: st.settings, lastSync: db.lastSync || null };
    if (!db.courses.length) return { ...base, empty: true };
    const full = visibleTree(db, st, manifest, true);
    const planTree = visibleTree(db, st, manifest, false);
    const tasks = buildTasks(planTree, st);
    const plan = buildPlan({ tasks, courseCfg: st.courseCfg, settings: st.settings });
    const taskByKey = new Map(tasks.map(t => [t.key, t]));
    const today = dOnly(new Date());

    const courses = full.courses.map(c => {
      const ct = tasks.filter(t => t.courseId === c.id);
      const flat = []; for (const s of c.sections) for (const i of walk(s.items)) flat.push(i);
      for (const i of flat) if (i.studyable) { const t = taskByKey.get(i.key); i.done = t ? t.done : !!(st.items[i.key] && st.items[i.key].done) || i.submitted === true; i.minutes = t ? t.minutes : estimateMinutes(i, st.courseCfg[c.id], st.settings, st.items[i.key]); }
      return { ...c, cfg: { priority: 2, difficulty: 3, exam: null, ...st.courseCfg[c.id] },
        progress: { done: ct.filter(t => t.done).length, total: ct.length },
        newCount: flat.filter(i => i.isNew || i.isUpdated).length,
        chapters: groupChapters(ct).map(g => ({ label: g.label, basis: g.basis, ids: g.tasks.map(t => t.item.id) })) };
    });

    const deadlines = [], news = [], exams = [];
    for (const c of courses) {
      if (c.hidden || c.removed) continue;
      if (c.cfg.exam) exams.push({ courseTitle: c.title, date: c.cfg.exam, days: dayDiff(today, c.cfg.exam) });
      for (const s of c.sections) for (const i of walk(s.items)) {
        if ((i.kind === 'assignment' || i.kind === 'quiz') && i.due && !i.done && !i.removed) deadlines.push({ key: i.key, title: i.title, course: c.title, kind: i.kind, due: i.due, days: dayDiff(today, i.due) });
        if ((i.isNew || i.isUpdated) && !i.hidden) news.push({ key: i.key, title: i.title, course: c.title, kind: i.kind, updated: i.isUpdated });
      }
    }
    deadlines.sort((a, b) => new Date(a.due) - new Date(b.due));
    exams.sort((a, b) => new Date(a.date) - new Date(b.date));

    return { ...base, courses, deadlines, news, exams, plan: {
      report: plan.report,
      days: plan.days.map(d => ({ date: d.date.toISOString(), capacity: d.capacity, used: d.used(),
        slots: d.slots.map(s => ({ key: s.task.key, title: s.task.title, course: s.task.courseTitle, kind: s.task.kind, minutes: s.minutes, partial: s.partial, done: s.task.done })) })) } };
  }
}
module.exports = { Store, merge, defaultStudy };
