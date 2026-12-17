'use strict';
// server.js uçtan uca testi: sahte Open Waters (WebSocket + REST) ve UDP NMEA ile
const assert = require('assert');
const http = require('http');
const dgram = require('dgram');
const path = require('path');
const { spawn } = require('child_process');
const { WebSocketServer } = require('ws');
const vectors = require('./vectors.json');

const MOCK = 18931, APP = 18932, UDP = 18933;
let subscribeMsg = null, restHit = 0;

const mock = http.createServer((req, res) => {
  if (req.url.startsWith('/v1/vessels')) {
    restHit++;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ type: 'FeatureCollection', features: [
      { type: 'Feature', id: 271000009, geometry: { type: 'Point', coordinates: [28.98, 40.99] },
        properties: { mmsi: 271000009, kind: 'vessel', name: 'DEMIRDEKI GEMI', type: 80, sog: 0, cog: 360, heading: 511, nav_status: 1, seen: new Date().toISOString(), source: 'aishub' } }
    ] }));
  }
  res.writeHead(404); res.end();
});
const wss = new WebSocketServer({ server: mock, path: '/v1/stream' });
wss.on('connection', (ws) => {
  ws.on('message', (m) => {
    subscribeMsg = JSON.parse(m.toString());
    ws.send(JSON.stringify({ type: 'welcome', limits: { conns: 2, rate: 20, area: 100 } }));
    const t = new Date().toISOString();
    ws.send(JSON.stringify({ type: 'event', id: 'a', time: t, source: 'aishub', mmsi: 271000001, msg_type: 'PositionReport', lat: 41.05, lon: 29.03,
      message: { MessageID: 1, UserID: 271000001, Sog: 9.5, Cog: 20.1, TrueHeading: 21, NavigationalStatus: 0, Latitude: 41.05, Longitude: 29.03 }, synthesized: false }));
    ws.send(JSON.stringify({ type: 'event', id: 'b', time: t, source: 'aishub', mmsi: 271000001, msg_type: 'ShipStaticData',
      message: { MessageID: 5, UserID: 271000001, Name: 'TEST GEMISI@@@', CallSign: 'TCAB', ImoNumber: 9123456, Type: 70, Destination: 'NOVOROSSIYSK',
        Dimension: { A: 120, B: 30, C: 10, D: 12 }, Eta: { Month: 12, Day: 16, Hour: 8, Minute: 30 }, MaximumStaticDraught: 8.4 } }));
    // bölge dışı — saklanmamalı
    ws.send(JSON.stringify({ type: 'event', id: 'c', time: t, source: 'aishub', mmsi: 271000002, msg_type: 'PositionReport', lat: 38.4, lon: 26.9,
      message: { UserID: 271000002, Sog: 5, Cog: 90, TrueHeading: 90, NavigationalStatus: 0, Latitude: 38.4, Longitude: 26.9 } }));
    // sentinel değerler: hız/rota/pruva yok
    ws.send(JSON.stringify({ type: 'event', id: 'd', time: t, source: 'station:x', mmsi: 271000003, msg_type: 'StandardClassBPositionReport', lat: 40.87, lon: 29.1,
      message: { UserID: 271000003, Sog: 102.3, Cog: 360, TrueHeading: 511, Latitude: 40.87, Longitude: 29.1 } }));
  });
});

