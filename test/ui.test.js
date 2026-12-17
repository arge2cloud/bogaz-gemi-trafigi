'use strict';
// Arayüz duman testi (jsdom): demo, doğrudan Open Waters ve sunucu modları
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const WEB = path.join(__dirname, '..', 'web');

function page(setup) {
  let html = fs.readFileSync(path.join(WEB, 'index.html'), 'utf8');
  html = html.replace(/<script src="([^"]+)"><\/script>/g, (m, src) => '<script>' + fs.readFileSync(path.join(WEB, src), 'utf8').replace(/<\/script>/g, '<\\/script>') + '</script>');
  html = html.replace(/<link [^>]*stylesheet[^>]*>/g, '');
  const errors = [];
  const vc = new (require('jsdom').VirtualConsole)();
  vc.on('jsdomError', (e) => errors.push(String((e.detail && e.detail.stack) || e.stack || e)));
  vc.on('error', (e) => errors.push(String(e)));
  const dom = new JSDOM(html, {
    url: 'https://example.test/', runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) {
      w.SVGSVGElement.prototype.createSVGRect = function () { return {}; };
      w.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {} });
      w.fetch = () => Promise.reject(new Error('ağ yok'));
      w.WebSocket = function () { const s = this; setTimeout(() => s.onclose && s.onclose({}), 5); s.send = () => {}; s.close = () => {}; };
      setup && setup(w);
    }
  });
  return { dom, w: dom.window, d: dom.window.document, errors };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  // 1) Otomatik: sunucu yok, WebSocket reddediliyor -> demo
  {
    const { w, d, errors } = page();
    await sleep(2500);
    if (errors.length) console.log(errors.join('\n'));
    assert.strictEqual(d.getElementById('pillText').textContent, 'Demo');
    assert.ok(!d.getElementById('banner').hidden && /simülasyon/.test(d.getElementById('bannerText').textContent));
    const total = +d.getElementById('cTotal').textContent;
    assert.ok(total >= 25, 'demo gemi sayısı: ' + total);
    assert.ok(d.querySelectorAll('.ship').length >= 25, 'harita işaretleri: ' + d.querySelectorAll('.ship').length);
    const items = d.querySelectorAll('#list li[data-m]');
    assert.ok(items.length >= 25);
    items[0].click();
    await sleep(100);
    assert.ok(!d.getElementById('detail').hidden, 'ayrıntı açılmadı');
    assert.ok(/Simülasyon/.test(d.getElementById('detail').textContent));
    // filtre: kargo gizle
    const before = d.querySelectorAll('.ship').length;
    d.querySelector('.chip[data-cat="cargo"]').click();
    await sleep(600);
    assert.ok(d.querySelectorAll('.ship').length < before, 'filtre çalışmadı');
    d.querySelector('.chip[data-cat="cargo"]').click();
    // ayarlar aç/kapat
    d.getElementById('btnSettings').click();
    assert.ok(!d.getElementById('settings').hidden);
    d.getElementById('setCancel').click();
    assert.ok(d.getElementById('settings').hidden);
    assert.deepStrictEqual(errors, []);
    w.close();
    console.log('ui demo: geçti (' + total + ' gemi)');
  }
  // 2) Doğrudan Open Waters: sahte WebSocket welcome + olay gönderiyor
  {
    let sub = null;
    const { w, d, errors } = page((win) => {
      win.WebSocket = function (url) {
        const s = this; s.url = url;
        s.send = (m) => { sub = JSON.parse(m); setTimeout(() => {
          s.onmessage({ data: JSON.stringify({ type: 'welcome', limits: {} }) });
          s.onmessage({ data: JSON.stringify({ type: 'event', time: new Date().toISOString(), source: 'aishub', mmsi: 271000001, msg_type: 'PositionReport', lat: 41.05, lon: 29.03,
            message: { UserID: 271000001, Sog: 9.5, Cog: 20, TrueHeading: 21, NavigationalStatus: 0, Latitude: 41.05, Longitude: 29.03 } }) });
          s.onmessage({ data: JSON.stringify({ type: 'event', time: new Date().toISOString(), source: 'aishub', mmsi: 271000001, msg_type: 'ShipStaticData',
            message: { UserID: 271000001, Name: 'CANLI TEST', Type: 80 } }) });
        }, 5); };
        s.close = () => {};
        setTimeout(() => s.onopen && s.onopen(), 5);
      };
    });
    await sleep(3500);
    assert.ok(sub && sub.type === 'subscribe' && sub.snapshot === true && sub.bbox.length === 1, 'abonelik: ' + JSON.stringify(sub));
    assert.strictEqual(d.getElementById('pillText').textContent, 'Canlı');
    assert.strictEqual(d.getElementById('cTotal').textContent, '1');
    assert.ok(/CANLI TEST/.test(d.getElementById('list').textContent));
    assert.ok(d.getElementById('banner').hidden);
    assert.deepStrictEqual(errors, []);
    w.close();
    console.log('ui doğrudan: geçti');
  }
  // 3) Sunucu modu: /api/health yanıt veriyor, SSE anlık görüntü gönderiyor
  {
    const { w, d, errors } = page((win) => {
      win.fetch = (u) => /api\/health/.test(u) ? Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, mode: 'server' }) }) : Promise.reject(new Error('x'));
      win.EventSource = function () {
        const L = {}; this.addEventListener = (n, f) => { L[n] = f; }; this.close = () => {};
        setTimeout(() => {
          L.open && L.open({});
          L.snapshot({ data: JSON.stringify([{ mmsi: 271000005, lat: 40.88, lon: 29.09, sog: 12, cog: 200, hdg: 199, nav: 0, name: 'SUNUCU VAPURU', type: 60, cat: 'passenger', t: Date.now(), posTime: Date.now(), trail: [[40.89, 29.095, Date.now() - 60000]] }]) });
          L.update({ data: JSON.stringify([{ mmsi: 271000006, lat: 41.1, lon: 29.06, sog: 0, nav: 1, type: 70, cat: 'cargo', t: Date.now(), posTime: Date.now(), trail: [] }]) });
        }, 10);
      };
    });
    await sleep(2500);
    assert.strictEqual(d.getElementById('pillText').textContent, 'Canlı');
    assert.strictEqual(d.getElementById('cTotal').textContent, '2');
    assert.strictEqual(d.getElementById('cMoving').textContent, '1');
    assert.ok(/SUNUCU VAPURU/.test(d.getElementById('list').textContent));
    assert.deepStrictEqual(errors, []);
    w.close();
    console.log('ui sunucu: geçti');
  }
})().catch((e) => { console.error(e); process.exit(1); });
