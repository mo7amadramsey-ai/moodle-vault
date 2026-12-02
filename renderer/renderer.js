const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const TITLES = { today: 'اليوم', plan: 'الخطة', materials: 'المواد', follow: 'المتابعة', more: 'المزيد' };
const TYPE_NAMES = { general: 'عام', playlist: 'قائمة أو مجلد', video: 'فيديو واحد' };
const KIND = { video: ['🎬', 'فيديو'], pdf: ['📕', 'PDF'], document: ['📄', 'مستند'], file: ['📎', 'ملف'], link: ['🔗', 'رابط'], assignment: ['📝', 'تكليف'], quiz: ['❓', 'اختبار'], folder: ['📁', 'مجلد'], page: ['📃', 'صفحة'], book: ['📚', 'كتاب'], forum: ['💬', 'منتدى'], other: ['•', 'أخرى'] };
const DAYS = ['الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت', 'الأحد'];
let meta, tab = 'today', type = 'general', locked = false, S = null, cfg = {}, cur = null, chap = false, shown = 7, prog = null;

const toast = t => { const e = $('toast'); e.textContent = t; e.classList.remove('hidden'); clearTimeout(toast.t); toast.t = setTimeout(() => e.classList.add('hidden'), 3500); };
const fmt = ms => { const s = Math.max(0, Math.ceil(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60, p = n => String(n).padStart(2, '0'); return (h ? h + ':' : '') + p(m) + ':' + p(x); };
const hm = m => { const h = Math.floor(m / 60), r = m % 60; return h === 0 ? `${r} د` : r === 0 ? `${h} س` : `${h} س ${r} د`; };
const fd = (iso, o) => new Date(iso).toLocaleDateString('ar', o || { weekday: 'long', day: 'numeric', month: 'long' });
const ft = iso => new Date(iso).toLocaleString('ar', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const bucketOf = k => k === 'video' ? 'المحاضرات (فيديو)' : (k === 'quiz' || k === 'assignment') ? 'واجبات واختبارات' : 'ملفات ومراجع';
const dayIn = n => n < 0 ? `متأخر ${-n} يوم` : n === 0 ? 'اليوم' : n === 1 ? 'غداً' : `بعد ${n} أيام`;
const bar = p => `<div class="bar"><i style="width:${Math.round(p * 100)}%"></i></div>`;
function* walk(items) { for (const i of items || []) { yield i; yield* walk(i.children); } }

// ---- navigation ----
function go(t) {
  tab = t; $('title').textContent = TITLES[t];
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('on', v.id === t));
  document.querySelectorAll('#nav nav button').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
  render();
}
document.querySelectorAll('#nav nav button').forEach(b => b.onclick = () => { if (b.dataset.tab !== 'materials') cur = null; go(b.dataset.tab); });
$('toMaterials').onclick = () => go('materials');

// ---- theme ----
function setTheme(t) {
  localStorage.setItem('theme', t);
  t === 'auto' ? document.documentElement.removeAttribute('data-theme') : document.documentElement.dataset.theme = t;
  document.querySelectorAll('#themes button').forEach(b => b.classList.toggle('on', b.dataset.theme === t));
}
document.querySelectorAll('#themes button').forEach(b => b.onclick = () => setTheme(b.dataset.theme));
setTheme(localStorage.getItem('theme') || 'dark');

// ---- study lock (experimental, off the main path) ----
function buildTypes() {
  const box = $('types'); box.replaceChildren();
  for (const t of Object.keys(meta.caps)) {
    const b = document.createElement('button'); b.textContent = TYPE_NAMES[t]; b.classList.toggle('on', t === type);
    b.onclick = () => { type = t; buildTypes(); }; box.appendChild(b);
  }
  $('mins').max = meta.caps[type]; $('capNote').textContent = 'أقصى مدة لهذا النوع: ' + meta.caps[type] + ' دقيقة';
}
$('startLock').onclick = async () => { const r = await api.lockStart(type, parseInt($('mins').value, 10)); if (r.error) toast(r.error); else go('today'); };
function showLock(s) {
  locked = !!s; document.body.classList.toggle('locked', locked);
  $('lockIdle').classList.toggle('hidden', locked); $('lockRun').classList.toggle('hidden', !locked);
  $('pill').classList.toggle('hidden', !locked);
  if (!s) return;
  $('clock').textContent = $('pt').textContent = fmt(s.remaining);
  $('fill').style.width = Math.round((1 - s.remaining / s.total) * 100) + '%';
  const box = $('ext'); box.replaceChildren();
  for (const m of meta.steps) { const b = document.createElement('button'); b.textContent = '+' + m + ' دقيقة'; b.disabled = m > s.room; b.onclick = async () => { const r = await api.lockExtend(m); if (r.error) toast(r.error); }; box.appendChild(b); }
  $('extNote').textContent = s.room ? 'التمديد ممكن حتى ' + s.room + ' دقيقة إضافية (' + TYPE_NAMES[s.type] + ')' : 'وصلت الجلسة إلى السقف الأعلى ولا تمديد بعده';
}
api.on('lock', showLock);
api.on('lock-finished', () => { toast('انتهت الجلسة. أحسنت ✅'); go('today'); });

// ---- more: moodle + settings + lock ----
function openMore(w) { $('moreList').classList.toggle('hidden', !!w); ['moodle', 'settings', 'lockPanel'].forEach(x => $(x).classList.toggle('hidden', x !== w)); }
document.querySelectorAll('[data-more]').forEach(b => b.onclick = () => openMore(b.dataset.more));
document.querySelectorAll('.back').forEach(b => b.onclick = () => openMore(null));
$('connect').onclick = async () => {
  const d = $('dom').value.trim();
  if (!d && !cfg.domain) return toast('اكتب دومين المنصة أولاً');
  if (d && d !== cfg.domain) { cfg = await api.begin(d); } else { api.sync(); }
  $('st').textContent = 'جارٍ التحضير…';
};
$('syncNow').onclick = () => cfg.domain ? api.sync() : toast('اربط مودل أولاً');

// ---- screens ----
function ctaCard() { return `<div class="card"><h2>ابدأ بربط مودل</h2><p class="muted">اربط منصة جامعتك مرة واحدة وسيجلب المُلزم موادك ويبني لك الخطة.</p><button data-act="gomore">ربط مودل</button></div>`; }
function emptyCard() {
  if (!cfg.domain) return ctaCard();
  if (S && S.syncing) return `<div class="card"><h2>جارٍ الاستيراد الأولي…</h2><p class="muted">${prog ? `${prog.done} / ${prog.found} ملف — ${esc(prog.msg || '')}` : 'يقرأ المنصة'}</p>${bar(prog && prog.found ? prog.done / prog.found : 0)}</div>`;
  return `<div class="card"><h2>لا بيانات بعد</h2><p class="muted">اضغط «مزامنة الآن» وسجّل دخولك مرة واحدة.</p><button data-act="sync">مزامنة الآن</button></div>`;
}
function slotRow(s) {
  const [ic] = KIND[s.kind] || KIND.other;
  return `<div class="rw ${s.done ? 'done' : ''}"><input type="checkbox" data-act="done" data-key="${esc(s.key)}" ${s.done ? 'checked' : ''}>
  <div class="t" data-act="goto" data-key="${esc(s.key)}">${ic} ${esc(s.title)}<div class="meta">${esc(s.course)}${s.partial ? ' · جزء من المهمة' : ''}</div></div><span class="meta">${hm(s.minutes)}</span></div>`;
}
function vToday() {
  if (!S || S.empty) return emptyCard();
  const p = S.plan, r = p.report, d0 = p.days[0];
  let h = S.syncing ? emptyCard() : '';
  h += `<div class="card"><div style="display:flex;justify-content:space-between"><b>التقدم الكلي</b><span>${Math.round(r.progress * 100)}%</span></div>${bar(r.progress)}<div class="meta">متبقٍ ${hm(r.totalMin)} · ${r.daysLeft} يوم دراسة · ${fd(new Date().toISOString(), { weekday: 'long', day: 'numeric', month: 'long' })}</div></div>`;
  r.warnings.forEach(w => h += `<div class="card warn">${esc(w)}</div>`);
  if (!r.feasible) h += `<div class="card warn">لا يتسع الوقت لـ ${hm(r.shortfallMin)} — تحتاج حوالي ${r.extraHoursPerDay.toFixed(1)} ساعة إضافية يومياً، أو غيّر الموعد في المزيد ← الإعدادات.</div>`;
  h += `<div class="card"><h2>مهام اليوم ${d0 ? `<span class="meta">(${hm(d0.used)} من ${hm(d0.capacity)})</span>` : ''}</h2>${d0 && d0.slots.length ? d0.slots.map(slotRow).join('') : '<div class="meta">لا مهام مجدولة لليوم.</div>'}</div>`;
  if (S.exams.length) h += `<div class="card"><h2>الامتحانات</h2>${S.exams.map(e => `<div class="rw"><div class="t" style="cursor:default">${esc(e.courseTitle)}<div class="meta">${fd(e.date)}</div></div><b class="${e.days <= 3 ? 'bad' : ''}">${dayIn(e.days)}</b></div>`).join('')}</div>`;
  if (S.deadlines.length) h += `<div class="card"><h2>مواعيد التسليم</h2>${S.deadlines.slice(0, 8).map(d => `<div class="rw"><div class="t" data-act="goto" data-key="${esc(d.key)}">${(KIND[d.kind] || KIND.other)[0]} ${esc(d.title)}<div class="meta">${esc(d.course)} · ${ft(d.due)}</div></div><b class="${d.days < 0 ? 'bad' : ''}">${dayIn(d.days)}</b></div>`).join('')}</div>`;
  if (S.news.length) h += `<div class="card"><h2>جديد من المنصة <button class="ic" data-act="seenall">تمت المشاهدة للكل</button></h2>${S.news.slice(0, 12).map(n => `<div class="rw"><div class="t" data-act="goto" data-key="${esc(n.key)}">${(KIND[n.kind] || KIND.other)[0]} ${esc(n.title)}<div class="meta">${esc(n.course)}</div></div><span class="chip ${n.updated ? 'up' : 'new'}">${n.updated ? 'محدّث' : 'جديد'}</span></div>`).join('')}</div>`;
  return h;
}
function vPlan() {
  if (!S || S.empty) return emptyCard();
  const p = S.plan, r = p.report;
  let h = `<div class="card"><div class="cgrid"><div><div class="meta">متبقٍ</div><b>${hm(r.totalMin)}</b></div><div><div class="meta">متاح</div><b>${hm(r.availableMin)}</b></div>
   <div><div class="meta">أيام الدراسة</div><b>${r.daysLeft}</b></div><div><div class="meta">العجز</div><b class="${r.feasible ? 'ok' : 'bad'}">${r.feasible ? 'لا يوجد' : hm(r.shortfallMin)}</b></div></div>
   <p class="meta">الخطة تُعاد من اليوم دائماً، فأي يوم فاتك يُوزَّع تلقائياً على الأيام التالية. تُبنى من الفيديوهات والملفات والواجبات والاختبارات.</p></div>`;
  r.warnings.forEach(w => h += `<div class="card warn">${esc(w)}</div>`);
  const days = p.days.filter(d => d.capacity > 0 || d.slots.length);
  days.slice(0, shown).forEach(d => {
    h += `<div class="card"><div style="display:flex;justify-content:space-between"><b>${fd(d.date)}</b><span class="meta">${hm(d.used)} من ${hm(d.capacity)}</span></div>${bar(d.capacity ? d.used / d.capacity : 0)}
    ${d.slots.length ? d.slots.map(slotRow).join('') : '<div class="meta">يوم احتياطي</div>'}</div>`;
  });
  if (days.length > shown) h += `<button class="ghost" data-act="more">عرض المزيد (${days.length - shown})</button>`;
  return h;
}
function vCourses() {
  if (!S || S.empty) return emptyCard();
  const list = S.courses.filter(c => S.settings.showHidden || !c.hidden);
  return `<div class="cgrid">${list.map(c => `<div class="card cc ${c.hidden ? 'dim' : ''}" data-act="course" data-id="${esc(c.id)}">
   <b>${esc(c.title)}</b>${c.removed ? '<span class="chip rm">محذوفة من المنصة</span>' : ''}${c.newCount ? `<span class="chip new">${c.newCount} جديد</span>` : ''}
   <div class="meta" style="margin:8px 0 6px">${c.progress.done} / ${c.progress.total} منجز${c.cfg.exam ? ' · الامتحان ' + fd(c.cfg.exam, { day: 'numeric', month: 'short' }) : ''}</div>${bar(c.progress.total ? c.progress.done / c.progress.total : 0)}</div>`).join('')}</div>`;
}
function itemRow(it, parent, sibs, depth) {
  const [ic] = KIND[it.kind] || KIND.other, ids = esc(sibs.map(s => s.id).join(',')), d = `data-key="${esc(it.key)}" data-parent="${esc(parent)}" data-ids="${ids}" data-id="${esc(it.id)}"`;
  const late = it.due && !it.done && new Date(it.due) < new Date();
  let h = `<div class="rw ${it.hidden ? 'dim' : ''} ${it.done ? 'done' : ''}" style="padding-inline-start:${depth * 22 + 4}px">
   ${it.studyable ? `<input type="checkbox" data-act="done" data-key="${esc(it.key)}" ${it.done ? 'checked' : ''} ${it.submitted === true ? 'disabled title="سُلّم على المنصة"' : ''}>` : '<span style="width:18px"></span>'}
   <div class="t" data-act="open" data-local="${esc(it.local || '')}" data-url="${esc(it.url)}" ${d}>${it.pinned ? '📌 ' : ''}${ic} ${esc(it.title)}
     ${it.isNew ? '<span class="chip new">جديد</span>' : ''}${it.isUpdated ? '<span class="chip up">محدّث</span>' : ''}${it.removed ? '<span class="chip rm">محذوف من المنصة</span>' : ''}${it.local ? '<span class="chip loc">محمّل</span>' : ''}${it.hidden ? '<span class="chip">مخفي</span>' : ''}
     ${it.due ? `<span class="chip ${late ? 'late' : ''}">${ft(it.due)}</span>` : ''}</div>
   ${it.studyable ? `<span class="meta" data-act="minutes" ${d} style="cursor:pointer" title="عدّل الوقت المقدّر">${hm(it.minutes)}</span>` : ''}
   <span class="acts"><button class="ic" data-act="rename" data-scope="items" ${d} data-cur="${esc(it.title)}" title="إعادة تسمية">✎</button>
   <button class="ic" data-act="hide" data-scope="items" ${d} data-on="${it.hidden ? '' : '1'}" title="${it.hidden ? 'إظهار' : 'إخفاء'}">${it.hidden ? '👁' : '🙈'}</button>
   <button class="ic" data-act="pin" ${d} data-on="${it.pinned ? '' : '1'}" title="تثبيت">📌</button>
   <button class="ic" data-act="note" ${d} data-cur="${esc(it.note)}" title="ملاحظة">📝</button>
   <button class="ic" data-act="up" ${d}>▲</button><button class="ic" data-act="down" ${d}>▼</button></span></div>`;
  if (it.note) h += `<div class="note" style="padding-inline-start:${depth * 22 + 36}px">📝 ${esc(it.note)}</div>`;
  it.children.forEach(c => h += itemRow(c, 'i:' + it.key, it.children, depth + 1));
  return h;
}
function vCourse() {
  const c = S.courses.find(x => x.id === cur); if (!c) { cur = null; return vCourses(); }
  const f = c.cfg, ids = esc(c.sections.map(s => s.id).join(','));
  let h = `<div class="tools"><button class="ghost" data-act="back">رجوع</button><h2 style="margin:0">${esc(c.title)}</h2>
   <button class="ic" data-act="rename" data-scope="courses" data-key="${esc(c.id)}" data-cur="${esc(c.title)}">✎</button>
   <button class="ic" data-act="hide" data-scope="courses" data-key="${esc(c.id)}" data-on="${c.hidden ? '' : '1'}">${c.hidden ? '👁 إظهار' : '🙈 إخفاء'}</button></div>
  <div class="card tools"><label>الأولوية <select data-cfg="priority" data-course="${esc(c.id)}">${[[1, 'منخفضة'], [2, 'عادية'], [3, 'عالية']].map(([v, l]) => `<option value="${v}" ${f.priority === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
   <label>الصعوبة <select data-cfg="difficulty" data-course="${esc(c.id)}">${[1, 2, 3, 4, 5].map(v => `<option ${f.difficulty === v ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
   <label>تاريخ الامتحان <input type="date" data-cfg="exam" data-course="${esc(c.id)}" value="${f.exam ? f.exam.slice(0, 10) : ''}"></label>
   <button class="ghost sm" data-act="chap">${chap ? 'عرض حسب الأقسام' : 'عرض حسب الفصول'}</button></div>`;
  if (chap) {
    const byId = new Map(); for (const s of c.sections) for (const i of walk(s.items)) byId.set(i.id, i);
    c.chapters.forEach(g => {
      h += `<div class="sec">${esc(g.label)}</div><div class="card">`;
      const buckets = {}; g.ids.forEach(id => { const it = byId.get(id); if (it) (buckets[bucketOf(it.kind)] ||= []).push(it); });
      Object.entries(buckets).forEach(([b, arr]) => { h += `<div class="meta" style="margin-top:6px">${b}</div>` + arr.map(it => itemRow({ ...it, children: [] }, '', [it], 0)).join(''); });
      h += '</div>';
    });
    return h;
  }
  c.sections.forEach(s => {
    const sd = `data-key="${esc(s.skey)}" data-parent="c:${esc(c.id)}" data-ids="${ids}" data-id="${esc(s.id)}"`;
    h += `<div class="sec ${s.hidden ? 'dim' : ''}">${esc(s.title)}
     <span class="acts" style="display:flex"><button class="ic" data-act="rename" data-scope="sections" ${sd} data-cur="${esc(s.title)}">✎</button>
     <button class="ic" data-act="hide" data-scope="sections" ${sd} data-on="${s.hidden ? '' : '1'}">${s.hidden ? '👁' : '🙈'}</button>
     <button class="ic" data-act="up" ${sd}>▲</button><button class="ic" data-act="down" ${sd}>▼</button></span></div>
     <div class="card">${s.items.length ? s.items.map(i => itemRow(i, 's:' + s.skey, s.items, 0)).join('') : '<div class="meta">لا عناصر.</div>'}</div>`;
  });
  return h;
}
function vStudySettings() {
  const s = S && S.settings; if (!s) return '<p class="muted">اربط مودل أولاً.</p>';
  return `<div class="tools"><label>آخر يوم دراسة (للمواد بلا تاريخ امتحان) <input type="date" data-set="deadline" value="${s.deadline.slice(0, 10)}"></label>
   <label>أيام احتياطية قبل الامتحان <input type="number" min="0" max="10" data-set="bufferDays" value="${s.bufferDays}" style="width:70px"></label>
   <label>معامل وقت الفيديو <input type="number" step="0.1" min="1" max="3" data-set="videoFactor" value="${s.videoFactor}" style="width:80px"></label>
   <label><input type="checkbox" data-set="tired" ${s.tired ? 'checked' : ''}> متعب اليوم (السعة ×0.75)</label>
   <label><input type="checkbox" data-set="showHidden" ${s.showHidden ? 'checked' : ''}> إظهار المواد المخفية في قائمة المواد</label></div>
   <h3>ساعات الدراسة في كل يوم</h3><div class="hrs">${DAYS.map((d, i) => `<label>${d}<input type="number" step="0.5" min="0" max="16" data-hours="${i}" value="${s.hours[i]}"></label>`).join('')}</div>`;
}

function render() {
  const top = document.querySelector('main').scrollTop;
  if (tab === 'today') $('todayBody').innerHTML = vToday();
  else if (tab === 'plan') $('planBody').innerHTML = vPlan();
  else if (tab === 'materials') $('matBody').innerHTML = cur ? vCourse() : vCourses();
  else if (tab === 'more') $('studySet').innerHTML = vStudySettings();
  document.querySelector('main').scrollTop = top;
  renderSync();
}
function renderSync() {
  const syncing = S && S.syncing;
  $('syncBox').innerHTML = (syncing && prog ? `<div>${prog.done} / ${prog.found} ملف</div>${bar(prog.found ? prog.done / prog.found : 0)}<div style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(prog.msg || '')}</div>`
    : syncing ? '<div>جارٍ المزامنة…</div>' : `<div>${S && S.lastSync ? 'آخر مزامنة: ' + ft(S.lastSync) : 'لم تتم مزامنة بعد'}</div>`)
    + `<button class="ghost sm" data-act="sync" ${syncing || !cfg.domain ? 'disabled' : ''}>مزامنة الآن</button>`;
}

// ---- dialog ----
function ask(title, value, multi) {
  return new Promise(res => {
    const dlg = $('dlg'); $('dt').textContent = title; const dv = $('dv'); dv.value = value || ''; dv.rows = multi ? 4 : 1;
    dlg.returnValue = ''; dlg.onclose = () => res(dlg.returnValue === 'ok' ? dv.value.trim() : null);
    dlg.showModal(); dv.focus();
  });
}
async function act(op) { S = await api.act(op); render(); }

// ---- events ----
document.addEventListener('click', async e => {
  const el = e.target.closest('[data-act]'); if (!el) return;
  const d = el.dataset, a = d.act;
  if (a === 'gomore') { go('more'); openMore('moodle'); return; }
  if (a === 'sync') return cfg.domain ? api.sync() : (go('more'), openMore('moodle'));
  if (a === 'more') { shown += 7; return render(); }
  if (a === 'course') { cur = d.id; return render(); }
  if (a === 'back') { cur = null; return render(); }
  if (a === 'chap') { chap = !chap; return render(); }
  if (a === 'seenall') return act({ t: 'seen', keys: S.news.map(n => n.key) });
  if (a === 'goto') { cur = d.key.split('|')[0]; go('materials'); const t = document.querySelector(`[data-key="${CSS.escape(d.key)}"]`); if (t) t.scrollIntoView({ block: 'center' }); return; }
  if (a === 'open') { if (d.key) act({ t: 'seen', keys: [d.key] }); const r = await api.open({ local: d.local, url: d.url }); if (r === 'NOVIEW') toast('هذا النوع لا يُعرض داخل التطبيق أثناء القفل'); return; }
  if (a === 'rename') { const v = await ask('الاسم الجديد (فارغ = الاسم الأصلي)', d.cur); if (v !== null && v !== (d.cur || '')) act({ t: 'overlay', scope: d.scope, key: d.key, patch: { title: v } }); return; }
  if (a === 'hide') return act({ t: 'overlay', scope: d.scope, key: d.key, patch: { hidden: !!d.on } });
  if (a === 'pin') return act({ t: 'overlay', scope: 'items', key: d.key, patch: { pinned: !!d.on } });
  if (a === 'note') { const v = await ask('ملاحظتك', d.cur, true); if (v !== null) act({ t: 'overlay', scope: 'items', key: d.key, patch: { note: v } }); return; }
  if (a === 'up' || a === 'down') return act({ t: 'move', parent: d.parent, ids: d.ids.split(','), id: d.id, dir: a === 'up' ? -1 : 1 });
  if (a === 'minutes') { const v = await ask('الوقت المقدّر بالدقائق (فارغ = تلقائي)', ''); if (v !== null) act({ t: 'minutes', key: d.key, minutes: parseInt(v, 10) || 0 }); }
});
document.addEventListener('change', e => {
  const el = e.target;
  if (el.dataset.act === 'done') return act({ t: 'done', key: el.dataset.key, done: el.checked });
  if (el.dataset.cfg) { const k = el.dataset.cfg; let v = el.value; if (k === 'exam') v = v ? new Date(v + 'T12:00:00').toISOString() : null; else v = +v; return act({ t: 'cfg', courseId: el.dataset.course, patch: { [k]: v } }); }
  if (el.dataset.hours != null) { const h = S.settings.hours.slice(); h[+el.dataset.hours] = Math.max(0, +el.value || 0); return act({ t: 'settings', patch: { hours: h } }); }
  if (el.dataset.set) { const k = el.dataset.set; const v = el.type === 'checkbox' ? el.checked : k === 'deadline' ? new Date(el.value + 'T12:00:00').toISOString() : +el.value; return act({ t: 'settings', patch: { [k]: v } }); }
});

api.on('progress', p => {
  prog = p;
  $('pfill').style.width = (p.found ? Math.round(p.done / p.found * 100) : 0) + '%';
  $('cnt').textContent = p.done + ' / ' + p.found + ' ملف' + (p.failed ? ' — فشل ' + p.failed : '');
  if (p.msg) $('cur').textContent = p.msg; $('st').textContent = 'جارٍ التحميل في الخلفية…';
  renderSync(); if (S && S.empty && tab !== 'more') render();
});
api.on('state', s => { S = s; if (s && !s.syncing) { prog = null; $('st').textContent = 'اكتملت المزامنة ✅'; } render(); });
api.on('error', e => { if (S) S.syncing = false; $('st').textContent = 'تعذّر المتابعة: ' + e; renderSync(); });

(async () => {
  meta = await api.lockMeta(); buildTypes(); showLock(await api.lockGet());
  cfg = await api.cfg(); if (cfg.domain) $('dom').value = cfg.domain;
  S = await api.state(); go('today');
})();
