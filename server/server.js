#!/usr/bin/env node
'use strict';
/*
 * Boğaz Gemi Trafiği — küçük, bağımlılıksız Node.js (>=22) sunucusu.
 *
 *  - web/ klasörünü yayınlar (harita arayüzü)
 *  - Open Waters AIS akışına (veya aisstream uyumlu bir akışa) TEK bağlantı açar,
 *    bölgedeki gemileri bellekte tutar ve tarayıcılara SSE ile dağıtır
 *    (böylece kaç kişi bakarsa baksın kaynağa tek bağlantı gider, limitler aşılmaz)
 *  - İsteğe bağlı: kendi AIS alıcınızdan (RTL-SDR + AIS-catcher vb.) UDP ile NMEA alır
 *
 * Ortam değişkenleri (hepsi isteğe bağlı):
 *   PORT=8080
 *   HOST=0.0.0.0
 *   UPSTREAM=openwaters        openwaters | openwaters-v0 | aisstream | none
 *   AIS_TOKEN=                 Open Waters kişisel anahtarı (anonim de çalışır) ya da aisstream anahtarı
 *   BBOX=40.78,28.80,41.27,29.32   minLat,minLon,maxLat,maxLon
 *   AIS_UDP_PORT=              ör. 10110 — kendi alıcınızın NMEA UDP çıkışı
 *   WEB_DIR=../web
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const dgram = require('dgram');
const AIS = require(path.join(__dirname, '..', 'web', 'ais-core.js'));
const { NmeaDecoder } = require('./nmea.js');

// ---------- yapılandırma ----------
const env = process.env;
const PORT = +(env.PORT || 8080);
const HOST = env.HOST || '0.0.0.0';
const UPSTREAM = (env.UPSTREAM || 'openwaters').toLowerCase();
const TOKEN = (env.AIS_TOKEN || env.OPENWATERS_TOKEN || env.AISSTREAM_API_KEY || '').trim();
const WEB_DIR = path.resolve(__dirname, env.WEB_DIR || path.join('..', 'web'));
const UDP_PORT = env.AIS_UDP_PORT ? +env.AIS_UDP_PORT : null;
const OW_BASE = env.OPENWATERS_BASE || 'https://ais.openwaters.io';
const region = (function () {
  if (!env.BBOX) return Object.assign({}, AIS.REGION);
  const p = env.BBOX.split(',').map(Number);
  if (p.length !== 4 || p.some(isNaN)) throw new Error('BBOX biçimi: minLat,minLon,maxLat,maxLon');
  return { minLat: p[0], minLon: p[1], maxLat: p[2], maxLon: p[3] };
})();
// Bölge dışına taşan izler kesilmesin diye kaynağa biraz geniş kutu soruyoruz
const MARGIN = 0.03;
const qbox = [region.minLat - MARGIN, region.minLon - MARGIN, region.maxLat + MARGIN, region.maxLon + MARGIN].map(x => +x.toFixed(4));

const MOVING_TTL = 30 * 60e3;       // hareketli gemi 30 dk sessizse düşer
const STATIONARY_TTL = 6 * 3600e3;  // demirli/bağlı gemi 6 saat

// ---------- durum ----------
const store = new Map();
const dirty = new Set();
const removed = new Set();
const stats = { started: Date.now(), msgs: 0, lastMsgAt: null, bySource: {} };
const upstream = { name: UPSTREAM, state: 'kapalı', detail: '', connectedAt: null, lastMsgAt: null, reconnects: 0, limits: null };
const udp = { enabled: !!UDP_PORT, port: UDP_PORT, msgs: 0, lastMsgAt: null };

function log() { console.log(new Date().toISOString(), ...arguments); }

function ingest(u, srcTag) {
  if (!u) return;
  if (u.lat != null && !AIS.inRegion(u.lat, u.lon, { minLat: qbox[0], minLon: qbox[1], maxLat: qbox[2], maxLon: qbox[3] })) {
    // bölge dışına çıkan gemiyi depodan çıkar
    if (store.has(u.mmsi)) { store.delete(u.mmsi); removed.add(u.mmsi); dirty.delete(u.mmsi); }
    return;
  }
  // Konumu hiç bilinmeyen ve bölgede olmayan geminin statik verisini saklamanın anlamı yok,
  // ama statik mesaj konumdan önce gelebilir: kısa süre tutuyoruz (prune halleder).
  const v = AIS.merge(store, u, Date.now());
  if (!v) return;
  if (srcTag && !v.source) v.source = srcTag;
  dirty.add(v.mmsi);
  removed.delete(v.mmsi);
  stats.msgs++;
  stats.lastMsgAt = Date.now();
  const s = u.source || srcTag || 'bilinmiyor';
  const key = s.split(':')[0];
  stats.bySource[key] = (stats.bySource[key] || 0) + 1;
}

function prune() {
  const now = Date.now();
  for (const [mmsi, v] of store) {
    const age = now - (v.lastRx || 0);
    const stationary = AIS.isStationaryStatus(v.nav) || (v.sog != null && v.sog < 0.5);
    const ttl = v.lat == null ? 15 * 60e3 : (stationary ? STATIONARY_TTL : MOVING_TTL);
    if (age > ttl) { store.delete(mmsi); dirty.delete(mmsi); removed.add(mmsi); }
  }
}
setInterval(prune, 30e3).unref();

// ---------- Open Waters / aisstream akışı ----------
let ws = null, backoff = 2000, watchdog = null;

function upstreamUrl() {
  if (UPSTREAM === 'openwaters') return OW_BASE.replace(/^http/, 'ws') + '/v1/stream' + (TOKEN ? '?key=' + encodeURIComponent(TOKEN) : '');
  if (UPSTREAM === 'openwaters-v0') return OW_BASE.replace(/^http/, 'ws') + '/v0/stream';
  if (UPSTREAM === 'aisstream') return 'wss://stream.aisstream.io/v0/stream';
  return null;
}

function subscribeMessage() {
  if (UPSTREAM === 'openwaters') return { type: 'subscribe', bbox: [qbox], snapshot: true };
  // aisstream biçimi: [[[lat,lon],[lat,lon]]]
  return {
    APIKey: TOKEN,
    BoundingBoxes: [[[qbox[0], qbox[1]], [qbox[2], qbox[3]]]],
    FilterMessageTypes: ['PositionReport', 'ShipStaticData', 'StandardClassBPositionReport',
      'ExtendedClassBPositionReport', 'StaticDataReport', 'LongRangeAisBroadcastMessage']
  };
}

function connectUpstream() {
  const url = upstreamUrl();
  if (!url) { upstream.state = 'devre dışı'; return; }
  if (typeof WebSocket !== 'function') { upstream.state = 'hata'; upstream.detail = 'Node.js 22 veya üstü gerekli (yerleşik WebSocket yok)'; log(upstream.detail); return; }
  if ((UPSTREAM === 'openwaters-v0' || UPSTREAM === 'aisstream') && !TOKEN) {
    upstream.state = 'hata'; upstream.detail = UPSTREAM + ' için AIS_TOKEN gerekli'; log(upstream.detail); return;
  }
  upstream.state = 'bağlanıyor';
  log('akış bağlanıyor:', url.replace(/key=[^&]+/, 'key=***'));
  let sock;
  try { sock = new WebSocket(url); } catch (e) { scheduleReconnect('bağlantı kurulamadı: ' + e.message); return; }
  ws = sock;
  sock.binaryType = 'arraybuffer';
  sock.addEventListener('open', () => {
    upstream.state = 'bağlı'; upstream.connectedAt = Date.now(); upstream.detail = '';
    backoff = 2000;
    sock.send(JSON.stringify(subscribeMessage()));
    log('akış bağlandı, abonelik gönderildi bbox=' + qbox.join(','));
    armWatchdog();
  });
  sock.addEventListener('message', (e) => {
    let text = e.data;
    if (typeof text !== 'string') text = Buffer.from(text).toString('utf8');
    let f; try { f = JSON.parse(text); } catch (_) { return; }
    upstream.lastMsgAt = Date.now();
    armWatchdog();
    if (UPSTREAM === 'openwaters') {
      if (f.type === 'event') ingest(AIS.fromOpenWatersEvent(f), 'openwaters');
      else if (f.type === 'welcome') { upstream.limits = f.limits || null; log('karşılama:', JSON.stringify(f.limits || {})); }
      else if (f.type === 'error') { upstream.detail = String(f.error || 'hata'); log('akış hatası:', upstream.detail); }
    } else {
      if (f.error) { upstream.detail = String(f.error); log('akış hatası:', upstream.detail); return; }
      ingest(AIS.fromAisstreamFrame(f), UPSTREAM);
    }
  });
  sock.addEventListener('close', (e) => { if (ws === sock) scheduleReconnect('bağlantı kapandı (' + e.code + (e.reason ? ' ' + e.reason : '') + ')'); });
  sock.addEventListener('error', () => { /* close olayı ardından gelir */ });
}

