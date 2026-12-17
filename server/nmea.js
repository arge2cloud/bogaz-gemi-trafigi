'use strict';
/*
 * Kendi AIS alıcınız (ör. RTL-SDR + AIS-catcher) için NMEA 0183 !AIVDM/!AIVDO çözücü.
 * Desteklenen mesajlar: 1/2/3 (A sınıfı konum), 5 (A sınıfı statik), 18 (B sınıfı konum),
 * 19 (genişletilmiş B), 24 (B statik), 27 (uzun menzil), 21 (seyir yardımcısı), 4 (baz istasyonu).
 * Çıktı, ais-core.fromDecoded() ile aynı go-ais alan adlarını kullanan bir nesnedir,
 * böylece Open Waters verisiyle aynı yoldan işlenir.
 */

const SIXBIT = '@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_ !"#$%&\'()*+,-./0123456789:;<=>?';

function checksumOk(line) {
  const star = line.lastIndexOf('*');
  if (star < 0) return true; // sağlama yoksa kabul et
  const body = line.slice(1, star);
  let cs = 0;
  for (let i = 0; i < body.length; i++) cs ^= body.charCodeAt(i);
  return cs === parseInt(line.slice(star + 1, star + 3), 16);
}

function toBits(payload, fill) {
  const bits = [];
  for (let i = 0; i < payload.length; i++) {
    let v = payload.charCodeAt(i) - 48;
    if (v > 40) v -= 8;
    for (let b = 5; b >= 0; b--) bits.push((v >> b) & 1);
  }
  if (fill) bits.length = Math.max(0, bits.length - fill);
  return bits;
}

function U(bits, start, len) {
  let v = 0;
  for (let i = 0; i < len; i++) v = v * 2 + (bits[start + i] || 0);
  return v;
}
function I(bits, start, len) {
  const v = U(bits, start, len);
  return bits[start] ? v - Math.pow(2, len) : v;
}
function T(bits, start, len) {
  let s = '';
  for (let i = 0; i + 6 <= len; i += 6) s += SIXBIT[U(bits, start + i, 6)];
  return s.replace(/@.*$/, '').trim();
}
function dim(bits, s) {
  return { A: U(bits, s, 9), B: U(bits, s + 9, 9), C: U(bits, s + 18, 6), D: U(bits, s + 24, 6) };
}

