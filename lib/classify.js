// Decides the kind of an item from its URL (port of Almulzim's classify.dart)
const VIDEO = new Set(['mp4', 'webm', 'mov', 'mkv', 'm4v', 'avi', 'wmv']);
const DOC = new Set(['doc', 'docx', 'ppt', 'pptx', 'pps', 'ppsx', 'xls', 'xlsx', 'csv', 'txt', 'rtf', 'odt', 'odp']);
const FILE = new Set(['zip', 'rar', '7z', 'apk', 'mp3', 'wav', 'm4a', 'exe']);

function extOf(p) {
  const i = p.lastIndexOf('.');
  if (i < 0 || i === p.length - 1) return '';
  const e = p.slice(i + 1).toLowerCase();
  return e.length > 6 || e.includes('/') ? '' : e;
}
const isYoutube = h => h === 'youtu.be' || h === 'youtube.com' || h.endsWith('.youtube.com') || h === 'youtube-nocookie.com' || h.endsWith('.youtube-nocookie.com');

function classifyUrl(url, moodleHost) {
  let u; try { u = new URL(url); } catch { return 'other'; }
  const host = u.hostname.toLowerCase();
  let path; try { path = decodeURIComponent(u.pathname).toLowerCase(); } catch { path = u.pathname.toLowerCase(); }
  if (isYoutube(host) || host === 'vimeo.com' || host.endsWith('.vimeo.com')) return 'video';
  const ext = extOf(path);
  if (ext === 'pdf') return 'pdf';
  if (VIDEO.has(ext)) return 'video';
  if (DOC.has(ext)) return 'document';
  if (FILE.has(ext)) return 'file';
  if (host === String(moodleHost).toLowerCase()) {
    if (path.includes('/mod/assign/')) return 'assignment';
    if (path.includes('/mod/quiz/')) return 'quiz';
    if (path.includes('/mod/folder/')) return 'folder';
    if (path.includes('/mod/page/')) return 'page';
    if (path.includes('/mod/book/')) return 'book';
    if (path.includes('/mod/forum/')) return 'forum';
    if (path.includes('/mod/resource/')) return 'file';
    if (path.includes('/mod/url/')) return 'link';
    if (/\/mod\/(videotime|kalvidres|mediagallery)\//.test(path)) return 'video';
    if (path.includes('pluginfile.php')) return 'file';
    return 'other';
  }
  return 'link';
}
module.exports = { classifyUrl, extOf };
