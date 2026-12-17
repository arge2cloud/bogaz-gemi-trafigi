/*
 * demo.js — Canlı veri yokken kullanılan trafik simülasyonu.
 * Gemiler, OpenStreetMap kıyı verisine göre su içinde kalacak şekilde hesaplanmış
 * rotalar (region-data.js) üzerinde gerçek zamanlı hızla ilerler ve gerçek AIS
 * akışıyla aynı biçimde güncelleme üretir. MMSI'ler 999 ile başlar (gerçek bir
 * ülke koduna karşılık gelmez), kaynak alanı "demo"dur.
 */
(function (root) {
  'use strict';
  var KN = 0.514444; // 1 knot = m/s

  function meters(a, b) {
    var k = Math.cos((a[0] + b[0]) / 2 * Math.PI / 180);
    var dy = (b[0] - a[0]) * 111320, dx = (b[1] - a[1]) * 111320 * k;
    return Math.sqrt(dx * dx + dy * dy);
  }
  function bearing(a, b) {
    var k = Math.cos((a[0] + b[0]) / 2 * Math.PI / 180);
    var dy = b[0] - a[0], dx = (b[1] - a[1]) * k;
    return (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360;
  }
  function Path(pts, stops) {
    this.pts = pts; this.cum = [0];
    for (var i = 1; i < pts.length; i++) this.cum.push(this.cum[i - 1] + meters(pts[i - 1], pts[i]));
    this.len = this.cum[this.cum.length - 1];
    this.stopsAt = (stops || []).map(function (i) { return this.cum[i]; }, this);
  }
  Path.prototype.at = function (d) {
    d = Math.max(0, Math.min(this.len, d));
    var i = 1;
    while (i < this.cum.length - 1 && this.cum[i] < d) i++;
    var a = this.pts[i - 1], b = this.pts[i], seg = this.cum[i] - this.cum[i - 1] || 1, f = (d - this.cum[i - 1]) / seg;
    return { lat: a[0] + (b[0] - a[0]) * f, lon: a[1] + (b[1] - a[1]) * f, brg: bearing(a, b) };
  };
  function rev(p) { return p.slice().reverse(); }
  function join() {
    var out = [];
    for (var i = 0; i < arguments.length; i++) out = out.concat(arguments[i]);
    return out;
  }
  function rnd(a, b) { return a + Math.random() * (b - a); }
  function pickOne(arr) { return arr[Math.floor(Math.random() * arr.length)]; }

  var NAMES = {
    cargo: ['MAVI POYRAZ', 'ANKA STAR', 'EGE YOLCUSU', 'KUZEY RUZGARI', 'LEVANT TRADER', 'PONTUS BRIDGE', 'MARMARA PEARL', 'ASTRA NOVA', 'DORA K', 'SELENE', 'ATLAS GLORY', 'MERIDIAN SEA', 'IRIS BAY', 'TUNA HAN', 'BOREAS'],
    tanker: ['OCEAN HALO', 'PETRA SUN', 'BLUE ARCTURUS', 'NOVA SPIRIT', 'AURORA GAS', 'SIRIUS OIL', 'KALE TRADER'],
    north: ['NOVOROSSIYSK', 'CONSTANTA', 'VARNA', 'BATUMI', 'SAMSUN', 'TRABZON', 'BURGAS', 'POTI'],
    south: ['PIRAEUS', 'ALIAGA', 'MERSIN', 'GEMLIK', 'TEKIRDAG', 'ISKENDERUN', 'GENOA', 'ALEXANDRIA']
  };

  function DemoFeed(onUpdate, onRemove) {
    this.onUpdate = onUpdate; this.onRemove = onRemove || function () {};
    this.speed = 1; this.timer = null; this.ships = []; this.nextId = 1;
    this.last = 0;
  }

  DemoFeed.prototype.newMmsi = function () { return 999000000 + (this.nextId++); };

  DemoFeed.prototype.build = function () {
    var D = root.REGION_DATA, r = D.routes, self = this;
    var P = function (k) { return r[k].path; };
    var north = new Path(join(rev(P('marmara_dogu')), D.lanes.north));
    var south = new Path(join(rev(D.lanes.south), P('marmara_bati')));
    var usedNames = {};
    function uname(list) { var n, g = 0; do { n = pickOne(list); g++; } while (usedNames[n] && g < 30); usedNames[n] = 1; return n; }

    function transit(path, dir) {
      var tanker = Math.random() < 0.3;
      var type = tanker ? pickOne([80, 81, 82, 84]) : pickOne([70, 70, 71, 74, 79]);
      var len = Math.round(rnd(85, tanker ? 250 : 230));
      return {
        kind: 'transit', path: path, d: rnd(0, path.len), sog: rnd(8, 11.5), loop: true,
        stat: { name: uname(tanker ? NAMES.tanker : NAMES.cargo), type: type, length: len, beam: Math.round(len / 6.5),
          dest: pickOne(dir === 'n' ? NAMES.north : NAMES.south), callsign: 'D' + Math.floor(rnd(1000, 9999)), imo: 9000000 + Math.floor(rnd(100000, 899999)), draught: +(rnd(5, 13)).toFixed(1) },
        nav: 0, every: 6, cls: 'A'
      };
    }
    function shuttle(key, name, type, sog, dwell, every) {
      var p = new Path(P(key), r[key].stops);
      return { kind: 'shuttle', path: p, d: rnd(0, p.len), dir: Math.random() < 0.5 ? 1 : -1, sog: sog, dwell: dwell, wait: 0,
        stat: { name: name, type: type, length: type === 40 ? 35 : (type === 60 ? 70 : 28), beam: type === 60 ? 15 : 9, dest: '', callsign: 'D' + Math.floor(rnd(1000, 9999)) },
        nav: 0, every: every || 6, cls: 'A' };
    }
    function loop(key, name, type, sog, nav, every, cls) {
      var p = new Path(P(key));
      return { kind: 'loop', path: p, d: rnd(0, p.len), sog: sog, loop: true,
        stat: { name: name, type: type, length: type === 37 ? 14 : 18, beam: 4 }, nav: nav, every: every || 10, cls: cls || 'B' };
    }
    function anchored(key) {
      var tanker = Math.random() < 0.45, pt = r[key][0];
      var len = Math.round(rnd(110, 240));
      return { kind: 'anchor', lat: pt[0], lon: pt[1], hdg: rnd(0, 360), sog: 0.1, nav: 1, every: 60, cls: 'A',
        stat: { name: uname(tanker ? NAMES.tanker : NAMES.cargo), type: tanker ? 80 : 70, length: len, beam: Math.round(len / 6.5), dest: 'ISTANBUL ANCH', callsign: 'D' + Math.floor(rnd(1000, 9999)), imo: 9000000 + Math.floor(rnd(100000, 899999)), draught: +(rnd(6, 12)).toFixed(1) } };
    }

    var s = [];
    for (var i = 0; i < 7; i++) s.push(transit(north, 'n'));
    for (i = 0; i < 7; i++) s.push(transit(south, 's'));
    s.push(shuttle('kadikoy_eminonu', 'VAPUR KUMRU', 60, 11, 90));
    s.push(shuttle('kadikoy_eminonu', 'VAPUR MARTI', 60, 11, 90));
    s.push(shuttle('uskudar_besiktas', 'VAPUR KARABATAK', 60, 10, 75));
    s.push(shuttle('kabatas_adalar', 'VAPUR SAKA', 60, 13, 60));
    s.push(shuttle('bostanci_adalar', 'DENIZ OTOBUSU 7', 40, 24, 60, 3));
    s.push(shuttle('haliç_romorkor', 'CEKEN 3', 52, 7, 120, 6));
    s.push(loop('bebek_gezi', 'GUNBATIMI', 37, 6, 0, 10, 'B'));
    s.push(loop('adalar_balik', 'RIZK-I KISMET', 30, 3.5, 7, 15, 'B'));
    ['anchor1', 'anchor2', 'anchor3', 'anchor4', 'anchor5', 'anchor6', 'anchor7', 'anchor8', 'anchor9', 'anchor10'].forEach(function (k) { s.push(anchored(k)); });
    s.forEach(function (v) { v.mmsi = self.newMmsi(); v.lastPos = -1e9; v.lastStat = -1e9; });
    this.ships = s;
  };

  DemoFeed.prototype.pose = function (v) {
    if (v.kind === 'anchor') return { lat: v.lat, lon: v.lon, brg: v.hdg };
    var p = v.path.at(v.d);
    if (v.dir === -1) p.brg = (p.brg + 180) % 360;
    return p;
  };

  DemoFeed.prototype.step = function (dt, simNow) {
    var self = this;
    this.ships.forEach(function (v) {
      var moving = true;
      if (v.kind === 'anchor') {
        v.hdg = (v.hdg + rnd(-0.6, 0.6) * dt / 10 + 360) % 360; // demirde yavaşça salınma
        moving = false;
      } else if (v.kind === 'shuttle') {
        if (v.wait > 0) { v.wait -= dt; moving = false; }
        else {
          var before = v.d;
          v.d += v.dir * v.sog * KN * dt;
          // ara iskeleler
          for (var i = 0; i < v.path.stopsAt.length; i++) {
            var sd = v.path.stopsAt[i];
            if ((before < sd && v.d >= sd) || (before > sd && v.d <= sd)) { v.d = sd; v.wait = v.dwell; break; }
          }
          if (v.d >= v.path.len) { v.d = v.path.len; v.dir = -1; v.wait = v.dwell; }
          if (v.d <= 0) { v.d = 0; v.dir = 1; v.wait = v.dwell; }
        }
      } else {
        v.d += v.sog * KN * dt;
        if (v.d >= v.path.len) {
          if (v.kind === 'transit') {
            // bölgeden çıktı: yerine yeni bir gemi gelsin
            self.onRemove(v.mmsi);
            v.mmsi = self.newMmsi(); v.d = 0; v.lastStat = -1e9; v.lastPos = -1e9;
          } else v.d = 0;
        }
      }
      var stopped = !moving;
      var navNow = v.kind === 'shuttle' && stopped ? 5 : v.nav;
      if (simNow - v.lastStat > 300e3) {
        v.lastStat = simNow;
        var st = v.stat, u = { mmsi: v.mmsi, t: Date.now(), source: 'demo', name: st.name, type: st.type, length: st.length, beam: st.beam, cls: v.cls };
        if (st.dest) u.dest = st.dest; if (st.callsign) u.callsign = st.callsign; if (st.imo) u.imo = st.imo; if (st.draught) u.draught = st.draught;
        self.onUpdate(u);
      }
      var every = (stopped ? 30 : v.every) * 1000;
      if (simNow - v.lastPos >= every) {
        v.lastPos = simNow;
        var p = self.pose(v), now = Date.now();
        var sog = stopped ? (v.kind === 'anchor' ? +rnd(0, 0.2).toFixed(1) : 0) : +(v.sog + rnd(-0.3, 0.3)).toFixed(1);
        var cog = stopped ? null : +((p.brg + rnd(-1.5, 1.5) + 360) % 360).toFixed(1);
        var hdg = v.cls === 'B' && Math.random() < 0.5 ? null : Math.round((p.brg + rnd(-2, 2) + 360) % 360);
        self.onUpdate({ mmsi: v.mmsi, t: now, posTime: now, lat: +p.lat.toFixed(6), lon: +p.lon.toFixed(6), sog: sog, cog: cog, hdg: hdg, nav: navNow, cls: v.cls, source: 'demo' });
      }
    });
  };

  DemoFeed.prototype.start = function () {
    var self = this;
    if (!this.ships.length) this.build();
    this.simNow = 0; this.last = Date.now();
    this.step(0, 0);
    this.timer = setInterval(function () {
      var now = Date.now(), dtReal = Math.min(5, (now - self.last) / 1000);
      self.last = now;
      var dt = dtReal * self.speed;
      self.simNow += dt * 1000;
      self.step(dt, self.simNow);
    }, 1000);
  };
  DemoFeed.prototype.stop = function () { clearInterval(this.timer); this.timer = null; };
  DemoFeed.prototype.setSpeed = function (k) { this.speed = Math.max(1, +k || 1); };

  root.DemoFeed = DemoFeed;
  root.DemoGeo = { Path: Path, meters: meters, bearing: bearing };
})(typeof self !== 'undefined' ? self : this);
