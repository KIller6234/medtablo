// Client side of scripts/perf/ws-realtime.perf.ts: a child process with many real `ws` clients, so
// the server process (the bench) is measured without the cost of its own clients.
// Protocol (IPC): parent sends { id, cmd, ...args }, worker answers { id, ok, data }.
import http from 'node:http';
import WebSocket from 'ws';

const now = () => Date.now();
const conns = new Map(); // idx -> state
const agent = new http.Agent({ keepAlive: true, maxSockets: 256 });
let cfg = { url: '', host: '127.0.0.1', port: 0, reconnect: false, refetch: false, timeScale: 1 };
let stopped = false;
let marks = { pings: [], changed: [], hellos: [], closes: [], fetches: [], opens: [] };
const resetMarks = () => {
  marks = { pings: [], changed: [], hellos: [], closes: [], fetches: [], opens: [] };
};

function backoffMs(n) {
  // ADR 0012: the first retry is spread over 1-5 s, then full jitter random() * min(60, 2^n) s.
  const s = n === 0 ? 1 + Math.random() * 4 : Math.random() * Math.min(60, 2 ** n);
  return s * 1000 * cfg.timeScale;
}

function fetchState(c) {
  const t0 = now();
  const headers = { authorization: `Bearer ${c.token}` };
  if (c.etag) headers['if-none-match'] = c.etag;
  const req = http.get(
    { host: cfg.host, port: cfg.port, path: '/api/player/state', headers, agent },
    (res) => {
      res.resume();
      res.on('end', () => {
        if (res.headers.etag) c.etag = res.headers.etag;
        marks.fetches.push({ i: c.i, t: now(), ms: now() - t0, status: res.statusCode });
      });
    },
  );
  req.on('error', () => marks.fetches.push({ i: c.i, t: now(), ms: now() - t0, status: 0 }));
}

function connect(c) {
  if (stopped) return;
  c.tStart = now();
  const ws = new WebSocket(cfg.url, {
    handshakeTimeout: 20_000,
    ...(c.localAddress ? { localAddress: c.localAddress } : {}),
  });
  c.ws = ws;
  ws.on('open', () => {
    c.tOpen = now();
    marks.opens.push({ i: c.i, t: c.tOpen, ms: c.tOpen - c.tStart });
    ws.send(JSON.stringify({ type: 'auth', token: c.token }));
  });
  ws.on('ping', () => marks.pings.push(now()));
  ws.on('message', (d) => {
    const m = JSON.parse(d.toString());
    const t = now();
    if (m.type === 'hello') {
      c.n = 0;
      marks.hellos.push({ i: c.i, t, sinceStart: t - c.tStart, sinceOpen: t - (c.tOpen ?? t) });
      if (cfg.refetchOnHello || (cfg.refetch && !c.etag))
        setTimeout(() => fetchState(c), Math.random() * 500);
    } else if (m.type === 'changed') {
      marks.changed.push({ i: c.i, t, version: m.version });
      if (cfg.refetch) setTimeout(() => fetchState(c), Math.random() * 500);
    }
  });
  ws.on('unexpected-response', (_req, res) => {
    marks.closes.push({ i: c.i, t: now(), code: `http${res.statusCode}` });
    res.resume();
    c.refused = res.statusCode;
  });
  ws.on('error', () => undefined);
  ws.on('close', (code) => {
    marks.closes.push({ i: c.i, t: now(), code: c.refused ? `http${c.refused}` : code });
    const refused = c.refused;
    c.refused = 0;
    c.ws = null;
    if (!cfg.reconnect || stopped) return;
    const wait = code === 4429 || refused === 429 ? 60_000 * cfg.timeScale : backoffMs(c.n++);
    c.timer = setTimeout(() => connect(c), wait);
  });
}

const pct = (xs, p) => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * p))];
};

process.on('message', (m) => {
  const reply = (data) => process.send({ id: m.id, ok: true, data });
  if (m.cmd === 'config') {
    cfg = { ...cfg, ...m.cfg };
    stopped = false;
    return reply(null);
  }
  if (m.cmd === 'open') {
    // items: [{ i, token, at (ms from now), localAddress? }]
    for (const it of m.items) {
      let c = conns.get(it.i);
      if (!c) conns.set(it.i, (c = { i: it.i, token: it.token, n: 0, etag: null }));
      c.localAddress = it.localAddress;
      c.timer = setTimeout(() => connect(c), it.at);
    }
    return reply(null);
  }
  if (m.cmd === 'reset') {
    resetMarks();
    return reply(null);
  }
  if (m.cmd === 'dropAll') {
    // Crash simulation on the client side is not needed; this just stops everything.
    stopped = true;
    for (const c of conns.values()) {
      clearTimeout(c.timer);
      c.ws?.terminate();
    }
    return setTimeout(() => reply(null), 200);
  }
  if (m.cmd === 'cpu') return reply(process.cpuUsage());
  if (m.cmd === 'stats') {
    let open = 0;
    for (const c of conns.values()) if (c.ws && c.ws.readyState === WebSocket.OPEN) open++;
    return reply({ open, total: conns.size, rss: process.memoryUsage().rss });
  }
  if (m.cmd === 'report') {
    const codes = {};
    for (const x of marks.closes) codes[x.code] = (codes[x.code] ?? 0) + 1;
    const t0 = m.t0 ?? 0;
    const hello = marks.hellos.map((h) => h.t - t0);
    const changed = marks.changed.map((h) => h.t - t0);
    const fetched = marks.fetches.map((h) => h.t - t0);
    const lat = marks.fetches.map((h) => h.ms);
    const st = {};
    for (const f of marks.fetches) st[f.status] = (st[f.status] ?? 0) + 1;
    const opens = marks.opens.map((o) => o.ms);
    const helloSinceOpen = marks.hellos.map((h) => h.sinceOpen);
    const uniq = (xs) => new Set(xs.map((x) => x.i)).size;
    return reply({
      codes,
      hellos: marks.hellos.length,
      helloClients: uniq(marks.hellos),
      helloAt: {
        min: pct(hello, 0),
        p50: pct(hello, 0.5),
        p99: pct(hello, 0.99),
        max: pct(hello, 1),
      },
      handshakeMs: { p50: pct(opens, 0.5), p99: pct(opens, 0.99), max: pct(opens, 1) },
      authToHelloMs: {
        p50: pct(helloSinceOpen, 0.5),
        p99: pct(helloSinceOpen, 0.99),
        max: pct(helloSinceOpen, 1),
      },
      changedMsgs: marks.changed.length,
      changedClients: uniq(marks.changed),
      changedAt: {
        min: pct(changed, 0),
        p50: pct(changed, 0.5),
        p99: pct(changed, 0.99),
        max: pct(changed, 1),
      },
      fetchCount: marks.fetches.length,
      fetchStatus: st,
      fetchDoneAt: { p50: pct(fetched, 0.5), p99: pct(fetched, 0.99), max: pct(fetched, 1) },
      fetchMs: { p50: pct(lat, 0.5), p99: pct(lat, 0.99), max: pct(lat, 1) },
      pings: marks.pings.length,
      pingTimes: m.pingTimes ? marks.pings : undefined,
      openMarks: m.rawOpens ? marks.opens : undefined,
    });
  }
  return reply(null);
});
process.send({ id: 0, ok: true, data: 'ready' });
