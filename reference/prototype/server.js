// МедТабло — локальний сервер (демо 2). Запуск: node server.js  (Node.js 18+)
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = path.join(__dirname, 'data');
const FILE = path.join(DATA_DIR, 'state.json');
const PUB = path.join(__dirname, 'public');
const CONTENT = ['org', 'doctors', 'look', 'screens', 'floors', 'langs', 'strings', 'langMode', 'alertsCfg', 'queueCfg'];
fs.mkdirSync(DATA_DIR, { recursive: true });

const hashPass = (p, salt = crypto.randomBytes(16).toString('hex')) => salt + ':' + crypto.scryptSync(String(p), salt, 32).toString('hex');
const checkPass = (p, stored) => {
  const [salt, key] = String(stored || '').split(':');
  if (!salt || !key) return false;
  const a = Buffer.from(key, 'hex'), b = crypto.scryptSync(String(p), salt, 32);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
const uid = () => crypto.randomBytes(5).toString('hex');

// ---------- початкові дані ----------
const A = '08:00–14:00', B = '14:00–18:00', C = '09:00–13:00';
const TPL = [
  ['Зав. відділенням', 'Head of Department', 'Уварова Оксана Олексіївна', '28', 1, [A, A, A, A, A]],
  ['Хірург-ортопед', 'Orthopedic Surgeon', 'Калинічев Станіслав Євгенович', '4', 1, [A, B, A, B, A]],
  ['Дитячий кардіолог', 'Pediatric Cardiologist', 'Алабужева Ірина Анатоліївна', '31', 3, [B, A, B, A, B]],
  ['ЕКГ', 'ECG', 'Волкова Тетяна Олександрівна', '31', 3, [A, A, A, A, A]],
  ['Отоларинголог', 'ENT Specialist', 'Нарочна Світлана Анатоліївна', '12', 1, [B, A, B, A, B]],
  ['Офтальмолог', 'Ophthalmologist', 'Білоусова Ніно Ушангівна', '9', 1, [A, B, A, B, A]],
  ['Невролог', 'Neurologist', 'Березовська Ольга Володимирівна', '8', 1, [B, A, B, A, B]],
  ['Гастроентеролог', 'Gastroenterologist', 'Варданян Валентина Михайлівна', '26', 2, [A, B, A, B, A]],
  ['Дерматолог', 'Dermatologist', 'Шехватова Наталія Юріївна', '26', 2, [B, A, B, A, B]],
  ['Логопед', 'Speech Therapist', 'Домбровська Ірина Юріївна', '28а', 2, [C, C, C, C, C]],
  ['УЗД', 'Ultrasound', 'Горєлова Марія Олександрівна', '14', 2, [A, A, A, A, A]],
  ['Психолог', 'Psychologist', 'Власенко Людмила Євгенівна', '27', 2, [B, A, B, A, B]],
  ['Фізіотерапевт', 'Physiotherapist', 'Романова Людмила Петрівна', '21', 3, [A, A, A, A, A]]
];
const NAMES_EN = ['Uvarova Oksana Oleksiivna', 'Kalynichev Stanislav Yevhenovych', 'Alabuzheva Iryna Anatoliivna', 'Volkova Tetiana Oleksandrivna', 'Narochna Svitlana Anatoliivna', 'Bilousova Nino Ushanhivna', 'Berezovska Olha Volodymyrivna', 'Vardanian Valentyna Mykhailivna', 'Shekhvatova Nataliia Yuriivna', 'Dombrovska Iryna Yuriivna', 'Horielova Mariia Oleksandrivna', 'Vlasenko Liudmyla Yevhenivna', 'Romanova Liudmyla Petrivna'];
function seed() {
  return {
    org: { name: 'Дитяча поліклініка', sub: 'Розклад прийому лікарів', tr: { en: { name: "Children's Polyclinic", sub: 'Doctors’ schedule' } } },
    users: [
      { login: 'admin', hash: hashPass('admin2026'), role: 'admin', name: 'Адміністратор закладу' },
      { login: 'editor', hash: hashPass('editor2026'), role: 'editor', name: 'Реєстратура' },
      { login: 'viewer', hash: hashPass('viewer2026'), role: 'viewer', name: 'Спостерігач' }
    ],
    doctors: TPL.map((r, i) => ({ id: uid(), spec: r[0], name: r[2], cab: r[3], floor: r[4], days: r[5].slice(), off: false, note: '', tr: { en: { spec: r[1], name: NAMES_EN[i], note: '' } } })),
    floors: [
      { n: 1, shelter: 'Підвал головного корпусу, вхід з подвір’я (демо)', tr: { en: { shelter: 'Main building basement, entrance from the courtyard (demo)' } } },
      { n: 2, shelter: 'Підвал головного корпусу, сходи біля ліфта (демо)', tr: { en: { shelter: 'Main building basement, stairs next to the lift (demo)' } } },
      { n: 3, shelter: 'Підвал головного корпусу, сходи біля ліфта (демо)', tr: { en: { shelter: 'Main building basement, stairs next to the lift (demo)' } } }
    ],
    langs: [{ code: 'uk', name: 'Українська', builtin: true }, { code: 'en', name: 'English', builtin: true }],
    strings: {},
    langMode: { show: ['uk', 'en'], every: 15 },
    look: { theme: 'blue', per: 8, interval: 8, upper: false, map: true },
    screens: [],
    alertsCfg: { oblast: 10, hromadaUid: '', partialAsYellow: true, siren: true },
    queueCfg: { on: false, url: '', interval: 10, listField: '', ticketField: 'ticket', cabField: 'cabinet' },
    secrets: { alertsToken: '', queueKey: '' },
    log: []
  };
}
let S;
try { S = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) { S = null; }
if (!S || !Array.isArray(S.doctors) || !S.alertsCfg) { S = seed(); writeNow(); }
function writeNow() { fs.writeFileSync(FILE + '.tmp', JSON.stringify(S)); fs.renameSync(FILE + '.tmp', FILE); }
let writeT = null;
const persist = () => { clearTimeout(writeT); writeT = setTimeout(writeNow, 300); };
const addLog = (u, a) => { S.log.unshift({ t: Date.now(), u, a: String(a).slice(0, 300) }); S.log = S.log.slice(0, 500); };

// ---------- стан тривог і черги (не зберігається) ----------
const AL = { map: '', own: 'N', level: null, source: 'none', updated: 0, error: '', test: null, endedAt: 0, startedAt: 0 };
const Q = { ok: false, error: '', updated: 0, calls: [] };
function publicState() {
  const { secrets, users, ...rest } = S;
  return {
    ...rest,
    users: users.map(({ hash, ...u }) => u),
    secretsSet: { alertsToken: !!secrets.alertsToken, queueKey: !!secrets.queueKey },
    alertStatus: { ...AL },
    queueStatus: { ...Q, calls: Q.calls.slice(0, 6) }
  };
}

// ---------- живі підключення ----------
const clients = new Set();
const presence = new Map();
const send = (res, ev, data) => { try { res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`); } catch (e) { } };
const broadcast = (by) => { const st = publicState(); for (const c of clients) send(c, 'state', { state: st, by }); };
const onlineList = () => [...presence].filter(([, t]) => Date.now() - t < 25000).map(([id]) => id);
setInterval(() => { const p = { online: onlineList() }; for (const c of clients) send(c, 'presence', p); }, 5000);
setInterval(() => { for (const c of clients) { try { c.write(': ping\n\n'); } catch (e) { } } }, 20000);

// ---------- тривоги (alerts.in.ua, v2 IoT) ----------
function computeLevel() {
  const prev = AL.level;
  let lvl = null;
  if (AL.test) lvl = AL.test;
  else if (AL.own === 'R') lvl = 'red';
  else if (AL.own === 'Y') lvl = 'yellow';
  else if (AL.own === 'P' && !S.alertsCfg.hromadaUid && S.alertsCfg.partialAsYellow) lvl = 'yellow';
  if (lvl !== prev) {
    if (lvl && !prev) AL.startedAt = Date.now();
    if (!lvl && prev) AL.endedAt = Date.now();
    AL.level = lvl;
    addLog('система', lvl ? 'Тривога: ' + (lvl === 'red' ? 'червоний' : 'жовтий') + ' рівень' + (AL.test ? ' (тест)' : '') : 'Відбій тривоги');
    persist();
    return true;
  }
  return false;
}
async function api(pathname) {
  const r = await fetch('https://api.alerts.in.ua' + pathname, { headers: { Authorization: 'Bearer ' + S.secrets.alertsToken }, signal: AbortSignal.timeout(10000) });
  if (r.status === 401) throw new Error('Невірний токен alerts.in.ua');
  if (r.status === 429) throw new Error('Перевищено ліміт запитів alerts.in.ua');
  if (!r.ok) throw new Error('alerts.in.ua відповів ' + r.status);
  return r.json();
}
async function pollAlerts() {
  let changed = false;
  if (S.secrets.alertsToken) {
    try {
      const map = await api('/v2/iot/active_air_raid_alerts_by_oblast.json');
      if (typeof map !== 'string' || map.length < 27) throw new Error('Неочікувана відповідь API');
      let own = map[S.alertsCfg.oblast] || 'N';
      const h = String(S.alertsCfg.hromadaUid || '').trim();
      if (/^\d+$/.test(h)) { const one = await api('/v2/iot/active_air_raid_alerts/' + h + '.json'); if (typeof one === 'string' && one) own = one[0]; }
      changed = AL.map !== map || AL.own !== own || AL.error !== '';
      AL.map = map; AL.own = own; AL.source = 'api'; AL.updated = Date.now(); AL.error = '';
    } catch (e) {
      changed = AL.error !== e.message; AL.error = e.message; AL.source = 'api';
    }
  } else if (AL.source !== 'none') { AL.source = 'none'; AL.map = ''; AL.own = 'N'; changed = true; }
  if (computeLevel()) changed = true;
  if (changed) broadcast('');
}
setTimeout(pollAlerts, 1500);
setInterval(pollAlerts, 30000);

// ---------- зовнішня система черги ----------
function pick(o, f) { return String(f || '').split('.').filter(Boolean).reduce((a, k) => (a == null ? a : a[k]), o); }
async function pollQueue(force) {
  const c = S.queueCfg;
  if (!c.on || !/^https?:\/\//.test(c.url || '')) { if (Q.ok || Q.error) { Q.ok = false; Q.error = ''; Q.calls = []; broadcast(''); } return Q; }
  try {
    const h = { Accept: 'application/json' }; if (S.secrets.queueKey) h.Authorization = 'Bearer ' + S.secrets.queueKey;
    const r = await fetch(c.url, { headers: h, signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error('Система черги відповіла ' + r.status);
    const d = await r.json();
    let list = c.listField ? pick(d, c.listField) : (Array.isArray(d) ? d : (d.calls || d.items || d.data));
    if (!Array.isArray(list)) throw new Error('Не знайдено список викликів у відповіді');
    const calls = list.slice(0, 20).map(x => ({ ticket: String(pick(x, c.ticketField || 'ticket') ?? '').slice(0, 20), cab: String(pick(x, c.cabField || 'cabinet') ?? '').slice(0, 20) })).filter(x => x.ticket);
    const ch = JSON.stringify(calls) !== JSON.stringify(Q.calls) || !Q.ok;
    Q.ok = true; Q.error = ''; Q.updated = Date.now(); Q.calls = calls;
    if (ch || force) broadcast('');
  } catch (e) { const ch = Q.error !== e.message; Q.ok = false; Q.error = e.message; if (ch || force) broadcast(''); }
  return Q;
}
let qTimer = null;
function scheduleQueue() { clearTimeout(qTimer); qTimer = setTimeout(async () => { await pollQueue(); scheduleQueue(); }, Math.max(5, Number(S.queueCfg.interval) || 10) * 1000); }
scheduleQueue();

// ---------- сесії ----------
const tokens = new Map();
const fails = new Map();
const TTL = 12 * 3600 * 1000;
function auth(req, roles) {
  const m = /^Bearer (\w+)$/.exec(req.headers.authorization || '');
  const t = m && tokens.get(m[1]);
  if (!t || t.exp < Date.now()) return null;
  const u = S.users.find(x => x.login === t.login);
  if (!u || (roles && !roles.includes(u.role))) return null;
  t.exp = Date.now() + TTL;
  return u;
}

// ---------- HTTP ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
function json(res, code, data) { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); }
function body(req) {
  return new Promise((ok, bad) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > 10 * 1024 * 1024) { bad(new Error('too big')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { ok(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { bad(e); } });
    req.on('error', bad);
  });
}
function lanIps() { const out = []; for (const l of Object.values(os.networkInterfaces())) for (const n of l || []) if (n.family === 'IPv4' && !n.internal) out.push(n.address); return out; }

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  const by = String(req.headers['x-client'] || '');
  try {
    if (req.method === 'GET' && p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      clients.add(res); send(res, 'state', { state: publicState(), by: '' }); send(res, 'presence', { online: onlineList() });
      req.on('close', () => clients.delete(res)); return;
    }
    if (req.method === 'GET' && p === '/api/state') return json(res, 200, { ...publicState(), online: onlineList() });
    if (req.method === 'GET' && p === '/api/info') return json(res, 200, { ips: lanIps(), port: PORT });
    // демо-джерело черги: 3 останні виклики, змінюються кожні 20 с
    if (req.method === 'GET' && p === '/api/demo-queue') {
      const k = Math.floor(Date.now() / 20000); const cabs = S.doctors.filter(d => !d.off).map(d => d.cab);
      const calls = [0, 1, 2].map(i => ({ ticket: 'А-' + String((k - i) % 900 + 100), cabinet: cabs.length ? cabs[(k - i) % cabs.length] : '1' }));
      return json(res, 200, { calls });
    }
    if (req.method === 'POST' && p === '/api/login') {
      const b = await body(req); const login = String(b.login || '').trim(); const f = fails.get(login);
      if (f && f.until > Date.now()) return json(res, 429, { error: 'Забагато спроб. Спробуйте через ' + Math.ceil((f.until - Date.now()) / 60000) + ' хв' });
      const u = S.users.find(x => x.login === login);
      if (!u || !checkPass(b.pass, u.hash)) {
        const n = (f && !(f.until && f.until <= Date.now()) ? f.n : 0) + 1;
        fails.set(login, { n, until: n >= 5 ? Date.now() + 5 * 60000 : 0 });
        return json(res, 401, { error: n >= 5 ? 'Вхід заблоковано на 5 хвилин' : 'Невірний логін або пароль' });
      }
      fails.delete(login);
      const token = crypto.randomBytes(24).toString('hex'); tokens.set(token, { login, exp: Date.now() + TTL });
      addLog(login, 'Вхід у систему'); persist(); broadcast(by);
      return json(res, 200, { token, login: u.login, role: u.role, name: u.name });
    }
    if (req.method === 'POST' && p === '/api/logout') {
      const u = auth(req); const m = /^Bearer (\w+)$/.exec(req.headers.authorization || ''); if (m) tokens.delete(m[1]);
      if (u) { addLog(u.login, 'Вихід'); persist(); broadcast(by); }
      return json(res, 200, { ok: true });
    }
    if (req.method === 'PUT' && p === '/api/state') {
      const u = auth(req, ['admin', 'editor']); if (!u) return json(res, 401, { error: 'Немає доступу' });
      const b = await body(req); const adminOnly = ['org', 'look', 'langs', 'strings', 'langMode', 'alertsCfg', 'queueCfg'];
      const before = JSON.stringify([S.alertsCfg, S.queueCfg]);
      for (const k of CONTENT) if (b.content && k in b.content) { if (u.role !== 'admin' && adminOnly.includes(k)) continue; S[k] = b.content[k]; }
      for (const a of (b.actions || []).slice(0, 20)) addLog(u.login, a);
      persist(); broadcast(by);
      if (before !== JSON.stringify([S.alertsCfg, S.queueCfg])) { pollAlerts(); pollQueue(true); scheduleQueue(); }
      return json(res, 200, { ok: true });
    }
    if (req.method === 'POST' && p === '/api/secret') {
      const u = auth(req, ['admin']); if (!u) return json(res, 401, { error: 'Лише для адміністратора' });
      const b = await body(req); const v = String(b.value || '').trim().slice(0, 300);
      if (b.kind === 'alerts') { S.secrets.alertsToken = v; addLog(u.login, v ? 'Збережено токен alerts.in.ua' : 'Видалено токен alerts.in.ua'); persist(); await pollAlerts(); }
      else if (b.kind === 'queue') { S.secrets.queueKey = v; addLog(u.login, v ? 'Збережено ключ системи черги' : 'Видалено ключ системи черги'); persist(); await pollQueue(true); }
      else return json(res, 400, { error: 'Невідомий тип' });
      broadcast(by); return json(res, 200, { ok: true, alert: AL, queue: Q });
    }
    if (req.method === 'POST' && p === '/api/alerts/test') {
      const u = auth(req, ['admin', 'editor']); if (!u) return json(res, 401, { error: 'Немає доступу' });
      const b = await body(req); AL.test = ['red', 'yellow'].includes(b.level) ? b.level : null;
      if (!AL.test) addLog(u.login, 'Вимкнено тестову тривогу');
      computeLevel(); persist(); broadcast(''); return json(res, 200, { ok: true });
    }
    if (req.method === 'POST' && p === '/api/alerts/refresh') {
      const u = auth(req, ['admin', 'editor']); if (!u) return json(res, 401, { error: 'Немає доступу' });
      await pollAlerts(); broadcast(''); return json(res, 200, { ok: true, alert: AL });
    }
    if (req.method === 'POST' && p === '/api/queue/test') {
      const u = auth(req, ['admin']); if (!u) return json(res, 401, { error: 'Лише для адміністратора' });
      const q = await pollQueue(true); return json(res, 200, { ok: q.ok, error: q.error, calls: q.calls });
    }
    if (req.method === 'POST' && p === '/api/reset') {
      const u = auth(req, ['admin']); if (!u) return json(res, 401, { error: 'Лише для адміністратора' });
      const users = S.users, secrets = S.secrets; S = seed(); S.users = users; S.secrets = secrets; AL.test = null; addLog(u.login, 'Скинуто демо-дані');
      persist(); computeLevel(); broadcast(''); return json(res, 200, { ok: true });
    }
    if (req.method === 'POST' && p === '/api/hb') { const b = await body(req); if (b.id) presence.set(String(b.id), Date.now()); return json(res, 200, { ok: true }); }
    if (req.method === 'POST' && p === '/api/users') {
      const u = auth(req, ['admin']); if (!u) return json(res, 401, { error: 'Лише для адміністратора' });
      const b = await body(req); const login = String(b.login || '').trim();
      if (!/^[\w.-]{3,32}$/.test(login)) return json(res, 400, { error: 'Логін: 3–32 латинські літери, цифри, . _ -' });
      if (String(b.pass || '').length < 6) return json(res, 400, { error: 'Пароль — щонайменше 6 символів' });
      if (S.users.some(x => x.login === login)) return json(res, 400, { error: 'Такий логін уже є' });
      if (!['admin', 'editor', 'viewer'].includes(b.role)) return json(res, 400, { error: 'Невідома роль' });
      S.users.push({ login, hash: hashPass(b.pass), role: b.role, name: String(b.name || login).slice(0, 80) });
      addLog(u.login, 'Додано користувача ' + login); persist(); broadcast(by); return json(res, 200, { ok: true });
    }
    if (req.method === 'DELETE' && p.startsWith('/api/users/')) {
      const u = auth(req, ['admin']); if (!u) return json(res, 401, { error: 'Лише для адміністратора' });
      const login = decodeURIComponent(p.slice(11)); if (login === u.login) return json(res, 400, { error: 'Не можна видалити себе' });
      S.users = S.users.filter(x => x.login !== login); for (const [t, v] of tokens) if (v.login === login) tokens.delete(t);
      addLog(u.login, 'Видалено користувача ' + login); persist(); broadcast(by); return json(res, 200, { ok: true });
    }
    if (p.startsWith('/api/')) return json(res, 404, { error: 'Не знайдено' });
    const file = path.normalize(path.join(PUB, p === '/' ? 'index.html' : p));
    if (!file.startsWith(PUB + path.sep)) { res.writeHead(403); return res.end(); }
    fs.readFile(file, (err, buf) => {
      if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Не знайдено'); }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' }); res.end(buf);
    });
  } catch (e) { json(res, 400, { error: 'Некоректний запит' }); }
});
server.listen(PORT, '0.0.0.0', () => {
  console.log('\n  МедТабло запущено\n');
  console.log('  На цьому комп’ютері:   http://localhost:' + PORT);
  for (const ip of lanIps()) console.log('  У локальній мережі:    http://' + ip + ':' + PORT + '   (табло: http://' + ip + ':' + PORT + '/#board)');
  console.log('\n  Дані: ' + FILE);
  console.log('  Демо-входи: admin / admin2026 · editor / editor2026 · viewer / viewer2026');
  console.log('  Зупинити: Ctrl+C\n');
});
const stop = () => { try { writeNow(); } catch (e) { } process.exit(0); };
process.on('SIGINT', stop); process.on('SIGTERM', stop);
