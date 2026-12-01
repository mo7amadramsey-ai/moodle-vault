const $ = id => document.getElementById(id);
const TITLES = { today: 'اليوم', plan: 'الخطة', materials: 'المواد', follow: 'المتابعة', more: 'المزيد' };
const TYPE_NAMES = { general: 'عام', playlist: 'قائمة أو مجلد', video: 'فيديو واحد' };
let meta, tab = 'today', cwd = '', type = 'general', locked = false;

const toast = t => { const e = $('toast'); e.textContent = t; e.classList.remove('hidden'); clearTimeout(toast.t); toast.t = setTimeout(() => e.classList.add('hidden'), 3500); };
const fmt = ms => { const s = Math.max(0, Math.ceil(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60, p = n => String(n).padStart(2, '0'); return (h ? h + ':' : '') + p(m) + ':' + p(x); };

function go(t) {
  tab = t; $('title').textContent = TITLES[t];
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('on', v.id === t));
  document.querySelectorAll('#nav nav button').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
  if (t === 'materials') browse(cwd); if (t === 'today') refreshStats();
}
document.querySelectorAll('#nav nav button').forEach(b => b.onclick = () => go(b.dataset.tab));
$('toMaterials').onclick = () => go('materials');
$('ctaGo').onclick = () => { go('more'); openMore('moodle'); };

// ---- theme ----
function setTheme(t) {
  localStorage.setItem('theme', t);
  t === 'auto' ? document.documentElement.removeAttribute('data-theme') : document.documentElement.dataset.theme = t;
  document.querySelectorAll('#themes button').forEach(b => b.classList.toggle('on', b.dataset.theme === t));
}
document.querySelectorAll('#themes button').forEach(b => b.onclick = () => setTheme(b.dataset.theme));
setTheme(localStorage.getItem('theme') || 'dark');

// ---- materials ----
const ICONS = { pdf: '📕', mp4: '🎬', mkv: '🎬', webm: '🎬', mov: '🎬', mp3: '🎧', docx: '📝', doc: '📝', pptx: '📊', ppt: '📊', xlsx: '📈', xls: '📈', png: '🖼', jpg: '🖼', jpeg: '🖼', txt: '📄', html: '📄', zip: '🗜' };
async function browse(rel) {
  cwd = rel || ''; $('path').textContent = cwd ? cwd.split(/[\\/]/).pop() : 'المواد';
  $('back').classList.toggle('hidden', !cwd);
  const ul = $('list'); ul.replaceChildren();
  const items = (await api.ls(cwd)).filter(i => !i.name.startsWith('_'));
  if (!items.length) { const li = document.createElement('li'); li.textContent = 'لا توجد مواد بعد. اربط مودل من «المزيد».'; ul.appendChild(li); }
  for (const i of items.sort((a, b) => b.dir - a.dir || a.name.localeCompare(b.name, 'ar', { numeric: true }))) {
    const li = document.createElement('li');
    li.textContent = (i.dir ? '📁' : ICONS[i.name.split('.').pop().toLowerCase()] || '📄') + '  ' + i.name;
    li.onclick = async () => { if (i.dir) return browse(i.rel); if (await api.open(i.rel) === 'NOVIEW') toast('هذا النوع لا يُعرض داخل التطبيق أثناء القفل بعد'); };
    ul.appendChild(li);
  }
}
$('back').onclick = () => browse(cwd.split(/[\\/]/).slice(0, -1).join('/'));

// ---- today: stats + study lock ----
async function refreshStats() { const s = await api.stats(); $('sCourses').textContent = s.courses; $('sFiles').textContent = s.files; $('cta').classList.toggle('hidden', !!(await api.cfg()).domain); }

function buildTypes() {
  const box = $('types'); box.replaceChildren();
  for (const t of Object.keys(meta.caps)) {
    const b = document.createElement('button'); b.textContent = TYPE_NAMES[t]; b.classList.toggle('on', t === type);
    b.onclick = () => { type = t; buildTypes(); }; box.appendChild(b);
  }
  $('mins').max = meta.caps[type]; $('capNote').textContent = 'أقصى مدة لهذا النوع: ' + meta.caps[type] + ' دقيقة';
}
$('startLock').onclick = async () => { const r = await api.lockStart(type, parseInt($('mins').value, 10)); if (r.error) toast(r.error); };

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

// ---- more: moodle + settings ----
function openMore(w) { $('moreList').classList.toggle('hidden', !!w); ['moodle', 'settings'].forEach(x => $(x).classList.toggle('hidden', x !== w)); }
document.querySelectorAll('[data-more]').forEach(b => b.onclick = () => openMore(b.dataset.more));
document.querySelectorAll('.back').forEach(b => b.onclick = () => openMore(null));
$('connect').onclick = async () => {
  const c = await api.cfg(), d = $('dom').value.trim();
  if (!d && !c.domain) return toast('اكتب دومين المنصة أولاً');
  d && d !== c.domain ? api.begin(d) : api.resume(); $('st').textContent = 'جارٍ التحضير…';
};
api.on('progress', p => {
  $('pfill').style.width = (p.found ? Math.round(p.done / p.found * 100) : 0) + '%';
  $('cnt').textContent = p.done + ' / ' + p.found + ' ملف' + (p.failed ? ' — فشل ' + p.failed : '');
  if (p.msg) $('cur').textContent = p.msg; $('st').textContent = 'جارٍ التحميل في الخلفية…';
});
api.on('done', d => { $('st').textContent = d.ok ? 'اكتملت المزامنة ✅' : 'اكتملت جزئياً. ستُعاد المحاولة تلقائياً عند توفر الإنترنت'; refreshStats(); });
api.on('error', e => { $('st').textContent = 'تعذّر المتابعة: ' + e; });

(async () => {
  meta = await api.lockMeta(); buildTypes(); showLock(await api.lockGet());
  const c = await api.cfg(); if (c.domain) $('dom').value = c.domain;
  go('today');
})();