function decodeBits(bits) {
  const id = U(bits, 0, 6);
  const mmsi = U(bits, 8, 30);
  const base = { MessageID: id, UserID: mmsi };
  switch (id) {
    case 1: case 2: case 3:
      if (bits.length < 137) return null;
      return {
        type: 'PositionReport',
        msg: Object.assign(base, {
          NavigationalStatus: U(bits, 38, 4),
          RateOfTurn: I(bits, 42, 8),
          Sog: U(bits, 50, 10) / 10,
          PositionAccuracy: !!U(bits, 60, 1),
          Longitude: I(bits, 61, 28) / 600000,
          Latitude: I(bits, 89, 27) / 600000,
          Cog: U(bits, 116, 12) / 10,
          TrueHeading: U(bits, 128, 9),
          Timestamp: U(bits, 137, 6)
        })
      };
    case 4:
      if (bits.length < 134) return null;
      return { type: 'BaseStationReport', msg: Object.assign(base, { Longitude: I(bits, 79, 28) / 600000, Latitude: I(bits, 107, 27) / 600000 }) };
    case 5:
      if (bits.length < 420) return null;
      return {
        type: 'ShipStaticData',
        msg: Object.assign(base, {
          AisVersion: U(bits, 38, 2),
          ImoNumber: U(bits, 40, 30),
          CallSign: T(bits, 70, 42),
          Name: T(bits, 112, 120),
          Type: U(bits, 232, 8),
          Dimension: dim(bits, 240),
          FixType: U(bits, 270, 4),
          Eta: { Month: U(bits, 274, 4), Day: U(bits, 278, 5), Hour: U(bits, 283, 5), Minute: U(bits, 288, 6) },
          MaximumStaticDraught: U(bits, 294, 8) / 10,
          Destination: T(bits, 302, 120)
        })
      };
    case 18:
      if (bits.length < 133) return null;
      return {
        type: 'StandardClassBPositionReport',
        msg: Object.assign(base, {
          Sog: U(bits, 46, 10) / 10,
          PositionAccuracy: !!U(bits, 56, 1),
          Longitude: I(bits, 57, 28) / 600000,
          Latitude: I(bits, 85, 27) / 600000,
          Cog: U(bits, 112, 12) / 10,
          TrueHeading: U(bits, 124, 9),
          Timestamp: U(bits, 133, 6)
        })
      };
    case 19:
      if (bits.length < 301) return null;
      return {
        type: 'ExtendedClassBPositionReport',
        msg: Object.assign(base, {
          Sog: U(bits, 46, 10) / 10,
          PositionAccuracy: !!U(bits, 56, 1),
          Longitude: I(bits, 57, 28) / 600000,
          Latitude: I(bits, 85, 27) / 600000,
          Cog: U(bits, 112, 12) / 10,
          TrueHeading: U(bits, 124, 9),
          Timestamp: U(bits, 133, 6),
          Name: T(bits, 143, 120),
          Type: U(bits, 263, 8),
          Dimension: dim(bits, 271)
        })
      };
    case 21:
      if (bits.length < 272) return null;
      return {
        type: 'AidsToNavigationReport',
        msg: Object.assign(base, {
          Type: U(bits, 38, 5),
          Name: T(bits, 43, 120),
          Longitude: I(bits, 164, 28) / 600000,
          Latitude: I(bits, 192, 27) / 600000
        })
      };
    case 24: {
      if (bits.length < 160) return null;
      const part = U(bits, 38, 2);
      if (part === 0) {
        return { type: 'StaticDataReport', msg: Object.assign(base, { PartNumber: false, ReportA: { Valid: true, Name: T(bits, 40, 120) }, ReportB: { Valid: false } }) };
      }
      if (bits.length < 162) return null;
      return {
        type: 'StaticDataReport',
        msg: Object.assign(base, {
          PartNumber: true, ReportA: { Valid: false },
          ReportB: { Valid: true, ShipType: U(bits, 40, 8), VendorIDName: T(bits, 48, 18), CallSign: T(bits, 90, 42), Dimension: dim(bits, 132) }
        })
      };
    }
    case 27:
      if (bits.length < 94) return null;
      return {
        type: 'LongRangeAisBroadcastMessage',
        msg: Object.assign(base, {
          PositionAccuracy: !!U(bits, 38, 1),
          NavigationalStatus: U(bits, 40, 4),
          Longitude: I(bits, 44, 18) / 600,
          Latitude: I(bits, 62, 17) / 600,
          Sog: U(bits, 79, 6),
          Cog: U(bits, 85, 9)
        })
      };
    default:
      return null;
  }
}

/** Çok parçalı cümleleri birleştiren durumlu çözücü. */
class NmeaDecoder {
  constructor() { this.parts = new Map(); }

  /** Bir satır alır; tamamlanmış bir mesaj varsa {type,msg} döndürür. */
  push(line) {
    line = String(line).trim();
    // Etiket bloğu (\s:...,c:...*hh\) varsa at
    if (line.startsWith('\\')) { const e = line.indexOf('\\', 1); if (e > 0) line = line.slice(e + 1); }
    const start = line.search(/[!$]..VD[MO],/);
    if (start < 0) return null;
    line = line.slice(start);
    if (!checksumOk(line)) return null;
    const f = line.split('*')[0].split(',');
    if (f.length < 7) return null;
    const total = +f[1], num = +f[2], seq = f[3], chan = f[4], payload = f[5], fill = +f[6] || 0;
    if (!total || !num) return null;
    if (total === 1) return decodeBits(toBits(payload, fill));
    const key = seq + '|' + chan + '|' + total;
    let p = this.parts.get(key);
    if (!p || num === 1) { p = { got: [], t: Date.now() }; this.parts.set(key, p); }
    p.got[num - 1] = { payload, fill };
    if (num !== total) { this._gc(); return null; }
    for (let i = 0; i < total; i++) if (!p.got[i]) { this.parts.delete(key); return null; }
    this.parts.delete(key);
    let payloadAll = '';
    for (let i = 0; i < total; i++) payloadAll += p.got[i].payload;
    return decodeBits(toBits(payloadAll, p.got[total - 1].fill));
  }

  _gc() {
    const now = Date.now();
    for (const [k, v] of this.parts) if (now - v.t > 10000) this.parts.delete(k);
  }
}

module.exports = { NmeaDecoder, decodeBits, toBits };
