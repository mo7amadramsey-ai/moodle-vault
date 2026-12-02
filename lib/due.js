// Finds the deadline / submission status written on a Moodle assignment or quiz page (port of due.dart)
const cheerio = require('cheerio');
const MONTHS = {
  january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3, april: 4, apr: 4, may: 5, june: 6, jun: 6, july: 7, jul: 7,
  august: 8, aug: 8, september: 9, sep: 9, sept: 9, october: 10, oct: 10, november: 11, nov: 11, december: 12, dec: 12,
  'يناير': 1, 'فبراير': 2, 'مارس': 3, 'أبريل': 4, 'ابريل': 4, 'مايو': 5, 'يونيو': 6, 'يوليو': 7, 'أغسطس': 8, 'اغسطس': 8,
  'سبتمبر': 9, 'أكتوبر': 10, 'اكتوبر': 10, 'نوفمبر': 11, 'ديسمبر': 12,
  'شباط': 2, 'آذار': 3, 'نيسان': 4, 'أيار': 5, 'حزيران': 6, 'تموز': 7, 'آب': 8, 'أيلول': 9,
};
const MULTI = { 'كانون الثاني': 'يناير', 'كانون الأول': 'ديسمبر', 'تشرين الأول': 'أكتوبر', 'تشرين الثاني': 'نوفمبر' };
const LABELS = ['due:', 'due date', 'due ', 'تاريخ التسليم', 'موعد التسليم', 'موعد الاستحقاق', 'مستحق',
  'closes:', 'closes', 'close:', 'will close', 'يغلق', 'يُغلق', 'ينتهي', 'إغلاق', 'closing'];

const digits = s => s.replace(/[٠-٩]/g, c => '٠١٢٣٤٥٦٧٨٩'.indexOf(c));
function plain(html) {
  const $ = cheerio.load(html);
  $('script,style,nav').remove();
  let t = digits($('body').text() || $.root().text());
  for (const [k, v] of Object.entries(MULTI)) t = t.split(k).join(v);
  return t.replace(/\s+/g, ' ');
}
const TIME = '(?:\\s*,?،?\\s*(\\d{1,2}):(\\d{2})\\s*([AaPp]\\.?[Mm]\\.?|ص|م)?)?';
const dayFirst = () => new RegExp('(\\d{1,2})\\s+([A-Za-z\\u0600-\\u06FF]+)\\s*,?،?\\s*(\\d{4})' + TIME);
const monthFirst = () => new RegExp('([A-Za-z]+)\\s+(\\d{1,2})\\s*,?\\s*(\\d{4})' + TIME);

function build(d, mon, y, hh, mm, ap) {
  const m = MONTHS[mon.toLowerCase()];
  if (!m || d < 1 || d > 31) return null;
  let h = hh == null ? 23 : +hh;
  const mi = mm == null ? 59 : +mm;
  if (ap) {
    const pm = ap.toLowerCase().startsWith('p') || ap === 'م';
    if (pm && h < 12) h += 12;
    if (!pm && h === 12) h = 0;
  }
  return new Date(+y, m - 1, d, h, mi);
}
function parseAt(s) {
  const a = dayFirst().exec(s), b = monthFirst().exec(s);
  const ra = a && build(+a[1], a[2], a[3], a[4], a[5], a[6]);
  const rb = b && build(+b[2], b[1], b[3], b[4], b[5], b[6]);
  if (ra && rb) return a.index <= b.index ? ra : rb;
  return ra || rb || null;
}
function parseDue(html) {
  const t = plain(html), low = t.toLowerCase();
  for (const l of LABELS) {
    let from = 0;
    for (;;) {
      const i = low.indexOf(l.toLowerCase(), from);
      if (i < 0) break;
      const d = parseAt(t.slice(i + l.length, Math.min(t.length, i + l.length + 90)));
      if (d) return d;
      from = i + l.length;
    }
  }
  return null;
}
// true = submitted, false = not submitted, null = unknown (only the text right after the status label is read)
function parseSubmitted(html) {
  const low = plain(html).toLowerCase();
  for (const l of ['submission status', 'حالة التسليم', 'حالة التقديم', 'حالة الإرسال']) {
    const i = low.indexOf(l);
    if (i < 0) continue;
    const w = low.slice(i + l.length, Math.min(low.length, i + l.length + 90));
    for (const n of ['no attempt', 'not submitted', 'no submissions', 'draft', 'لم يتم', 'لا توجد محاولة', 'غير مسلّم', 'غير مسلم', 'لا يوجد تسليم']) if (w.includes(n)) return false;
    for (const y of ['submitted for grading', 'submitted', 'تم التسليم', 'تم تسليم', 'تم الإرسال', 'تم تقديم']) if (w.includes(y)) return true;
  }
  return null;
}
module.exports = { parseDue, parseSubmitted };