function sse(url, onEvent) {
  return http.get(url, (res) => {
    let buf = '';
    res.on('data', (c) => {
      buf += c;
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i); buf = buf.slice(i + 2);
        let ev = 'message', data = '';
        for (const l of block.split('\n')) { if (l.startsWith('event: ')) ev = l.slice(7); else if (l.startsWith('data: ')) data += l.slice(6); }
        if (data) onEvent(ev, JSON.parse(data));
      }
    });
  });
}
const get = (p) => new Promise((ok, no) => http.get('http://127.0.0.1:' + APP + p, (r) => { let b = ''; r.on('data', (c) => b += c); r.on('end', () => ok({ status: r.statusCode, body: b, headers: r.headers })); }).on('error', no));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  await new Promise((r) => mock.listen(MOCK, '127.0.0.1', r));
  const app = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'server.js')], {
    env: Object.assign({}, process.env, { PORT: APP, HOST: '127.0.0.1', OPENWATERS_BASE: 'http://127.0.0.1:' + MOCK, AIS_UDP_PORT: UDP }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let log = ''; app.stdout.on('data', (d) => log += d); app.stderr.on('data', (d) => log += d);
  try {
    await sleep(1500);
    const seen = new Map();
    let snapshot = null;
    const req = sse('http://127.0.0.1:' + APP + '/api/stream', (ev, data) => {
      if (ev === 'snapshot') { snapshot = data; data.forEach((v) => seen.set(v.mmsi, v)); }
      if (ev === 'update') data.forEach((v) => seen.set(v.mmsi, Object.assign(seen.get(v.mmsi) || {}, v)));
    });
    // kendi alıcıdan UDP NMEA (bölge içi bir konum vektörü bul)
    const pos = vectors.find((v) => [1, 2, 3].includes(v.expect.msg_type));
    const u = dgram.createSocket('udp4');
    await new Promise((r) => u.send(Buffer.from(pos.nmea.join('\r\n') + '\r\n'), UDP, '127.0.0.1', r));
    u.close();
    await sleep(2500);
    req.destroy();

    assert.deepStrictEqual(subscribeMsg.type, 'subscribe');
    assert.deepStrictEqual(subscribeMsg.bbox, [[40.75, 28.77, 41.3, 29.35]]);
    assert.strictEqual(subscribeMsg.snapshot, true);
    assert.ok(restHit >= 1, 'REST çağrılmadı');
    assert.ok(Array.isArray(snapshot), 'snapshot gelmedi');

    const a = seen.get(271000001);
    assert.ok(a, 'gemi 1 yok');
    assert.strictEqual(a.name, 'TEST GEMISI'); assert.strictEqual(a.type, 70); assert.strictEqual(a.cat, 'cargo');
    assert.strictEqual(a.length, 150); assert.strictEqual(a.beam, 22); assert.strictEqual(a.dest, 'NOVOROSSIYSK');
    assert.strictEqual(a.eta, '16.12 08:30 UTC'); assert.strictEqual(a.draught, 8.4); assert.strictEqual(a.imo, 9123456);
    assert.strictEqual(a.sog, 9.5); assert.strictEqual(a.cog, 20.1); assert.strictEqual(a.hdg, 21); assert.strictEqual(a.lat, 41.05);
    assert.ok(!seen.has(271000002), 'bölge dışı gemi saklandı');
    const b = seen.get(271000003);
    assert.ok(b && b.sog == null && b.cog == null && b.hdg == null && b.cls === 'B', 'sentinel değerler yanlış: ' + JSON.stringify(b));
    const c = seen.get(271000009);
    assert.ok(c && c.name === 'DEMIRDEKI GEMI' && c.nav === 1 && c.cat === 'tanker' && c.hdg == null, 'REST gemisi yanlış');
    const udpShip = seen.get(pos.expect.mmsi);
    assert.ok(udpShip && udpShip.source === 'yerel-alici', 'UDP gemisi yok');
    assert.ok(Math.abs(udpShip.lat - pos.expect.lat) < 1e-5);

    const h = JSON.parse((await get('/api/health')).body);
    assert.strictEqual(h.mode, 'server'); assert.strictEqual(h.upstream.state, 'bağlı'); assert.ok(h.udp.msgs >= 1);
    const vs = JSON.parse((await get('/api/vessels')).body);
    assert.ok(vs.vessels.length >= 4);
    const idx = await get('/');
    assert.strictEqual(idx.status, 200); assert.ok(/Boğaz ve Adalar gemi trafiği/.test(idx.body));
    assert.strictEqual((await get('/ais-core.js')).status, 200);
    assert.strictEqual((await get('/vendor/leaflet/leaflet.js')).status, 200);
    const trav = await get('/..%2fserver%2fserver.js');
    assert.ok(trav.status === 403 || trav.status === 404, 'dizin dışına çıkılabildi: ' + trav.status);
    console.log('server: tüm kontroller geçti (' + seen.size + ' gemi)');
  } catch (e) {
    console.error(log); throw e;
  } finally {
    app.kill('SIGTERM'); wss.close(); mock.close();
  }
})().catch((e) => { console.error(e); process.exit(1); });
