// Splits a course's study items into chapters (port of chapters.dart).
// Evidence order: explicit chapter number > meaningful Moodle section > upload rhythm (batches) > baseline.
const { dayDiff } = require('./util');
const digits = s => s.replace(/[٠-٩]/g, c => '٠١٢٣٤٥٦٧٨٩'.indexOf(c));
const CH = /(?<![A-Za-z])(?:chapter|chap|ch|unit)\s*\.?\s*[-_:]?\s*(\d{1,2})|(?:الفصل|فصل|الوحدة|وحدة|الشابتر|شابتر|الباب|باب)\s*[-_:]?\s*(\d{1,2})/i;
function explicitChapter(s) { const m = CH.exec(digits(s || '')); return m ? +(m[1] || m[2]) : null; }
const generic = s => { const t = (s || '').trim().toLowerCase(); return !t || ['general', 'عام', 'عامة', 'main', 'مقدمة المقرر'].includes(t); };
const RANK = { video: 0, pdf: 1, document: 2, file: 3, page: 4, book: 5, quiz: 6, assignment: 7 };
const rank = k => (k in RANK ? RANK[k] : 9);
function bucketOf(k) { return k === 'video' ? 'المحاضرات (فيديو)' : (k === 'quiz' || k === 'assignment') ? 'واجبات واختبارات' : 'ملفات ومراجع'; }
const dm = d => `${d.getDate()}/${d.getMonth() + 1}`;

// tasks: { key, title, section, kind, order, item: { firstSeen, baseline } }
function groupChapters(tasks, gapDays = 3) {
  const useful = new Set(tasks.map(t => (t.section || '').trim()).filter(s => !generic(s))).size >= 2;
  const explicit = {}, bySection = {}, timed = [], baseline = [];
  for (const t of tasks) {
    const n = explicitChapter(t.title) ?? explicitChapter(t.section);
    if (n != null) { (explicit[n] ||= []).push(t); continue; }
    if (useful && !generic(t.section)) { (bySection[t.section.trim()] ||= []).push(t); continue; }
    if (t.item.firstSeen && !t.item.baseline) timed.push(t); else baseline.push(t);
  }
  const cmp = (a, b) => (rank(a.kind) - rank(b.kind)) || (a.order - b.order);
  const out = [];
  for (const n of Object.keys(explicit).map(Number).sort((a, b) => a - b)) out.push({ label: `الشابتر ${n}`, basis: 'explicit', tasks: explicit[n].sort(cmp) });
  for (const [k, v] of Object.entries(bySection)) out.push({ label: k, basis: 'section', tasks: v.sort(cmp) });
  timed.sort((a, b) => (new Date(a.item.firstSeen) - new Date(b.item.firstSeen)) || (a.order - b.order));
  let batch = [], count = 0;
  const flush = () => {
    if (!batch.length) return;
    count++;
    const a = new Date(batch[0].item.firstSeen), b = new Date(batch[batch.length - 1].item.firstSeen);
    out.push({ label: `فصل متوقع ${count}  (نُزّل ${dayDiff(a, b) === 0 ? dm(a) : dm(a) + ' - ' + dm(b)})`, basis: 'batch', tasks: batch.sort(cmp) });
    batch = [];
  };
  for (const t of timed) {
    if (batch.length && dayDiff(new Date(batch[batch.length - 1].item.firstSeen), new Date(t.item.firstSeen)) > gapDays) flush();
    batch.push(t);
  }
  flush();
  if (baseline.length) out.push({ label: 'مواد سابقة (قبل أول مزامنة)', basis: 'baseline', tasks: baseline.sort(cmp) });
  return out;
}
module.exports = { groupChapters, explicitChapter, bucketOf };
