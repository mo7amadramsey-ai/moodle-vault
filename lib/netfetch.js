// fetch-like wrapper over Electron's net.request.
// Why: Electron's session.fetch() returns response.url === '' (the final URL after redirects is lost), and
// redirect:'manual' throws. We need the final URL to detect the sign-in page and to name downloaded files.
const { net } = require('electron');
const { Readable } = require('stream');

function netFetch(ses, timeoutMs = 30000) {
  return (url, o = {}) => new Promise((resolve, reject) => {
    const req = net.request({ method: o.method || 'GET', url, session: ses, useSessionCookies: true, redirect: 'manual' });
    for (const [k, v] of Object.entries(o.headers || {})) req.setHeader(k, v);
    let finalUrl = url;
    const timer = setTimeout(() => { try { req.abort(); } catch {} reject(new Error('timeout')); }, timeoutMs);
    req.on('redirect', (_status, _method, redirectUrl) => { finalUrl = redirectUrl; req.followRedirect(); });
    req.on('response', res => {
      clearTimeout(timer);
      let body = null;
      resolve({
        status: res.statusCode, ok: res.statusCode >= 200 && res.statusCode < 300, url: finalUrl,
        headers: { get: n => { const v = res.headers[String(n).toLowerCase()]; return v == null ? null : Array.isArray(v) ? v.join(', ') : String(v); } },
        get body() { return body ??= Readable.toWeb(res); },
        async text() { const c = []; for await (const ch of res) c.push(ch); return Buffer.concat(c).toString('utf8'); },
        async json() { return JSON.parse(await this.text()); },
      });
    });
    req.on('error', e => { clearTimeout(timer); reject(e); });
    if (o.body) req.write(o.body);
    req.end();
  });
}
module.exports = { netFetch };
