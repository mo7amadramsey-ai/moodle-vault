const $ = id => document.getElementById(id);
const show = id => document.querySelectorAll('.screen').forEach(s => s.classList.toggle('on', s.id === id));
let cwd = '';

async function browse(rel) {
  cwd = rel; $('path').textContent = rel || 'المكتبة';
  const ul = $('list'); ul.innerHTML = '';
  for (const i of await api.ls(rel)) {
    const li = document.createElement('li');
    li.textContent = (i.dir ? '📁 ' : '📄 ') + i.name;
    li.onclick = () => (i.dir ? browse(i.rel) : api.open(i.rel));
    ul.appendChild(li);
  }
  show('library');
}

api.cfg().then(c => { if (c.domain) { $('go').textContent = 'متابعة'; $('dom').value = c.domain; } });
$('go').onclick = async () => { const c = await api.cfg(); if (c.domain) { show('progress'); api.resume(); } else show('domain'); };
$('login').onclick = () => { if ($('dom').value.trim()) { api.begin($('dom').value); show('progress'); } };
$('lib').onclick = () => browse('');
$('back').onclick = () => { const p = cwd.split(/[\\/]/).slice(0, -1).join('/'); cwd ? browse(p) : show('progress'); };

api.on('progress', p => {
  $('fill').style.width = (p.found ? Math.round(p.done / p.found * 100) : 0) + '%';
  $('cnt').textContent = `${p.done} / ${p.found} ملف` + (p.failed ? ` — فشل ${p.failed}` : '');
  if (p.msg) $('cur').textContent = p.msg;
  $('st').textContent = 'جارٍ التحميل في الخلفية…';
});
api.on('done', d => { $('st').textContent = d.ok ? 'اكتمل التحميل ✅' : 'اكتمل جزئياً — ستُعاد المحاولة تلقائياً عند توفر الإنترنت'; });
api.on('error', e => { $('st').textContent = 'تعذّر المتابعة: ' + e; });
