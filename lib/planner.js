// Study planner (port of Almulzim's planner.dart): same input -> same plan, offline.
// 1) each study item gets a time estimate  2) each course has a study deadline (exam - 1 day, or the global one)
// 3) day by day, time is split between courses by urgency = priority x (minutes left / study days left)
// 4) whatever does not fit is reported as a shortfall. The plan is rebuilt from today, so missed days redistribute.
const { dOnly, dayDiff, hm } = require('./util');

const STUDY_KINDS = new Set(['video', 'pdf', 'document', 'file', 'page', 'book', 'assignment', 'quiz']);
const BASE = { video: 40, pdf: 30, document: 25, file: 15, page: 15, book: 30, assignment: 60, quiz: 30 };
const r5 = v => Math.max(5, Math.round(v / 5) * 5);

function* walk(items) { for (const i of items || []) { yield i; yield* walk(i.children); } }

function isStudyable(i) {
  if (!STUDY_KINDS.has(i.kind) || i.removed) return false;
  // a page/book that holds other study items is only a container
  if ((i.kind === 'page' || i.kind === 'book') && (i.children || []).some(c => isStudyable(c))) return false;
  return true;
}
function detectMinutes(i) {
  const m = /(\d{1,3})\s*(?:min|mins|minutes|دقيقة|دقائق)/i.exec(i.title);
  if (m) return +m[1];
  if (i.kind === 'video') {
    const h = /(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(i.title);
    if (h) { const a = +h[1], b = +h[2]; return h[3] != null ? a * 60 + b : (b >= 30 ? a + 1 : a); }
  }
  return null;
}
function estimateMinutes(i, cfg, s, st) {
  if (st && st.minutes != null) return st.minutes;
  const base = detectMinutes(i) ?? BASE[i.kind] ?? 0;
  const video = i.kind === 'video' ? s.videoFactor : 1;
  return r5(base * video * (0.7 + 0.15 * ((cfg && cfg.difficulty) || 3)));
}

// tree = courses with visible (not hidden) sections/items
function buildTasks(tree, study) {
  const out = [];
  for (const c of tree.courses) {
    if (c.removed) continue;
    const cfg = study.courseCfg[c.id] || {};
    const seen = new Set(); let n = 0;
    for (const s of c.sections) for (const i of walk(s.items)) {
      if (!isStudyable(i)) continue;
      const key = `${c.id}|${i.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const st = study.items[key];
      out.push({ key, courseId: c.id, courseTitle: c.title, section: s.title, item: i, title: i.title, kind: i.kind, order: n++,
        minutes: estimateMinutes(i, cfg, study.settings, st), done: !!(st && st.done) || i.submitted === true,
        doneAt: st && st.doneAt ? new Date(st.doneAt) : null });
    }
  }
  return out;
}

function studyUntil(courseId, courseCfg, s) {
  const exam = courseCfg[courseId] && courseCfg[courseId].exam;
  if (exam) { const d = dOnly(exam); return new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1); }
  return dOnly(s.deadline);
}
const dm = d => `${d.getDate()}/${d.getMonth() + 1}`;

function buildPlan({ tasks, courseCfg, settings: s, now }) {
  const today = dOnly(now || new Date());
  const report = { daysLeft: 0, totalMin: 0, doneMin: 0, availableMin: 0, shortfallMin: 0, extraHoursPerDay: 0, shortfallByCourse: {}, warnings: [], feasible: true, progress: 0 };
  const todo = tasks.filter(t => !t.done);
  report.doneMin = tasks.filter(t => t.done).reduce((a, t) => a + t.minutes, 0);
  report.totalMin = todo.reduce((a, t) => a + t.minutes, 0);

  let last = null;
  for (const t of todo) { const u = studyUntil(t.courseId, courseCfg, s); if (!last || u > last) last = u; }
  let doneToday = 0;
  for (const t of tasks) if (t.done && t.doneAt && +dOnly(t.doneAt) === +today) doneToday += t.minutes;

  const windowMin = s.windowEnd > s.windowStart ? s.windowEnd - s.windowStart : 0;
  const days = [];
  if (last) {
    for (let d = today; d <= last; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) {
      const want = (s.hours[d.getDay() === 0 ? 6 : d.getDay() - 1] || 0) * 60;
      const limit = windowMin > 0 && want > windowMin ? windowMin : want;
      let cap = Math.floor((limit * (s.tired ? 0.75 : 1)) / 5) * 5;
      if (!days.length) cap = Math.max(0, cap - doneToday);
      days.push({ date: d, capacity: cap, slots: [], used() { return this.slots.reduce((a, x) => a + x.minutes, 0); }, free() { return this.capacity - this.used(); } });
    }
  }
  report.daysLeft = days.length ? days.length - 1 : 0;
  report.availableMin = days.reduce((a, d) => a + d.capacity, 0);

  const rem = {}; for (const t of todo) rem[t.key] = t.minutes;
  const byCourse = {};
  for (const t of todo) (byCourse[t.courseId] ||= []).push(t);
  for (const l of Object.values(byCourse)) l.sort((a, b) => a.order - b.order);

  const lastIdx = {}, regIdx = {};
  for (const cid of Object.keys(byCourse)) {
    const u = dayDiff(today, studyUntil(cid, courseCfg, s));
    lastIdx[cid] = u;
    regIdx[cid] = u - s.bufferDays >= 0 ? u - s.bufferDays : u;
  }
  const prio = cid => (courseCfg[cid] && courseCfg[cid].priority) || 2;
  const courseRem = cid => byCourse[cid].reduce((a, t) => a + (rem[t.key] || 0), 0);

  function place(day, t, want) {
    const left = rem[t.key] || 0;
    if (left <= 0) return 0;
    let fit = Math.min(day.free(), want, left);
    if (fit <= 0) return 0;
    if (fit < 10 && fit < left) return 0; // no tiny fragments
    const ex = day.slots.find(x => x.task.key === t.key);
    if (ex) ex.minutes += fit; else day.slots.push({ task: t, minutes: fit, partial: false });
    rem[t.key] = left - fit;
    return fit;
  }
  function placeCourse(day, cid, quota) {
    let used = 0;
    for (const t of byCourse[cid]) {
      if (quota - used <= 0 || day.free() < 5) break;
      const r = rem[t.key] || 0;
      if (r <= 0) continue;
      used += place(day, t, Math.min(quota - used, r));
    }
    return used;
  }

  // pass 1: day by day, split by urgency
  for (let i = 0; i < days.length; i++) {
    const day = days[i];
    if (day.free() < 5) continue;
    const weight = {};
    for (const cid of Object.keys(byCourse)) {
      if (i > regIdx[cid]) continue;
      const r = courseRem(cid);
      if (r <= 0) continue;
      let capDays = 0;
      for (let k = i; k <= regIdx[cid] && k < days.length; k++) if (days[k].capacity >= 5) capDays++;
      weight[cid] = prio(cid) * r / Math.max(1, capDays);
    }
    const ids = Object.keys(weight).sort((a, b) => weight[b] - weight[a]);
    if (!ids.length) continue;
    const totalW = ids.reduce((a, c) => a + weight[c], 0);
    const startFree = day.free();
    for (const cid of ids) {
      let quota = Math.floor(startFree * weight[cid] / totalW);
      quota -= quota % 5;
      if (quota > 0) placeCourse(day, cid, quota);
    }
    for (const cid of ids) { if (day.free() < 5) break; placeCourse(day, cid, day.free()); }
  }
  // pass 2: spill leftovers into any free time up to each course's last study day
  const spill = todo.filter(t => (rem[t.key] || 0) > 0).sort((a, b) => (lastIdx[a.courseId] - lastIdx[b.courseId]) || (a.order - b.order));
  for (const t of spill) {
    for (let i = 0; i < days.length && i <= lastIdx[t.courseId]; i++) {
      if ((rem[t.key] || 0) <= 0) break;
      place(days[i], t, rem[t.key]);
    }
  }

  report.shortfallMin = Object.values(rem).reduce((a, b) => a + b, 0);
  for (const t of todo) if (rem[t.key] > 0) report.shortfallByCourse[t.courseTitle] = (report.shortfallByCourse[t.courseTitle] || 0) + rem[t.key];
  const capDays = days.filter(d => d.capacity > 0).length;
  if (capDays > 0) report.extraHoursPerDay = report.shortfallMin / capDays / 60;
  report.feasible = report.shortfallMin === 0;
  report.progress = report.doneMin + report.totalMin === 0 ? 0 : report.doneMin / (report.doneMin + report.totalMin);

  for (const cid of Object.keys(byCourse)) {
    const title = byCourse[cid][0].courseTitle;
    const u = studyUntil(cid, courseCfg, s);
    if (u < today) report.warnings.push(`موعد «${title}» فات أو هو اليوم وما زال فيها ${hm(courseRem(cid))} غير منجزة`);
    else if ((report.shortfallByCourse[title] || 0) > 0) report.warnings.push(`«${title}» ينقصها ${hm(report.shortfallByCourse[title])} قبل ${dm(new Date(u.getFullYear(), u.getMonth(), u.getDate() + 1))}`);
  }
  const counts = {};
  for (const d of days) for (const sl of d.slots) counts[sl.task.key] = (counts[sl.task.key] || 0) + 1;
  for (const d of days) for (const sl of d.slots) sl.partial = (counts[sl.task.key] || 0) > 1 || (rem[sl.task.key] || 0) > 0;
  return { days, report };
}
module.exports = { isStudyable, estimateMinutes, buildTasks, buildPlan, studyUntil, walk };
