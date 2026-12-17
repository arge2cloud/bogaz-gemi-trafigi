/*
 * ais-core.js
 * Tarayıcı ve Node.js tarafında ortak kullanılan AIS yardımcıları:
 *  - bölge (bounding box) tanımı
 *  - gemi tipi / seyir durumu / bayrak sözlükleri
 *  - Open Waters AIS (aisstream uyumlu go-ais alan adları) mesajlarını
 *    tek bir "gemi güncellemesi" biçimine çeviren normalizasyon
 *  - gemi deposunda birleştirme (merge)
 * Bağımlılık yoktur. UMD: <script src="ais-core.js"> veya require('./ais-core').
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AISCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // İstanbul Boğazı (Karadeniz girişi dahil) + Marmara'nın Adalar kısmı.
  // [minLat, minLon, maxLat, maxLon]  — Open Waters bbox sırası.
  var REGION = { minLat: 40.78, minLon: 28.80, maxLat: 41.27, maxLon: 29.32 };

  function inRegion(lat, lon, r) {
    r = r || REGION;
    return lat >= r.minLat && lat <= r.maxLat && lon >= r.minLon && lon <= r.maxLon;
  }

  // ---- Gemi tipi (AIS "ship and cargo type", 0-99) ----
  var CATEGORIES = {
    cargo:     { label: 'Kargo',            color: '#2f9e44' },
    tanker:    { label: 'Tanker',           color: '#e03131' },
    passenger: { label: 'Yolcu / feribot',  color: '#1c7ed6' },
    highspeed: { label: 'Yüksek süratli',   color: '#f2b705' },
    tug:       { label: 'Römorkör / kılavuz', color: '#0ca5b8' },
    special:   { label: 'Özel / resmi',     color: '#7048e8' },
    fishing:   { label: 'Balıkçı',          color: '#f76707' },
    pleasure:  { label: 'Gezi / yelkenli',  color: '#d6336c' },
    other:     { label: 'Diğer / bilinmiyor', color: '#868e96' }
  };

  function typeLabel(code) {
    if (code == null || isNaN(code)) return 'Bilinmiyor';
    code = +code;
    var fixed = {
      30: 'Balıkçı teknesi', 31: 'Römorkör (çeken)', 32: 'Römorkör (uzun çeki)',
      33: 'Tarama / sualtı işi', 34: 'Dalış operasyonu', 35: 'Askerî',
      36: 'Yelkenli', 37: 'Gezi teknesi', 50: 'Kılavuz (pilot)',
      51: 'Arama kurtarma', 52: 'Römorkör', 53: 'Liman hizmet', 54: 'Kirlilik önleme',
      55: 'Kolluk', 58: 'Sağlık nakil', 59: 'Özel statü'
    };
    if (fixed[code]) return fixed[code];
    if (code >= 20 && code <= 29) return 'Kanat etkili araç (WIG)';
    if (code >= 40 && code <= 49) return 'Yüksek süratli tekne';
    if (code >= 60 && code <= 69) return 'Yolcu gemisi';
    if (code >= 70 && code <= 79) return 'Kargo gemisi';
    if (code >= 80 && code <= 89) return 'Tanker';
    if (code >= 90 && code <= 99) return 'Diğer';
    return 'Bilinmiyor';
  }

  function typeCategory(code) {
    if (code == null || isNaN(code)) return 'other';
    code = +code;
    if (code >= 70 && code <= 79) return 'cargo';
    if (code >= 80 && code <= 89) return 'tanker';
    if (code >= 60 && code <= 69) return 'passenger';
    if (code >= 40 && code <= 49) return 'highspeed';
    if (code === 31 || code === 32 || code === 52 || code === 50 || code === 53 || code === 54) return 'tug';
    if (code === 33 || code === 34 || code === 35 || code === 51 || code === 55 || code === 58 || code === 59) return 'special';
    if (code === 30) return 'fishing';
    if (code === 36 || code === 37) return 'pleasure';
    return 'other';
  }

  // Bazı servisler tipi metin olarak verebilir; kaba eşleme.
  function categoryFromText(s) {
    if (!s) return null;
    s = String(s).toLowerCase();
    if (/tank/.test(s)) return 'tanker';
    if (/cargo|container|bulk|carrier|kargo/.test(s)) return 'cargo';
    if (/passenger|ferry|yolcu/.test(s)) return 'passenger';
    if (/high.?speed|hsc/.test(s)) return 'highspeed';
    if (/tug|pilot|towing/.test(s)) return 'tug';
    if (/fish/.test(s)) return 'fishing';
    if (/sail|pleasure|yacht/.test(s)) return 'pleasure';
    if (/military|law|sar|search|medical|dredg|diving/.test(s)) return 'special';
    return null;
  }

  // ---- Seyir durumu ----
  var NAV_STATUS = {
    0: 'Seyirde (makineyle)', 1: 'Demirde', 2: 'Kumanda edilemiyor',
    3: 'Manevra kabiliyeti kısıtlı', 4: 'Su çekimi nedeniyle kısıtlı', 5: 'Bağlı (rıhtımda)',
    6: 'Karaya oturmuş', 7: 'Balık avında', 8: 'Seyirde (yelkenle)',
    14: 'AIS-SART / acil durum', 15: 'Tanımsız'
  };
  function navLabel(n) { return n == null ? '—' : (NAV_STATUS[n] || ('Kod ' + n)); }
  function isStationaryStatus(n) { return n === 1 || n === 5 || n === 6; }

  // ---- Bayrak (MMSI'nin ilk üç hanesi: MID) ----
  var MID = {};
  function addMid(list, name) { list.forEach(function (m) { MID[m] = name; }); }
  addMid([271], 'Türkiye'); addMid([272], 'Ukrayna'); addMid([273], 'Rusya');
  addMid([215, 229, 248, 249, 256], 'Malta'); addMid([351, 352, 353, 354, 355, 356, 357, 370, 371, 372, 373], 'Panama');
  addMid([636, 637], 'Liberya'); addMid([538], 'Marshall Adaları'); addMid([237, 239, 240, 241], 'Yunanistan');
  addMid([209, 210, 212], 'Kıbrıs (GKRY)'); addMid([247], 'İtalya'); addMid([226, 227, 228], 'Fransa');
  addMid([211, 218], 'Almanya'); addMid([232, 233, 234, 235], 'Birleşik Krallık'); addMid([244, 245, 246], 'Hollanda');
  addMid([219, 220], 'Danimarka'); addMid([257, 258, 259], 'Norveç'); addMid([265, 266], 'İsveç');
  addMid([230], 'Finlandiya'); addMid([224, 225], 'İspanya'); addMid([263, 255], 'Portekiz');
  addMid([238], 'Hırvatistan'); addMid([207], 'Bulgaristan'); addMid([264], 'Romanya');
  addMid([213], 'Gürcistan'); addMid([214], 'Moldova'); addMid([341], 'St. Kitts ve Nevis');
  addMid([375, 376, 377], 'St. Vincent ve Grenadinler'); addMid([312], 'Belize'); addMid([308, 309, 311], 'Bahamalar');
  addMid([304, 305], 'Antigua ve Barbuda'); addMid([477], 'Hong Kong'); addMid([563, 564, 565, 566], 'Singapur');
  addMid([412, 413, 414], 'Çin'); addMid([431, 432], 'Japonya'); addMid([440, 441], 'Güney Kore');
  addMid([470, 471], 'BAE'); addMid([403], 'Suudi Arabistan'); addMid([422], 'İran'); addMid([450], 'Lübnan');
  addMid([468], 'Suriye'); addMid([622], 'Mısır'); addMid([616], 'Komorlar'); addMid([667], 'Sierra Leone');
  addMid([671], 'Togo'); addMid([677], 'Tanzanya'); addMid([518], 'Cook Adaları'); addMid([572], 'Tuvalu');
  addMid([511], 'Palau'); addMid([338, 366, 367, 368, 369], 'ABD'); addMid([423], 'Azerbaycan');
  addMid([436], 'Kazakistan'); addMid([434], 'Türkmenistan'); addMid([261], 'Polonya'); addMid([613], 'Kamerun');
  addMid([466], 'Katar'); addMid([425], 'Irak'); addMid([428], 'İsrail'); addMid([314], 'Barbados'); addMid([319], 'Cayman Adaları');
  addMid([310], 'Bermuda'); addMid([620], 'Komorlar');
  function flagOf(mmsi) {
    var s = String(mmsi || '');
    if (s.length !== 9) return null;
    return MID[+s.slice(0, 3)] || null;
  }

  // ---- yardımcılar ----
  function num(v) {
    if (v == null || v === '') return null;
    var n = +v;
    return isFinite(n) ? n : null;
  }
  function clean(s) {
    if (s == null) return null;
    s = String(s).replace(/@+$/g, '').replace(/\s+/g, ' ').trim();
    return s ? s : null;
  }
  function pick(o, names) {
    if (!o) return undefined;
    for (var i = 0; i < names.length; i++) if (o[names[i]] !== undefined) return o[names[i]];
    return undefined;
  }
  function validLat(v) { return v != null && v >= -90 && v <= 90 && v !== 91; }
  function validLon(v) { return v != null && v >= -180 && v <= 180 && v !== 181; }
  function sogOf(v) { v = num(v); return v == null || v >= 102.2 || v < 0 ? null : v; }
  function cogOf(v) { v = num(v); return v == null || v >= 360 || v < 0 ? null : v; }
  function hdgOf(v) { v = num(v); return v == null || v >= 360 || v < 0 ? null : v; } // 511 = yok
  function dims(d, u) {
    if (!d) return;
    var A = num(pick(d, ['A', 'a', 'to_bow'])), B = num(pick(d, ['B', 'b', 'to_stern'])),
        C = num(pick(d, ['C', 'c', 'to_port'])), D = num(pick(d, ['D', 'd', 'to_starboard']));
    if (A != null && B != null && A + B > 0) u.length = A + B;
    if (C != null && D != null && C + D > 0) u.beam = C + D;
  }
  function eta(e) {
    if (!e) return null;
    var M = num(e.Month), D = num(e.Day), h = num(e.Hour), m = num(e.Minute);
    if (!M || !D || M > 12 || D > 31) return null;
    var pad = function (x) { return (x < 10 ? '0' : '') + x; };
    var s = pad(D) + '.' + pad(M);
    if (h != null && h < 24 && m != null && m < 60) s += ' ' + pad(h) + ':' + pad(m) + ' UTC';
    return s;
  }
  function toMs(t) {
    if (t == null) return null;
    if (typeof t === 'number') return t > 1e12 ? t : t * 1000;
    // "2026-12-14 21:05:01.123456 +0000 UTC" (aisstream) veya RFC3339
    var s = String(t).replace(/ \+0000 UTC$/, 'Z').replace(' ', 'T');
    var ms = Date.parse(s);
    if (isNaN(ms)) ms = Date.parse(String(t));
    return isNaN(ms) ? null : ms;
  }

  /*
   * Tek bir decode edilmiş AIS mesajını (go-ais alan adları) güncellemeye çevirir.
   * msgType: 'PositionReport' vb. msg: decode edilmiş gövde.
   */
  function fromDecoded(msgType, msg, extra) {
    var u = {};
    extra = extra || {};
    msg = msg || {};
    var mmsi = num(extra.mmsi != null ? extra.mmsi : pick(msg, ['UserID', 'MMSI', 'mmsi']));
    if (!mmsi) return null;
    u.mmsi = mmsi;
    var lat = num(extra.lat != null ? extra.lat : pick(msg, ['Latitude', 'latitude', 'lat']));
    var lon = num(extra.lon != null ? extra.lon : pick(msg, ['Longitude', 'longitude', 'lon']));
    switch (msgType) {
      case 'PositionReport':
      case 'StandardClassBPositionReport':
      case 'ExtendedClassBPositionReport':
      case 'LongRangeAisBroadcastMessage':
        if (validLat(lat) && validLon(lon) && !(lat === 0 && lon === 0)) { u.lat = lat; u.lon = lon; u.posTime = extra.time || Date.now(); }
        u.sog = sogOf(msg.Sog); u.cog = cogOf(msg.Cog);
        if (msgType !== 'LongRangeAisBroadcastMessage') u.hdg = hdgOf(msg.TrueHeading);
        if (msg.NavigationalStatus != null) u.nav = num(msg.NavigationalStatus);
        u.cls = msgType === 'PositionReport' || msgType === 'LongRangeAisBroadcastMessage' ? 'A' : 'B';
        if (msgType === 'ExtendedClassBPositionReport') {
          if (clean(msg.Name)) u.name = clean(msg.Name);
          if (num(msg.Type)) u.type = num(msg.Type);
          dims(msg.Dimension, u);
        }
        break;
      case 'ShipStaticData':
        if (clean(msg.Name)) u.name = clean(msg.Name);
        if (clean(msg.CallSign)) u.callsign = clean(msg.CallSign);
        if (num(msg.ImoNumber)) u.imo = num(msg.ImoNumber);
        if (num(msg.Type)) u.type = num(msg.Type);
        if (clean(msg.Destination)) u.dest = clean(msg.Destination);
        var dr = num(msg.MaximumStaticDraught); if (dr) u.draught = dr;
        var et = eta(msg.Eta); if (et) u.eta = et;
        dims(msg.Dimension, u);
        u.cls = 'A';
        break;
      case 'StaticDataReport':
        var ra = msg.ReportA || {}, rb = msg.ReportB || {};
        if (ra.Valid !== false && clean(ra.Name)) u.name = clean(ra.Name);
        if (rb.Valid !== false) {
          if (num(rb.ShipType)) u.type = num(rb.ShipType);
          if (clean(rb.CallSign)) u.callsign = clean(rb.CallSign);
          dims(rb.Dimension, u);
        }
        u.cls = 'B';
        break;
      case 'AidsToNavigationReport':
        u.kind = 'aton';
        if (clean(msg.Name)) u.name = clean(msg.Name);
        if (validLat(lat) && validLon(lon)) { u.lat = lat; u.lon = lon; u.posTime = extra.time || Date.now(); }
        break;
      case 'BaseStationReport':
        u.kind = 'base';
        if (validLat(lat) && validLon(lon)) { u.lat = lat; u.lon = lon; u.posTime = extra.time || Date.now(); }
        break;
      case 'StandardSearchAndRescueAircraftReport':
        u.kind = 'sar';
        if (validLat(lat) && validLon(lon)) { u.lat = lat; u.lon = lon; u.posTime = extra.time || Date.now(); }
        u.sog = sogOf(msg.Sog); u.cog = cogOf(msg.Cog);
        break;
      default:
        // Diğer tipler (ikili mesajlar, güvenlik mesajları...) haritada konum değiştirmez.
        if (extra.name) u.name = clean(extra.name);
        return Object.keys(u).length > 1 ? u : null;
    }
    if (extra.name && !u.name) u.nameHint = clean(extra.name);
    return u;
  }

  /*
   * Open Waters /v1/stream "event" çerçevesi -> güncelleme
   * { type:'event', time, source, mmsi, msg_type, lat, lon, message:{...}, synthesized }
   */
  function fromOpenWatersEvent(ev) {
    if (!ev || ev.type !== 'event') return null;
    var t = toMs(ev.time) || Date.now();
    var u = fromDecoded(ev.msg_type, ev.message, { mmsi: ev.mmsi, lat: ev.lat, lon: ev.lon, time: t });
    if (!u) return null;
    u.t = t;
    if (ev.source) u.source = String(ev.source);
    if (ev.synthesized) u.synthesized = true;
    return u;
  }

  /* aisstream.io / Open Waters v0 çerçevesi: {MessageType, Message:{<Type>:{...}}, MetaData:{...}} */
  function fromAisstreamFrame(f) {
    if (!f || !f.MessageType || !f.Message) return null;
    var md = f.MetaData || {};
    var t = toMs(md.time_utc) || Date.now();
    var u = fromDecoded(f.MessageType, f.Message[f.MessageType], {
      mmsi: md.MMSI, time: t, name: md.ShipName
    });
    if (!u) return null;
    u.t = t;
    u.source = 'aisstream';
    return u;
  }

  /* Open Waters GET /v1/vessels GeoJSON Feature -> güncelleme */
  function fromVesselFeature(f) {
    if (!f) return null;
    var p = f.properties || {};
    var mmsi = num(p.mmsi != null ? p.mmsi : f.id);
    if (!mmsi) return null;
    var u = { mmsi: mmsi };
    var g = f.geometry;
    if (g && g.type === 'Point' && g.coordinates) {
      var lon = num(g.coordinates[0]), lat = num(g.coordinates[1]);
      if (validLat(lat) && validLon(lon)) { u.lat = lat; u.lon = lon; }
    }
    var t = toMs(p.seen) || Date.now();
    u.t = t; if (u.lat != null) u.posTime = t;
    if (clean(p.name)) u.name = clean(p.name);
    if (p.type != null) {
      if (typeof p.type === 'number' || /^\d+$/.test(String(p.type))) u.type = +p.type;
      else u.typeText = String(p.type);
    }
    var s = sogOf(p.sog); if (s != null) u.sog = s;
    var c = cogOf(p.cog); if (c != null) u.cog = c;
    var h = hdgOf(p.heading != null ? p.heading : p.hdg); if (h != null) u.hdg = h;
    if (p.nav_status != null && /^\d+$/.test(String(p.nav_status))) u.nav = +p.nav_status;
    if (p.length) u.length = num(p.length);
    if (p.beam) u.beam = num(p.beam);
    if (p.class) u.cls = String(p.class).replace(/^class\s*/i, '').toUpperCase();
    if (p.kind && p.kind !== 'vessel') u.kind = String(p.kind);
    if (p.source) u.source = String(p.source);
    if (num(p.imo)) u.imo = num(p.imo);
    return u;
  }

  var MAX_TRAIL = 60;

  /* Depoya (Map mmsi -> vessel) güncellemeyi uygular; değişen gemi nesnesini döndürür. */
  function merge(store, u, now) {
    if (!u || !u.mmsi) return null;
    now = now || Date.now();
    var v = store.get(u.mmsi);
    if (!v) {
      v = { mmsi: u.mmsi, trail: [], firstSeen: now, kind: 'vessel' };
      store.set(u.mmsi, v);
    }
    var hadPos = v.lat != null;
    var newPos = u.lat != null && u.lon != null;
    // Eski zamanlı bir konum daha yeni olanın üstüne yazılmasın
    if (newPos && v.posTime && u.posTime && u.posTime < v.posTime) newPos = false;
    for (var k in u) {
      if (!Object.prototype.hasOwnProperty.call(u, k)) continue;
      if (k === 'lat' || k === 'lon' || k === 'posTime' || k === 'mmsi') continue;
      if (u[k] === null || u[k] === undefined) continue;
      if (k === 'nameHint') { if (!v.name) v.name = u[k]; continue; }
      v[k] = u[k];
    }
    if (newPos) {
      if (hadPos && (v.lat !== u.lat || v.lon !== u.lon)) {
        v.trail.push([v.lat, v.lon, v.posTime || v.t || now]);
        if (v.trail.length > MAX_TRAIL) v.trail.shift();
      }
      v.lat = u.lat; v.lon = u.lon; v.posTime = u.posTime || u.t || now;
      // Konum raporunda gelmeyen alanlar eski kalmasın
      if (u.sog === null) v.sog = null;
      if (u.cog === null) v.cog = null;
      if (u.hdg === null) v.hdg = null;
    }
    v.t = Math.max(v.t || 0, u.t || now);
    v.lastRx = now;
    var cat = v.type != null ? typeCategory(v.type) : (categoryFromText(v.typeText) || 'other');
    v.cat = cat;
    return v;
  }

  /* Tarayıcıya / API'ye gönderilecek sade biçim (iz kısaltılmış) */
  function publicView(v, trailLen) {
    var o = {};
    for (var k in v) if (k !== 'trail') o[k] = v[k];
    o.trail = trailLen === 0 ? [] : v.trail.slice(-(trailLen || 20));
    return o;
  }

  return {
    REGION: REGION, inRegion: inRegion, CATEGORIES: CATEGORIES,
    typeLabel: typeLabel, typeCategory: typeCategory, categoryFromText: categoryFromText,
    navLabel: navLabel, isStationaryStatus: isStationaryStatus, flagOf: flagOf,
    fromDecoded: fromDecoded, fromOpenWatersEvent: fromOpenWatersEvent,
    fromAisstreamFrame: fromAisstreamFrame, fromVesselFeature: fromVesselFeature,
    merge: merge, publicView: publicView, toMs: toMs
  };
});
