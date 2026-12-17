/*
 * app.js — Boğaz ve Adalar gemi trafiği arayüzü.
 * Veri kaynakları: kendi sunucunuz (SSE), Open Waters AIS (WebSocket, doğrudan) veya demo.
 */
(function () {
  'use strict';

  // ===================== YAPILANDIRMA =====================
  // Anahtar ve kaynak burada sabitlenebilir; Ayarlar ekranından yapılan seçim bunların önüne geçer.
  var CONFIG = {
    source: 'auto',                                    // auto | server | direct | demo
    openWatersToken: '',                               // isteğe bağlı kişisel anahtar
    openWatersWs: 'wss://ais.openwaters.io/v1/stream',
    openWatersRest: 'https://ais.openwaters.io/v1/vessels',
    serverBase: '',                                    // boş = bu sayfayla aynı adres (server.js)
    region: AISCore.REGION,
    staleAfterMs: 5 * 60e3,                            // bu süre rapor gelmeyen gemi soluk görünür
    dropMovingMs: 30 * 60e3,                           // hareketli gemi bu süre sessizse kaldırılır
    dropStationaryMs: 6 * 3600e3,
    drMaxSec: 90                                       // tahmini konum en fazla kaç sn ileri taşınır
  };

  var LS = (function () { try { var k = '__t'; localStorage.setItem(k, 1); localStorage.removeItem(k); return localStorage; } catch (e) { return null; } })();
  function load(k, d) { if (!LS) return d; try { var v = LS.getItem('bogaz.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } }
  function save(k, v) { if (LS) try { LS.setItem('bogaz.' + k, JSON.stringify(v)); } catch (e) { } }

  var prefs = {
    source: load('source', CONFIG.source),
    token: load('token', CONFIG.openWatersToken),
    trails: load('trails', true), labels: load('labels', true), dr: load('dr', true), box: load('box', false),
    demoSpeed: load('demoSpeed', 1),
    hidden: load('hidden', {}), sort: load('sort', 'speed')
  };

  var $ = function (id) { return document.getElementById(id); };
  var R = CONFIG.region;
  var QBOX = [R.minLat - 0.03, R.minLon - 0.03, R.maxLat + 0.03, R.maxLon + 0.03].map(function (x) { return +x.toFixed(4); });
  var CAT = AISCore.CATEGORIES;
  var CAT_ORDER = ['cargo', 'tanker', 'passenger', 'highspeed', 'tug', 'special', 'fishing', 'pleasure', 'other'];

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmt(n, d) { return n == null ? '—' : (+n).toLocaleString('tr-TR', { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 }); }
  function ago(ms) {
    if (!ms) return '—';
    var s = Math.max(0, Math.round((Date.now() - ms) / 1000));
    if (s < 60) return s + ' sn önce';
    if (s < 3600) return Math.round(s / 60) + ' dk önce';
    return Math.round(s / 3600) + ' sa önce';
  }

  // ===================== HARİTA =====================
  if (typeof L === 'undefined') {
    document.body.insertAdjacentHTML('beforeend', '<p style="padding:20px">Harita kütüphanesi yüklenemedi.</p>');
    return;
  }
  var map = L.map('map', {
    zoomControl: true, attributionControl: true, preferCanvas: false, worldCopyJump: false,
    maxBounds: [[R.minLat - 0.35, R.minLon - 0.45], [R.maxLat + 0.35, R.maxLon + 0.45]], maxBoundsViscosity: 0.8,
    minZoom: 9, maxZoom: 18
  }).setView([41.06, 29.05], 11);
  map.attributionControl.setPrefix(false);

  // ===================== KONUM =====================
  // Açılışta ziyaretçinin konumunu ister; izin verilirse haritayı oraya ortalar ve yakınlaştırır.
  // İzin yoksa ya da konum izlenen bölgenin dışındaysa Boğaz görünümü olduğu gibi kalır.
  var meLayer = null, meMsgTimer = null;
  function meMsg(text) {
    var el = $('mapMsg'); if (!el) return;
    el.textContent = text; el.hidden = !text;
    clearTimeout(meMsgTimer);
    if (text) meMsgTimer = setTimeout(function () { el.hidden = true; }, 6000);
  }
  function locateMe(userAsked) {
    if (!navigator.geolocation) { if (userAsked) meMsg('Bu tarayıcı konum bilgisini desteklemiyor.'); return; }
    if (userAsked) meMsg('Konumun aranıyor…');
    navigator.geolocation.getCurrentPosition(function (pos) {
      var ll = L.latLng(pos.coords.latitude, pos.coords.longitude);
      var acc = Math.max(10, Math.min(pos.coords.accuracy || 50, 5000));
      if (meLayer) map.removeLayer(meLayer);
      meLayer = L.layerGroup([
        L.circle(ll, { radius: acc, color: '#1a73e8', weight: 1, fillColor: '#1a73e8', fillOpacity: 0.12, interactive: false }),
        L.circleMarker(ll, { radius: 7, color: '#fff', weight: 2, fillColor: '#1a73e8', fillOpacity: 1 }).bindTooltip('Konumun')
      ]).addTo(map);
      if (map.options.maxBounds && !L.latLngBounds(map.options.maxBounds).contains(ll)) {
        meMsg('Konumun izlenen bölgenin (İstanbul Boğazı ve Adalar) dışında, harita Boğaz\'da kaldı.');
        return;
      }
      map.setView(ll, Math.max(map.getZoom(), 14));
      meMsg('');
    }, function (err) {
      if (userAsked) meMsg(err && err.code === 1 ? 'Konum izni verilmedi. Tarayıcı ayarlarından bu siteye konum izni verebilirsin.' : 'Konum alınamadı, biraz sonra tekrar dene.');
    }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
  }
  var LocateCtl = L.Control.extend({
    options: { position: 'topleft' },
    onAdd: function () {
      var box = L.DomUtil.create('div', 'leaflet-bar leaflet-control');
      var a = L.DomUtil.create('a', 'locate-btn', box);
      a.href = '#'; a.title = 'Konumuma git'; a.setAttribute('role', 'button'); a.setAttribute('aria-label', 'Konumuma git');
      a.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="12" cy="12" r="4" fill="currentColor"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3" stroke="currentColor" stroke-width="2" fill="none"/><circle cx="12" cy="12" r="7" stroke="currentColor" stroke-width="2" fill="none"/></svg>';
      L.DomEvent.disableClickPropagation(box);
      L.DomEvent.on(a, 'click', function (e) { L.DomEvent.preventDefault(e); locateMe(true); });
      return box;
    }
  });
  new LocateCtl().addTo(map);
  locateMe(false);

  // Kara poligonları (OSM): döşemeler yüklenmezse taban harita bunlardır.
  map.createPane('land'); map.getPane('land').style.zIndex = 150;
  map.createPane('fallback'); map.getPane('fallback').style.zIndex = 390; map.getPane('fallback').style.pointerEvents = 'none';
  // CSS değişkenini (light-dark() dahil) gerçek renge çevir
  var probe = document.createElement('i'); probe.style.display = 'none'; document.body.appendChild(probe);
  function cssColor(name, d) { probe.style.color = 'var(' + name + ')'; var c = getComputedStyle(probe).color; return c && c !== '' ? c : d; }
  function landStyle() { return { color: cssColor('--coast', '#9fb8c2'), weight: 1, fillColor: cssColor('--land', '#f2efe9'), fillOpacity: 1 }; }
  var landLayer = L.geoJSON(window.REGION_DATA.land, { pane: 'land', interactive: false, style: landStyle }).addTo(map);
  function restyleLand() { landLayer.setStyle(landStyle()); }
  new MutationObserver(restyleLand).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  if (window.matchMedia) { var mq = window.matchMedia('(prefers-color-scheme: dark)'); if (mq.addEventListener) mq.addEventListener('change', restyleLand); }

  var fallbackLayer = L.layerGroup();
  window.REGION_DATA.places.forEach(function (p) {
    L.marker([p.lat, p.lon], { pane: 'fallback', interactive: false, keyboard: false,
      icon: L.divIcon({ className: '', html: '<span class="place' + (p.w ? ' w' : '') + ' r' + p.r + '">' + esc(p.n) + '</span>', iconSize: null })
    }).addTo(fallbackLayer).options.rank = p.r;
  });
  window.REGION_DATA.bridges.forEach(function (b) {
    L.polyline([b.a, b.b], { pane: 'fallback', color: '#6b7780', weight: 3, opacity: 0.85, interactive: false }).addTo(fallbackLayer);
  });

  var tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, crossOrigin: false,
    attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap katkıcıları</a>'
  }).addTo(map);
  var tileOk = 0, tileErr = 0, usingFallback = false;
  tiles.on('tileload', function () { tileOk++; if (usingFallback) setFallback(false); });
  tiles.on('tileerror', function () { tileErr++; if (!tileOk && tileErr >= 3) setFallback(true); });
  setTimeout(function () { if (!tileOk) setFallback(true); }, 6000);
  function setFallback(on) {
    if (on === usingFallback) return;
    usingFallback = on;
    if (on) { fallbackLayer.addTo(map); updatePlaceVisibility(); map.attributionControl.addAttribution('Kıyı çizgisi: OpenStreetMap (ODbL)'); }
    else { map.removeLayer(fallbackLayer); }
  }
  function updatePlaceVisibility() {
    var z = map.getZoom();
    fallbackLayer.eachLayer(function (l) {
      if (!l.options.rank) return;
      var el = l.getElement && l.getElement();
      if (el) el.style.display = (l.options.rank === 3 && z < 12) || (l.options.rank === 2 && z < 10) ? 'none' : '';
    });
  }
  map.on('zoomend', updatePlaceVisibility);

  var boxLayer = L.rectangle([[R.minLat, R.minLon], [R.maxLat, R.maxLon]], { color: '#ff5a1f', weight: 1.5, dashArray: '6 6', fill: false, interactive: false });
  function applyBox() { if (prefs.box) boxLayer.addTo(map); else map.removeLayer(boxLayer); }
  applyBox();

  var srcAttr = '';
  function setSourceAttribution(html, plain) {
    if (srcAttr) map.attributionControl.removeAttribution(srcAttr);
    srcAttr = html; if (html) map.attributionControl.addAttribution(html);
    $('srcName').innerHTML = plain;
  }

  // ===================== GEMİ DEPOSU VE ÇİZİM =====================
  var store = new Map();
  var view = new Map(); // mmsi -> {marker, trail, sig}
  var selected = null, follow = false;
  var trailLayer = L.layerGroup().addTo(map);
  var mode = null, feed = null;

  function heading(v) {
    if (v.hdg != null) return v.hdg;
    if (v.cog != null && (v.sog || 0) >= 0.5) return v.cog;
    return null;
  }
  function isMoving(v) { return (v.sog || 0) >= 0.5 && !AISCore.isStationaryStatus(v.nav); }
  function color(v) { return (CAT[v.cat] || CAT.other).color; }

  function shipSvg(v) {
    var c = color(v), h = heading(v), big = (v.length || 0) >= 150;
    var ring = '<circle class="ring" cx="14" cy="14" r="13" fill="none" stroke="#ff5a1f" stroke-width="2.5"/>';
    if (v.kind === 'aton') return '<svg viewBox="0 0 28 28">' + ring + '<path d="M14 7 L20 14 L14 21 L8 14 Z" fill="#fff" stroke="#7048e8" stroke-width="2"/></svg>';
    if (v.kind === 'base') return '<svg viewBox="0 0 28 28">' + ring + '<rect x="9" y="9" width="10" height="10" fill="#fff" stroke="#495057" stroke-width="2"/></svg>';
    if (h == null || !isMoving(v)) {
      var r = big ? 6.5 : 5;
      return '<svg viewBox="0 0 28 28">' + ring + '<circle cx="14" cy="14" r="' + r + '" fill="' + c + '" stroke="#fff" stroke-width="1.6"/>' +
        (h != null ? '<path d="M14 14 L14 ' + (14 - r - 5) + '" stroke="' + c + '" stroke-width="2"/>' : '') + '</svg>';
    }
    var s = big ? 1.2 : 1;
    return '<svg viewBox="0 0 28 28">' + ring + '<g transform="translate(14 14) scale(' + s + ') translate(-14 -14)"><path d="M14 2.5 L19.5 20 Q14 24.5 8.5 20 Z" fill="' + c + '" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></g></svg>';
  }

  function displayPos(v, now) {
    if (!prefs.dr || !isMoving(v) || v.cog == null || !v.posTime) return [v.lat, v.lon, false];
    var f = mode === 'demo' && feed ? feed.speed : 1;
    var dt = Math.min(CONFIG.drMaxSec, Math.max(0, (now - v.posTime) / 1000)) * f;
    if (dt < 1) return [v.lat, v.lon, false];
    var d = v.sog * 0.514444 * dt, rad = v.cog * Math.PI / 180;
    var dLat = d * Math.cos(rad) / 111320, dLon = d * Math.sin(rad) / (111320 * Math.cos(v.lat * Math.PI / 180));
    return [v.lat + dLat, v.lon + dLon, true];
  }

  function visible(v) { return !prefs.hidden[v.cat || 'other']; }

  function draw(v, now) {
    var e = view.get(v.mmsi);
    if (v.lat == null) return;
    if (!visible(v)) { if (e) remove(v.mmsi, true); return; }
    var p = displayPos(v, now);
    var sig = (v.cat || '') + '|' + (heading(v) == null ? 'x' : 'h') + '|' + (isMoving(v) ? 'm' : 's') + '|' + ((v.length || 0) >= 150) + '|' + v.kind;
    if (!e) {
      var m = L.marker([p[0], p[1]], { icon: L.divIcon({ className: 'ship', html: shipSvg(v), iconSize: [28, 28] }), keyboard: false, riseOnHover: true, title: v.name || String(v.mmsi) });
      m.on('click', function () { select(v.mmsi, false); });
      m.addTo(map);
      e = { marker: m, sig: sig, trail: null, label: false };
      view.set(v.mmsi, e);
    } else {
      e.marker.setLatLng([p[0], p[1]]);
      if (e.sig !== sig) { e.marker.setIcon(L.divIcon({ className: 'ship', html: shipSvg(v), iconSize: [28, 28] })); e.sig = sig; }
    }
    var el = e.marker.getElement();
    if (el) {
      var svg = el.querySelector('svg');
      var h = heading(v);
      if (svg && isMoving(v) && h != null) svg.style.transform = 'rotate(' + h + 'deg)';
      else if (svg && h != null) svg.style.transform = 'rotate(' + h + 'deg)';
      else if (svg) svg.style.transform = '';
      el.classList.toggle('stale', now - (v.lastRx || now) > CONFIG.staleAfterMs);
      el.classList.toggle('sel', selected === v.mmsi);
    }
    // etiket
    var wantLabel = prefs.labels && map.getZoom() >= 13 && !!v.name;
    if (wantLabel && !e.label) { e.marker.bindTooltip(esc(v.name), { permanent: true, direction: 'right', offset: [10, 0], className: 'ship-label' }); e.label = v.name; }
    else if (wantLabel && e.label !== v.name) { e.marker.setTooltipContent(esc(v.name)); e.label = v.name; }
    else if (!wantLabel && e.label) { e.marker.unbindTooltip(); e.label = false; }
    // iz
    if (prefs.trails && v.trail && v.trail.length) {
      var pts = v.trail.map(function (t) { return [t[0], t[1]]; }).concat([[v.lat, v.lon]]);
      if (!e.trail) e.trail = L.polyline(pts, { color: color(v), weight: selected === v.mmsi ? 3 : 1.6, opacity: selected === v.mmsi ? 0.9 : 0.55, interactive: false }).addTo(trailLayer);
      else { e.trail.setLatLngs(pts); e.trail.setStyle({ color: color(v), weight: selected === v.mmsi ? 3 : 1.6, opacity: selected === v.mmsi ? 0.9 : 0.55 }); }
    } else if (e.trail) { trailLayer.removeLayer(e.trail); e.trail = null; }
  }

  function remove(mmsi, keepData) {
    var e = view.get(mmsi);
    if (e) { map.removeLayer(e.marker); if (e.trail) trailLayer.removeLayer(e.trail); view.delete(mmsi); }
    if (!keepData) { store.delete(mmsi); if (selected === mmsi) closeDetail(); }
  }

  // ---- güncellemeleri toplu işle ----
  var pending = new Set(), raf = 0, lastData = 0;
  function ingest(u) {
    if (!u || !u.mmsi) return;
    if (u.lat != null && !(u.lat >= QBOX[0] && u.lat <= QBOX[2] && u.lon >= QBOX[1] && u.lon <= QBOX[3])) { if (store.has(u.mmsi)) remove(u.mmsi); return; }
    var v = AISCore.merge(store, u, Date.now());
    if (!v) return;
    lastData = Date.now();
    pending.add(v.mmsi);
    if (!raf) raf = requestAnimationFrame(flush);
  }
  function ingestFull(o) {
    // sunucudan gelen hazır gemi nesnesi
    var had = store.get(o.mmsi);
    var u = {}; for (var k in o) if (k !== 'trail' && k !== 'lastRx' && k !== 'firstSeen') u[k] = o[k];
    ingest(u);
    var v = store.get(o.mmsi);
    if (v && !had && o.trail && o.trail.length) v.trail = o.trail.slice();
  }
  function flush() {
    raf = 0;
    var now = Date.now();
    pending.forEach(function (m) { var v = store.get(m); if (v) draw(v, now); });
    pending.clear();
    if (selected != null && store.has(selected)) renderDetail();
    scheduleList();
  }

  // saniyelik: tahmini konum, soluklaştırma, temizlik, takip
  setInterval(function () {
    var now = Date.now();
    store.forEach(function (v) {
      var age = now - (v.lastRx || 0);
      var ttl = isMoving(v) ? CONFIG.dropMovingMs : CONFIG.dropStationaryMs;
      if (v.lat == null && age > 15 * 60e3) { store.delete(v.mmsi); return; }
      if (age > ttl) { remove(v.mmsi); return; }
      if (v.lat != null && (prefs.dr || view.has(v.mmsi))) draw(v, now);
    });
    if (follow && selected != null) { var e = view.get(selected); if (e) map.panTo(e.marker.getLatLng(), { animate: true }); }
    if (selected != null) renderDetail();
    updateCounts();
    updateStatusIdle();
  }, 1000);

  map.on('zoomend', function () { var now = Date.now(); store.forEach(function (v) { draw(v, now); }); });
  map.on('dragstart', function () { if (follow) { follow = false; renderDetail(); } });

  // ===================== LİSTE, FİLTRE, SAYAÇLAR =====================
  function counts() {
    var c = { total: 0, moving: 0, still: 0, cat: {} };
    store.forEach(function (v) {
      if (v.lat == null || v.kind === 'aton' || v.kind === 'base') return;
      c.total++; if (isMoving(v)) c.moving++; else c.still++;
      c.cat[v.cat || 'other'] = (c.cat[v.cat || 'other'] || 0) + 1;
    });
    return c;
  }
  function updateCounts() {
    var c = counts();
    $('cTotal').textContent = fmt(c.total); $('cMoving').textContent = fmt(c.moving); $('cStill').textContent = fmt(c.still);
    CAT_ORDER.forEach(function (k) { var b = document.querySelector('.chip[data-cat="' + k + '"] b'); if (b) b.textContent = c.cat[k] || 0; });
  }
  function buildChips() {
    $('chips').innerHTML = CAT_ORDER.map(function (k) {
      return '<button type="button" class="chip" data-cat="' + k + '" aria-pressed="' + (!prefs.hidden[k]) + '"><i style="background:' + CAT[k].color + '"></i>' + esc(CAT[k].label) + ' <b>0</b></button>';
    }).join('');
    $('chips').addEventListener('click', function (ev) {
      var b = ev.target.closest('.chip'); if (!b) return;
      var k = b.dataset.cat; prefs.hidden[k] = !prefs.hidden[k]; save('hidden', prefs.hidden);
      b.setAttribute('aria-pressed', String(!prefs.hidden[k]));
      var now = Date.now(); store.forEach(function (v) { draw(v, now); }); scheduleList();
    });
  }

  var listTimer = 0;
  function scheduleList() { if (!listTimer) listTimer = setTimeout(renderList, 400); }
  function renderList() {
    listTimer = 0;
    var q = $('q').value.trim().toLocaleUpperCase('tr-TR');
    var arr = [];
    store.forEach(function (v) {
      if (v.lat == null || v.kind === 'aton' || v.kind === 'base' || !visible(v)) return;
      if (q && !((v.name || '').toLocaleUpperCase('tr-TR').indexOf(q) >= 0 || String(v.mmsi).indexOf(q) >= 0 || (v.callsign || '').toUpperCase().indexOf(q) >= 0)) return;
      arr.push(v);
    });
    var s = prefs.sort;
    arr.sort(function (a, b) {
      if (s === 'name') return (a.name || '~' + a.mmsi).localeCompare(b.name || '~' + b.mmsi, 'tr');
      if (s === 'recent') return (b.lastRx || 0) - (a.lastRx || 0);
      if (s === 'type') return CAT_ORDER.indexOf(a.cat) - CAT_ORDER.indexOf(b.cat) || (b.sog || 0) - (a.sog || 0);
      return (b.sog || 0) - (a.sog || 0);
    });
    var shown = arr.slice(0, 400);
    $('list').innerHTML = shown.length ? shown.map(function (v) {
      var h = heading(v);
      var icon = isMoving(v) && h != null
        ? '<svg viewBox="0 0 28 28" style="transform:rotate(' + h + 'deg)"><path d="M14 2.5 L19.5 20 Q14 24.5 8.5 20 Z" fill="' + color(v) + '"/></svg>'
        : '<svg viewBox="0 0 28 28"><circle cx="14" cy="14" r="7" fill="' + color(v) + '"/></svg>';
      return '<li tabindex="0" data-m="' + v.mmsi + '"' + (selected === v.mmsi ? ' class="sel"' : '') + '>' + icon +
        '<div><div class="nm">' + esc(v.name || 'MMSI ' + v.mmsi) + '</div><div class="mt">' + esc(v.type != null ? AISCore.typeLabel(v.type) : (v.typeText || 'Tip bilinmiyor')) + ' · ' + esc(AISCore.navLabel(v.nav)) + '</div></div>' +
        '<div class="spd">' + fmt(v.sog, 1) + '<small>knot</small></div></li>';
    }).join('') + (arr.length > shown.length ? '<li class="empty">+' + (arr.length - shown.length) + ' gemi daha (aramayı daraltın)</li>' : '')
      : '<li class="empty">' + (store.size ? 'Bu filtreye uyan gemi yok.' : 'Henüz gemi verisi gelmedi.') + '</li>';
  }
  $('list').addEventListener('click', function (ev) { var li = ev.target.closest('li[data-m]'); if (li) select(+li.dataset.m, true); });
  $('list').addEventListener('keydown', function (ev) { if (ev.key === 'Enter') { var li = ev.target.closest('li[data-m]'); if (li) select(+li.dataset.m, true); } });
  $('q').addEventListener('input', scheduleList);
  $('sort').value = prefs.sort;
  $('sort').addEventListener('change', function () { prefs.sort = this.value; save('sort', prefs.sort); renderList(); });

  // ===================== GEMİ AYRINTISI =====================
  function select(mmsi, fly) {
    var prev = selected; selected = mmsi; follow = false;
    var now = Date.now();
    if (prev != null && store.has(prev)) draw(store.get(prev), now);
    var v = store.get(mmsi); if (!v) return;
    draw(v, now);
    if (fly) { var e = view.get(mmsi); if (e) map.flyTo(e.marker.getLatLng(), Math.max(map.getZoom(), 14), { duration: 0.8 }); }
    openPanel();
    renderDetail(); renderList();
  }
  function closeDetail() {
    var prev = selected; selected = null; follow = false;
    $('detail').hidden = true;
    if (prev != null && store.has(prev)) draw(store.get(prev), Date.now());
    renderList();
  }
  // ===================== GEMİ FOTOĞRAFI (Wikimedia Commons) =====================
  // Yalnızca açık lisanslı Commons fotoğrafları. Önce IMO numarasının kategorisine, IMO yoksa
  // tam ad eşleşen "AD (ship, YIL)" kategorisine bakılır; birden çok aday varsa yanlış eşleşmemek için gösterilmez.
  var COMMONS = 'https://commons.wikimedia.org/w/api.php';
  var photoCache = new Map();   // anahtar -> { node, state }
  function commons(params) {
    var q = Object.keys(params).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(params[k]); }).join('&');
    return fetch(COMMONS + '?' + q + '&format=json&formatversion=2&origin=*').then(function (r) { if (!r.ok) throw new Error('commons ' + r.status); return r.json(); });
  }
  function stripHtml(s) { var d = document.createElement('div'); d.innerHTML = String(s || ''); return (d.textContent || '').replace(/\s+/g, ' ').trim(); }
  function filesIn(cat) {
    return commons({ action: 'query', generator: 'categorymembers', gcmtitle: cat, gcmtype: 'file', gcmlimit: 20, gcmsort: 'timestamp', gcmdir: 'desc',
      prop: 'imageinfo', iiprop: 'url|mime|extmetadata', iiurlwidth: 640 }).then(function (j) {
      var pages = (j.query && j.query.pages) || [];
      return pages.map(function (p) { var ii = p.imageinfo && p.imageinfo[0]; return ii && /^image\/(jpeg|png|webp)$/.test(ii.mime) ? { title: p.title, ii: ii } : null; }).filter(Boolean);
    });
  }
  function subcats(cat) {
    return commons({ action: 'query', list: 'categorymembers', cmtitle: cat, cmtype: 'subcat', cmlimit: 20 }).then(function (j) {
      return ((j.query && j.query.categorymembers) || []).map(function (m) { return m.title; });
    });
  }
  function shipCat(t) { return /\((ship|vessel|boat),? ?\d{4}\)$/i.test(t) || /\(ship\)$/i.test(t); }
  // Kategoride dosya yoksa alt kategorilere iner (ör. "AD (ship, 2013)" > "AD (ship, 2013) in Rotterdam").
  // Bir geminin kategorisinin alt kategorileri aynı gövdeye ait olduğundan derinlik sınırlı inmek güvenli.
  function deepFile(cat, depth) {
    return filesIn(cat).then(function (f) {
      if (f.length) return f[0];
      if (depth <= 0) return null;
      return subcats(cat).then(function (sc) {
        sc = sc.filter(shipCat).concat(sc.filter(function (x) { return !shipCat(x); })).slice(0, 4);
        var i = 0;
        function next() {
          if (i >= sc.length) return null;
          return deepFile(sc[i++], depth - 1).then(function (r) { return r || next(); });
        }
        return next();
      });
    });
  }
  function byImo(imo) { return deepFile('Category:IMO ' + imo, 3); }
  function byName(name) {
    var n = String(name || '').trim().replace(/\s+/g, ' ');
    if (n.length < 4 || /^\d+$/.test(n)) return Promise.resolve(null);
    return commons({ action: 'query', list: 'search', srnamespace: 14, srlimit: 20, srsearch: 'intitle:"' + n.replace(/"/g, '') + '"' }).then(function (j) {
      var want = n.toLocaleUpperCase('en-US');
      var hits = ((j.query && j.query.search) || []).map(function (s) { return s.title; }).filter(function (t) {
        var m = /^Category:(.+?) \((ship|vessel|boat),? ?\d{4}\)$/i.exec(t);
        return m && m[1].toLocaleUpperCase('en-US').replace(/\s+/g, ' ') === want;
      });
      if (hits.length !== 1) return null;   // hiç yok ya da aynı adlı birden çok gemi: gösterme
      return deepFile(hits[0], 2);
    });
  }
  function photoKey(v) { return v.imo ? 'imo:' + v.imo : (v.name ? 'name:' + String(v.name).trim().toUpperCase() : null); }
  function photoNode(v) {
    var key = photoKey(v);
    if (!key) return null;
    var hit = photoCache.get(key);
    if (hit) return hit.node;
    var node = document.createElement('figure');
    node.className = 'dphoto loading';
    node.innerHTML = '<div class="ph">Fotoğraf aranıyor…</div>';
    var entry = { node: node, state: 'loading' };
    photoCache.set(key, entry);
    var job = v.imo ? byImo(v.imo).then(function (f) { return f || (v.name ? byName(v.name) : null); }) : byName(v.name);
    job.then(function (f) {
      if (!f) throw new Error('none');
      var md = f.ii.extmetadata || {};
      var who = stripHtml(md.Artist && md.Artist.value) || 'Bilinmiyor';
      var lic = stripHtml(md.LicenseShortName && md.LicenseShortName.value) || 'lisans dosya sayfasında';
      var page = f.ii.descriptionurl || ('https://commons.wikimedia.org/wiki/' + encodeURIComponent(f.title));
      // Önizleme adresindeki izleme parametrelerini at; yüklenemezse Commons'un kendi yönlendirmesini dene.
      var src = String(f.ii.thumburl || f.ii.url).split('?')[0];
      var alt = 'https://commons.wikimedia.org/wiki/Special:FilePath/' + encodeURIComponent(f.title.replace(/^File:/, '')) + '?width=500';
      node.className = 'dphoto';
      node.innerHTML = '<a href="' + esc(page) + '" target="_blank" rel="noopener"></a>' +
        '<figcaption>Fotoğraf: ' + esc(who.slice(0, 80)) + ' · ' + esc(lic) + ' · <a href="' + esc(page) + '" target="_blank" rel="noopener">Wikimedia Commons</a></figcaption>';
      var img = new Image();
      img.alt = (v.name || 'Gemi') + ' fotoğrafı';
      img.referrerPolicy = 'no-referrer';
      img.decoding = 'async';
      var triedAlt = false;
      img.onerror = function () {
        if (!triedAlt) { triedAlt = true; img.src = alt; return; }
        img.remove();
        var ph = document.createElement('div'); ph.className = 'ph';
        ph.textContent = 'Fotoğraf şu an yüklenemedi, Commons bağlantısından açılabilir.';
        node.insertBefore(ph, node.firstChild);
      };
      img.src = src;
      node.firstChild.appendChild(img);
      entry.state = 'ok';
    }).catch(function (e) {
      node.className = 'dphoto none';
      node.innerHTML = '<div class="ph">Açık kaynaklarda bu geminin fotoğrafı bulunamadı.</div>';
      entry.state = 'none';
      if (e && e.message !== 'none') { entry.state = 'error'; photoCache.delete(key); }   // ağ hatası: sonraki tıklamada yeniden dene
    });
    return node;
  }

  function renderDetail() {
    var v = store.get(selected), d = $('detail');
    if (!v) { d.hidden = true; return; }
    d.hidden = false;
    var flag = AISCore.flagOf(v.mmsi);
    var p = displayPos(v, Date.now());
    var srcTxt = v.source === 'demo' ? '<span class="badge">Simülasyon</span>' : esc(srcLabel(v.source));
    var rows = [
      ['Durum', esc(AISCore.navLabel(v.nav))],
      ['Varış yeri', esc(v.dest || '—') + (v.eta ? ' · ETA ' + esc(v.eta) : '')],
      ['Boyut', v.length ? fmt(v.length) + ' × ' + fmt(v.beam) + ' m' : '—'],
      ['Su çekimi', v.draught ? fmt(v.draught, 1) + ' m' : '—'],
      ['MMSI', esc(v.mmsi) + (flag ? ' · ' + esc(flag) : '')],
      ['IMO', v.imo ? esc(v.imo) : '—'],
      ['Çağrı işareti', esc(v.callsign || '—')],
      ['AIS sınıfı', esc(v.cls || '—')],
      ['Konum', fmt(p[0], 5) + ', ' + fmt(p[1], 5) + (p[2] ? ' (tahmini)' : '')],
      ['Son rapor', esc(ago(v.posTime || v.t))],
      ['Kaynak', srcTxt]
    ];
    d.innerHTML =
      '<div class="dhead"><h2>' + esc(v.name || 'MMSI ' + v.mmsi) + '</h2><button class="xbtn" id="dClose" aria-label="Kapat">×</button></div>' +
      '<p class="dsub"><i style="display:inline-block;width:10px;height:10px;border-radius:3px;background:' + color(v) + ';margin-right:6px"></i>' +
      esc(v.type != null ? AISCore.typeLabel(v.type) : (v.typeText || 'Tip bilinmiyor')) + '</p>' +
      '<div class="figs"><div class="fig"><b>' + fmt(v.sog, 1) + '</b><span>hız, knot</span></div>' +
      '<div class="fig"><b>' + (v.cog == null ? '—' : fmt(v.cog) + '°') + '</b><span>rota (COG)</span></div>' +
      '<div class="fig"><b>' + (v.hdg == null ? '—' : fmt(v.hdg) + '°') + '</b><span>pruva</span></div></div>' +
      '<dl class="kv">' + rows.map(function (r) { return '<dt>' + r[0] + '</dt><dd>' + r[1] + '</dd>'; }).join('') + '</dl>' +
      '<div class="dact"><button class="btn small" id="dFollow" aria-pressed="' + follow + '">' + (follow ? 'Takibi bırak' : 'Haritada takip et') + '</button>' +
      '<button class="btn small" id="dZoom">Gemiye git</button></div>';
    var ph = photoNode(v), sub = d.querySelector('.dsub');
    if (ph && sub) sub.insertAdjacentElement('afterend', ph);
    $('dClose').onclick = closeDetail;
    $('dFollow').onclick = function () { follow = !follow; if (follow) { var e = view.get(selected); if (e) map.panTo(e.marker.getLatLng()); } renderDetail(); };
    $('dZoom').onclick = function () { var e = view.get(selected); if (e) map.flyTo(e.marker.getLatLng(), Math.max(map.getZoom(), 15), { duration: 0.8 }); };
  }
  function srcLabel(s) {
    if (!s) return '—';
    if (s === 'yerel-alici') return 'Kendi AIS alıcınız';
    if (/^station:|^udp:|^peer:/.test(s)) return 'Open Waters gönüllü alıcısı (' + s + ')';
    return 'Open Waters · ' + s;
  }
  map.on('click', function () { if (selected != null) closeDetail(); });

  // ===================== PANEL =====================
  var panel = $('panel');
  function openPanel() { panel.classList.remove('closed'); $('btnList').setAttribute('aria-pressed', 'true'); setTimeout(function () { map.invalidateSize(); }, 50); }
  $('btnList').onclick = function () {
    var closed = panel.classList.toggle('closed');
    this.setAttribute('aria-pressed', String(!closed)); setTimeout(function () { map.invalidateSize(); }, 50);
  };
  $('sheetHandle').onclick = function () { panel.classList.toggle('tall'); };
  if (window.matchMedia('(max-width:760px)').matches) { panel.classList.add('closed'); $('btnList').setAttribute('aria-pressed', 'false'); }

  // ===================== DURUM GÖSTERGESİ =====================
  var statusInfo = { kind: 'wait', text: 'Bağlanıyor', note: '' };
  function setStatus(kind, text, note) {
    statusInfo = { kind: kind, text: text, note: note || '' };
    var p = $('pill'); p.className = 'pill ' + kind; $('pillText').textContent = text;
    var b = $('banner');
    if (kind === 'demo') {
      b.className = 'banner'; b.hidden = false;
      $('bannerText').textContent = 'Demo: Haritadaki gemiler simülasyondur, gerçek değildir. ' + (note || '');
    } else if (note) {
      b.className = 'banner info'; b.hidden = false; $('bannerText').textContent = note;
    } else b.hidden = true;
  }
  function updateStatusIdle() {
    if (mode !== 'direct' && mode !== 'server') return;
    if (statusInfo.kind !== 'live') return;
    var c = counts().total;
    if (!c && Date.now() - connectedAt > 60e3 && !statusInfo.note) {
      setStatus('live', 'Canlı', 'Kaynağa bağlı, ancak bölgeden henüz gemi raporu gelmedi. Bu bölgede alıcı kapsaması kısıtlı olabilir; Ayarlar bölümünden demoya geçebilirsiniz.');
    } else if (c && statusInfo.note && /henüz gemi raporu/.test(statusInfo.note)) setStatus('live', 'Canlı', '');
  }
  $('bannerBtn').onclick = openSettings;

  // ===================== VERİ KAYNAKLARI =====================
  var connectedAt = 0, ws = null, es = null, retryTimer = 0, backoff = 2000, genId = 0;

  function stopFeeds() {
    genId++;
    clearTimeout(retryTimer);
    if (ws) { try { ws.onclose = null; ws.close(); } catch (e) { } ws = null; }
    if (es) { try { es.close(); } catch (e) { } es = null; }
    if (feed) { feed.stop(); feed = null; }
    store.forEach(function (v, m) { remove(m); });
    store.clear(); closeDetail(); renderList(); updateCounts();
  }

  function startDemo(reason) {
    mode = 'demo';
    setSourceAttribution('AIS: demo (simülasyon)', 'demo (simülasyon) — gerçek gemi değildir');
    setStatus('demo', 'Demo', reason || '');
    feed = new window.DemoFeed(ingest, function (m) { remove(m); });
    feed.setSpeed(prefs.demoSpeed);
    feed.start();
  }

  function serverUrl(p) { return (CONFIG.serverBase || '') + p; }

  function tryServer(timeoutMs) {
    return new Promise(function (resolve) {
      var done = false, t = setTimeout(function () { if (!done) { done = true; resolve(null); } }, timeoutMs || 2500);
      try {
        fetch(serverUrl('api/health'), { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; })
          .then(function (j) { if (!done) { done = true; clearTimeout(t); resolve(j && j.mode === 'server' ? j : null); } })
          .catch(function () { if (!done) { done = true; clearTimeout(t); resolve(null); } });
      } catch (e) { done = true; clearTimeout(t); resolve(null); }
    });
  }

  function startServer(h) {
    mode = 'server';
    var my = genId;
    setSourceAttribution('AIS: <a href="https://openwaters.io/ais/" target="_blank" rel="noopener">Open Waters AIS</a> (sunucu üzerinden)', '<a href="https://openwaters.io/ais/" target="_blank" rel="noopener">Open Waters AIS</a> ve bağlıysa kendi alıcınız');
    setStatus('wait', 'Bağlanıyor');
    es = new EventSource(serverUrl('api/stream'));
    es.addEventListener('open', function () { if (my !== genId) return; connectedAt = Date.now(); setStatus('live', 'Canlı'); });
    es.addEventListener('snapshot', function (e) { if (my !== genId) return; JSON.parse(e.data).forEach(ingestFull); });
    es.addEventListener('update', function (e) { if (my !== genId) return; JSON.parse(e.data).forEach(ingestFull); });
    es.addEventListener('remove', function (e) { if (my !== genId) return; JSON.parse(e.data).forEach(function (m) { remove(m); }); });
    es.addEventListener('status', function (e) {
      if (my !== genId) return;
      var s = JSON.parse(e.data), up = s.upstream || {};
      if (up.state && up.state !== 'bağlı' && up.state !== 'devre dışı') setStatus('live', 'Canlı', 'Sunucu veri kaynağına yeniden bağlanıyor: ' + (up.detail || up.state));
      else if (statusInfo.note && /yeniden bağlanıyor/.test(statusInfo.note)) setStatus('live', 'Canlı', '');
    });
    es.onerror = function () { if (my !== genId) return; setStatus('err', 'Bağlantı koptu', 'Sunucuyla bağlantı koptu, otomatik olarak yeniden deneniyor.'); };
  }

  function startDirect(onFail) {
    mode = 'direct';
    var my = genId, welcomed = false, failed = false;
    setSourceAttribution('AIS: <a href="https://openwaters.io/ais/" target="_blank" rel="noopener">Open Waters AIS</a>', '<a href="https://openwaters.io/ais/" target="_blank" rel="noopener">Open Waters AIS</a>');
    setStatus('wait', 'Bağlanıyor');
    var url = CONFIG.openWatersWs + (prefs.token ? '?key=' + encodeURIComponent(prefs.token) : '');
    function fail(why) {
      if (failed || my !== genId) return; failed = true;
      if (onFail && !welcomed) { onFail(why); return; }
      setStatus('err', 'Bağlantı koptu', why + ' Yeniden deneniyor.');
      retryTimer = setTimeout(function () { if (my === genId) { failed = false; open(); } }, backoff);
      backoff = Math.min(backoff * 2, 60e3);
    }
    function open() {
      try { ws = new WebSocket(url); } catch (e) { fail('Tarayıcı bu bağlantıya izin vermedi.'); return; }
      var guard = setTimeout(function () { if (!welcomed) { try { ws.close(); } catch (e) { } fail('Kaynak yanıt vermedi.'); } }, 10000);
      ws.onopen = function () { ws.send(JSON.stringify({ type: 'subscribe', bbox: [QBOX], snapshot: true })); };
      ws.onmessage = function (e) {
        if (my !== genId) return;
        var f; try { f = JSON.parse(typeof e.data === 'string' ? e.data : ''); } catch (x) { return; }
        if (f.type === 'welcome') {
          welcomed = true; clearTimeout(guard); backoff = 2000; connectedAt = Date.now(); onFail = null;
          setStatus('live', 'Canlı');
        } else if (f.type === 'event') {
          if (!welcomed) { welcomed = true; clearTimeout(guard); connectedAt = Date.now(); setStatus('live', 'Canlı'); }
          ingest(AISCore.fromOpenWatersEvent(f));
        } else if (f.type === 'error') {
          setStatus(welcomed ? 'live' : 'err', welcomed ? 'Canlı' : 'Hata', 'Kaynak bir hata bildirdi: ' + String(f.error || ''));
        }
      };
      ws.onerror = function () { };
      ws.onclose = function () { clearTimeout(guard); fail(welcomed ? 'Bağlantı kapandı.' : 'Canlı kaynağa bağlanılamadı.'); };
    }
    open();
    // REST ile son durum (isimler, demirli gemiler). Tarayıcı izin vermezse sessizce geçilir.
    try {
      var q = CONFIG.openWatersRest + '?bbox=' + QBOX.join(',') + '&max_age=12h&max_age_moving=30m' + (prefs.token ? '&key=' + encodeURIComponent(prefs.token) : '');
      fetch(q).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
        if (!j || my !== genId) return;
        (j.features || []).forEach(function (f) { ingest(AISCore.fromVesselFeature(f)); });
      }).catch(function () { });
    } catch (e) { }
  }

  function start() {
    stopFeeds();
    var src = prefs.source;
    if (src === 'demo') return startDemo('Ayarlarda demo seçili.');
    if (src === 'direct') return startDirect(null);
    tryServer().then(function (h) {
      if (h) return startServer(h);
      if (src === 'server') {
        return startDemo('Kendi sunucunuza (server.js) ulaşılamadı; sayfayı sunucu üzerinden açın ya da Ayarlar\'dan başka bir kaynak seçin.');
      }
      startDirect(function () {
        startDemo('Bu sayfa canlı AIS kaynağına bağlanamadı (bulunduğu ortam dış bağlantılara izin vermiyor olabilir). Sunucuyla ya da kendi bilgisayarınızda açtığınızda canlı veri gelir.');
      });
    });
  }

  // ===================== AYARLAR =====================
  function openSettings() {
    var m = $('settings');
    document.querySelectorAll('input[name=src]').forEach(function (r) { r.checked = r.value === prefs.source; });
    $('token').value = prefs.token || '';
    $('optTrails').checked = prefs.trails; $('optLabels').checked = prefs.labels; $('optDR').checked = prefs.dr; $('optBox').checked = prefs.box;
    $('demoSpeed').value = String(prefs.demoSpeed);
    m.hidden = false; $('setSave').focus();
  }
  function closeSettings() { $('settings').hidden = true; $('btnSettings').focus(); }
  $('btnSettings').onclick = openSettings;
  $('setCancel').onclick = closeSettings;
  $('settings').addEventListener('click', function (e) { if (e.target === this) closeSettings(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !$('settings').hidden) closeSettings(); });
  $('setSave').onclick = function () {
    var src = (document.querySelector('input[name=src]:checked') || {}).value || 'auto';
    var tok = $('token').value.trim();
    var restart = src !== prefs.source || tok !== (prefs.token || '');
    prefs.source = src; prefs.token = tok;
    prefs.trails = $('optTrails').checked; prefs.labels = $('optLabels').checked; prefs.dr = $('optDR').checked; prefs.box = $('optBox').checked;
    prefs.demoSpeed = +$('demoSpeed').value;
    ['source', 'token', 'trails', 'labels', 'dr', 'box', 'demoSpeed'].forEach(function (k) { save(k, prefs[k]); });
    if (feed) feed.setSpeed(prefs.demoSpeed);
    applyBox();
    closeSettings();
    if (restart) start();
    else { var now = Date.now(); store.forEach(function (v) { draw(v, now); }); }
  };

  // ===================== BAŞLAT =====================
  buildChips();
  renderList();
  start();
})();
