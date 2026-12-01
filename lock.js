// Study lock rules (pure logic, no electron): types, caps, extension, restore after restart.
// Time inside a running session is counted with a monotonic delta by the caller;
// the wall clock is only used to account for the gap while the app was closed.
const CAPS = { general: 180, playlist: 90, video: 90 }; // minutes, per spec
const EXTEND_STEPS = [15, 30, 60];
const MIN = 60000;

const isInt = n => Number.isInteger(n);

function create(type, minutes, now = Date.now()) {
  if (!(type in CAPS)) throw new Error('نوع قفل غير معروف');
  if (!isInt(minutes) || minutes < 1) throw new Error('المدة يجب أن تكون دقيقة واحدة على الأقل');
  if (minutes > CAPS[type]) throw new Error('المدة أكبر من السقف (' + CAPS[type] + ' دقيقة)');
  return { type, active: true, total: minutes * MIN, remaining: minutes * MIN, startedAt: now, lastWall: now };
}

// room left under the cap for extensions, in minutes
function room(s) { return Math.max(0, Math.floor((CAPS[s.type] * MIN - s.total) / MIN)); }

// extensions only add time; they can never shorten a session or pass the cap
function extend(s, minutes) {
  if (!s.active) throw new Error('لا توجد جلسة نشطة');
  if (!isInt(minutes) || minutes < 1) throw new Error('مدة التمديد غير صالحة');
  if (minutes > room(s)) throw new Error('التمديد يتجاوز السقف الأعلى للجلسة');
  s.total += minutes * MIN; s.remaining += minutes * MIN;
  return s;
}

function tick(s, dtMs, now = Date.now()) {
  if (!s.active) return s;
  s.remaining -= Math.max(0, dtMs); s.lastWall = now;
  if (s.remaining <= 0) { s.remaining = 0; s.active = false; }
  return s;
}

// after a restart: the time the app was closed counts. A clock moved back gives no extra time.
function restore(s, now = Date.now()) {
  if (!s || !s.active || !(s.type in CAPS) || !(s.remaining > 0)) return null;
  s.remaining = Math.min(s.remaining, CAPS[s.type] * MIN) - Math.max(0, now - s.lastWall);
  s.lastWall = now;
  if (s.remaining <= 0) { s.remaining = 0; s.active = false; }
  return s;
}

module.exports = { CAPS, EXTEND_STEPS, create, extend, tick, restore, room };