function armWatchdog() {
  clearTimeout(watchdog);
  // 5 dakika hiç mesaj gelmezse bağlantıyı yenile
  watchdog = setTimeout(() => { log('5 dk mesaj yok, yeniden bağlanılıyor'); try { ws && ws.close(); } catch (_) {} }, 5 * 60e3);
  watchdog.unref();
}

function scheduleReconnect(why) {
  upstream.state = 'yeniden bağlanıyor'; upstream.detail = why; upstream.reconnects++;
  ws = null; clearTimeout(watchdog);
  log(why + ' — ' + Math.round(backoff / 1000) + ' sn sonra tekrar');
  setTimeout(connectUpstream, backoff).unref();
  backoff = Math.min(backoff * 2, 60e3);
}

// Açılışta ve periyodik olarak REST ile son durumu çek (isimler ve demirli gemiler için)
async function bootstrapRest() {
  if (UPSTREAM !== 'openwaters' || typeof fetch !== 'function') return;
  const url = OW_BASE + '/v1/vessels?bbox=' + qbox.join(',') + '&max_age=12h&max_age_moving=30m';
  try {
    const r = await fetch(url, { headers: Object.assign({ 'User-Agent': 'bogaz-gemi-trafigi/1.0' }, TOKEN ? { Authorization: 'Bearer ' + TOKEN } : {}) });
    if (!r.ok) { log('REST yanıtı', r.status); return; }
    const j = await r.json();
    const feats = (j && j.features) || [];
    let n = 0;
    for (const f of feats) { const u = AIS.fromVesselFeature(f); if (u) { ingest(u, 'openwaters'); n++; } }
    log('REST: ' + n + ' gemi yüklendi');
  } catch (e) { log('REST alınamadı:', e.message); }
}

