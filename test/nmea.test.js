'use strict';
// pyais ile üretilmiş/çözülmüş vektörlerle server/nmea.js doğrulaması
const assert = require('assert');
const path = require('path');
const { NmeaDecoder } = require(path.join(__dirname, '..', 'server', 'nmea.js'));
const vectors = require('./vectors.json');
const near = (a, b, eps, what) => assert(Math.abs(a - b) <= eps, `${what}: ${a} != ${b}`);
let n = 0;
for (const v of vectors) {
  const d = new NmeaDecoder();
  let r = null;
  for (const s of v.nmea) r = d.push(s) || r;
  const e = v.expect;
  assert(r, 'çözülemedi: ' + v.nmea.join(' '));
  const m = r.msg;
  assert.strictEqual(m.UserID, e.mmsi, 'mmsi');
  switch (e.msg_type) {
    case 1: case 2: case 3:
      assert.strictEqual(r.type, 'PositionReport');
      assert.strictEqual(m.NavigationalStatus, e.status);
      near(m.Sog, e.speed, 0.05, 'sog'); near(m.Cog, e.course, 0.05, 'cog');
      near(m.Longitude, e.lon, 1e-5, 'lon'); near(m.Latitude, e.lat, 1e-5, 'lat');
      assert.strictEqual(m.TrueHeading, e.heading); break;
    case 5:
      assert.strictEqual(r.type, 'ShipStaticData');
      assert.strictEqual(m.ImoNumber, e.imo); assert.strictEqual(m.CallSign, e.callsign);
      assert.strictEqual(m.Name, e.shipname); assert.strictEqual(m.Type, e.ship_type);
      assert.deepStrictEqual(m.Dimension, { A: e.to_bow, B: e.to_stern, C: e.to_port, D: e.to_starboard });
      assert.deepStrictEqual(m.Eta, { Month: e.month, Day: e.day, Hour: e.hour, Minute: e.minute });
      near(m.MaximumStaticDraught, e.draught, 0.05, 'draught'); assert.strictEqual(m.Destination, e.destination); break;
    case 18:
      assert.strictEqual(r.type, 'StandardClassBPositionReport');
      near(m.Sog, e.speed, 0.05, 'sog'); near(m.Cog, e.course, 0.05, 'cog');
      near(m.Longitude, e.lon, 1e-5, 'lon'); near(m.Latitude, e.lat, 1e-5, 'lat'); assert.strictEqual(m.TrueHeading, e.heading); break;
    case 19:
      assert.strictEqual(r.type, 'ExtendedClassBPositionReport');
      near(m.Longitude, e.lon, 1e-5, 'lon'); near(m.Latitude, e.lat, 1e-5, 'lat');
      assert.strictEqual(m.Name, e.shipname); assert.strictEqual(m.Type, e.ship_type);
      assert.deepStrictEqual(m.Dimension, { A: e.to_bow, B: e.to_stern, C: e.to_port, D: e.to_starboard }); break;
    case 24:
      assert.strictEqual(r.type, 'StaticDataReport');
      if (e.partno === 0) assert.strictEqual(m.ReportA.Name, e.shipname);
      else {
        assert.strictEqual(m.ReportB.ShipType, e.ship_type); assert.strictEqual(m.ReportB.CallSign, e.callsign);
        assert.deepStrictEqual(m.ReportB.Dimension, { A: e.to_bow, B: e.to_stern, C: e.to_port, D: e.to_starboard });
      } break;
    case 27:
      assert.strictEqual(r.type, 'LongRangeAisBroadcastMessage');
      near(m.Longitude, e.lon, 1e-3, 'lon'); near(m.Latitude, e.lat, 1e-3, 'lat');
      assert.strictEqual(m.Sog, e.speed); assert.strictEqual(m.Cog, e.course); assert.strictEqual(m.NavigationalStatus, e.status); break;
    case 21:
      assert.strictEqual(r.type, 'AidsToNavigationReport');
      assert.strictEqual(m.Name, e.name); near(m.Longitude, e.lon, 1e-5, 'lon'); near(m.Latitude, e.lat, 1e-5, 'lat'); break;
    default: throw new Error('beklenmeyen tip ' + e.msg_type);
  }
  n++;
}
// bozuk sağlama reddedilmeli
assert.strictEqual(new NmeaDecoder().push('!AIVDM,1,1,,B,15M67FC000G?ufbE`FepT@3n00Sa,0*5D'), null);
console.log('nmea: ' + n + ' vektör geçti');