// ---------- kendi alıcınızdan UDP NMEA ----------
function startUdp() {
  if (!UDP_PORT) return;
  const dec = new NmeaDecoder();
  const sock = dgram.createSocket('udp4');
  sock.on('message', (buf) => {
    for (const line of buf.toString('latin1').split(/\r?\n/)) {
      if (!line) continue;
      const r = dec.push(line);
      if (!r) continue;
      udp.msgs++; udp.lastMsgAt = Date.now();
      const u = AIS.fromDecoded(r.type, r.msg, { time: Date.now() });
      if (u) { u.t = Date.now(); u.source = 'yerel-alici'; ingest(u, 'yerel-alici'); }
    }
  });
  sock.on('error', (e) => log('UDP hatası:', e.message));
  sock.bind(UDP_PORT, () => log('UDP NMEA dinleniyor: ' + UDP_PORT));
}

// ---------- HTTP ----------
const sseClients = new Set();
const MAX_SSE = +(env.MAX_SSE_CLIENTS || 500);

function health() {
  return {
    ok: true, mode: 'server', region, queryBox: qbox,
    upstream: Object.assign({}, upstream),
    udp, vessels: store.size, clients: sseClients.size,
    msgs: stats.msgs, lastMsgAt: stats.lastMsgAt, bySource: stats.bySource,
    uptimeSec: Math.round((Date.now() - stats.started) / 1000)
  };
}

function snapshotList(trail) {
  const out = [];
  for (const v of store.values()) if (v.lat != null) out.push(AIS.publicView(v, trail));
  return out;
}

function flush() {
  if (!dirty.size && !removed.size) return;
  const upd = [];
  for (const m of dirty) { const v = store.get(m); if (v && v.lat != null) upd.push(AIS.publicView(v, 0)); }
  const rem = [...removed];
  dirty.clear(); removed.clear();
  if (!sseClients.size) return;
  let payload = '';
  if (upd.length) payload += 'event: update\ndata: ' + JSON.stringify(upd) + '\n\n';
  if (rem.length) payload += 'event: remove\ndata: ' + JSON.stringify(rem) + '\n\n';
  for (const res of sseClients) res.write(payload);
}
setInterval(flush, 1000).unref();
setInterval(() => {
  const p = 'event: status\ndata: ' + JSON.stringify(health()) + '\n\n';
  for (const res of sseClients) res.write(p);
}, 15e3).unref();

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' });
  res.end(body);
}

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.resolve(WEB_DIR, '.' + rel);
  if (!file.startsWith(WEB_DIR + path.sep) && file !== WEB_DIR) { res.writeHead(403); return res.end(); }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Bulunamadı'); }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': /\.html$/.test(file) ? 'no-cache' : 'public, max-age=300',
      'X-Content-Type-Options': 'nosniff'
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  });
}

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const p = u.pathname;
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET', 'Access-Control-Max-Age': '86400' });
    return res.end();
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
  if (p === '/api/health') return sendJson(res, 200, health());
  if (p === '/api/vessels') return sendJson(res, 200, { region, generatedAt: Date.now(), vessels: snapshotList(+(u.searchParams.get('trail') || 20)) });
  if (p === '/api/stream') {
    if (sseClients.size >= MAX_SSE) { res.writeHead(503); return res.end(); }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive',
      'X-Accel-Buffering': 'no', 'Access-Control-Allow-Origin': '*'
    });
    res.write('retry: 3000\n\n');
    res.write('event: status\ndata: ' + JSON.stringify(health()) + '\n\n');
    res.write('event: snapshot\ndata: ' + JSON.stringify(snapshotList(20)) + '\n\n');
    sseClients.add(res);
    const ka = setInterval(() => res.write(': ka\n\n'), 20e3);
    req.on('close', () => { clearInterval(ka); sseClients.delete(res); });
    return;
  }
  serveStatic(req, res, p);
});

server.listen(PORT, HOST, () => {
  log('Boğaz Gemi Trafiği: http://' + (HOST === '0.0.0.0' ? 'localhost' : HOST) + ':' + PORT + '  (kaynak: ' + UPSTREAM + (TOKEN ? ', anahtarlı' : ', anonim') + ')');
  connectUpstream();
  bootstrapRest();
  setInterval(bootstrapRest, 15 * 60e3).unref();
  startUdp();
});

function shutdown() {
  log('kapanıyor');
  for (const res of sseClients) res.end();
  try { ws && ws.close(); } catch (_) {}
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

module.exports = { server, store, ingest };
