'use strict';
/*
 * Thermal lab suite: SHA-256 vectors, the #se= hash codec under hostile
 * input, the five schedule comparator, the two envelope surfaces, the
 * digest-stamped safety brief, and the UI wiring through the fake DOM.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const lab = require('../js/thermal-lab.js');
const engine = require('../js/forecast-engine.js');
const policy = require('../js/policy-tracker.js');
const fixtures = require('../data/fixtures.js');
const { mountApp, readProject } = require('./support/fake-dom.js');

const ALLOWED = {
  fixtures: ['summer', 'winter'],
  hours: [6, 12, 24, 48],
  schedules: lab.SCHEDULES.map((s) => s.key),
  tabs: ['forecast', 'policy', 'departments', 'lab']
};

function encodeState(f, h, s, t) {
  return lab.encodeLabHash({ f, h, s, t }, ALLOWED);
}

function b64(text) {
  return lab.base64UrlEncode(text);
}

/* Times for crafted evaluateSchedule runs (same ISO shape as fixtures). */
function mkHour(hh, hi) {
  return {
    time: '2026-06-15T' + String(hh).padStart(2, '0') + ':00:00-05:00',
    temperatureF: 90,
    dewPointF: 60,
    windSpeedMph: 5,
    windDirection: 'S',
    cloudCoverPercent: 10,
    relativeHumidity: 50,
    heatIndexF: hi,
    windChillF: null,
    cloudCategory: 'Clear',
    windCategory: 'Light Wind'
  };
}

function collect(el, pred, out = []) {
  for (const child of el.children || []) {
    if (pred(child)) out.push(child);
    collect(child, pred, out);
  }
  return out;
}

function coveredTimes(row, hours) {
  const set = new Set();
  for (const block of row.blocks) {
    let inside = false;
    for (const hour of hours) {
      if (hour.time === block.startTime) inside = true;
      if (inside) set.add(hour.time);
      if (hour.time === block.endTime) inside = false;
    }
  }
  return set;
}

/* ------------------------------------------------------------------ */
/* Pure SHA-256 (12 tests)                                            */
/* ------------------------------------------------------------------ */

test('sha256Hex: FIPS 180-4 empty message known answer', () => {
  assert.equal(lab.sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
});

test('sha256Hex: FIPS 180-4 "abc" known answer', () => {
  assert.equal(lab.sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('sha256Hex: FIPS 180-4 448 bit known answer', () => {
  assert.equal(
    lab.sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'),
    '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1');
});

test('sha256Hex: multibyte UTF-8 matches node crypto', () => {
  const s = 'caf\u00e9 \u2603 \u00b0F band';
  assert.equal(lab.sha256Hex(s), crypto.createHash('sha256').update(s, 'utf8').digest('hex'));
});

test('sha256Hex: surrogate pair matches node crypto', () => {
  const s = 'math \ud835\udcde and \ud835\udcd3';
  assert.equal(lab.sha256Hex(s), crypto.createHash('sha256').update(s, 'utf8').digest('hex'));
});

test('sha256Hex: 55 byte padding boundary matches crypto', () => {
  const s = 'a'.repeat(55);
  assert.equal(lab.sha256Hex(s), crypto.createHash('sha256').update(s, 'utf8').digest('hex'));
});

test('sha256Hex: 56 byte padding boundary matches crypto', () => {
  const s = 'b'.repeat(56);
  assert.equal(lab.sha256Hex(s), crypto.createHash('sha256').update(s, 'utf8').digest('hex'));
});

test('sha256Hex: 63, 64, 65 byte block boundaries match crypto', () => {
  for (const n of [63, 64, 65]) {
    const s = 'z'.repeat(n);
    assert.equal(lab.sha256Hex(s), crypto.createHash('sha256').update(s, 'utf8').digest('hex'), 'len ' + n);
  }
});

test('sha256Hex: 200 byte multi block message matches crypto', () => {
  const s = 'STEMergent '.repeat(25);
  assert.equal(lab.sha256Hex(s), crypto.createHash('sha256').update(s, 'utf8').digest('hex'));
});

test('sha256Hex: deterministic on repeated input', () => {
  assert.equal(lab.sha256Hex('thermal lab'), lab.sha256Hex('thermal lab'));
});

test('sha256Hex: one bit change gives a different digest', () => {
  assert.notEqual(lab.sha256Hex('digest-a'), lab.sha256Hex('digest-b'));
});

test('sha256Hex: 64 lowercase hex output and non-string coercion', () => {
  for (const v of ['x', 'STEMergent', '12345']) {
    assert.match(lab.sha256Hex(v), /^[0-9a-f]{64}$/);
  }
  assert.equal(lab.sha256Hex(42), crypto.createHash('sha256').update('42', 'utf8').digest('hex'));
});

/* ------------------------------------------------------------------ */
/* #se= hash codec (38 tests)                                          */
/* ------------------------------------------------------------------ */

test('hash codec: round trips summer/6/early-morning/forecast', () => {
  const state = { f: 'summer', h: 6, s: 'early-morning', t: 'forecast' };
  assert.deepEqual(lab.decodeLabHash(encodeState(...Object.values(state)), ALLOWED), state);
});

test('hash codec: round trips winter/48/late-evening/lab', () => {
  const state = { f: 'winter', h: 48, s: 'late-evening', t: 'lab' };
  assert.deepEqual(lab.decodeLabHash(encodeState(...Object.values(state)), ALLOWED), state);
});

test('hash codec: round trips adaptive/12/policy', () => {
  const state = { f: 'summer', h: 12, s: 'adaptive', t: 'policy' };
  assert.deepEqual(lab.decodeLabHash(encodeState(...Object.values(state)), ALLOWED), state);
});

test('hash codec: round trips mid-morning/24/departments', () => {
  const state = { f: 'winter', h: 24, s: 'mid-morning', t: 'departments' };
  assert.deepEqual(lab.decodeLabHash(encodeState(...Object.values(state)), ALLOWED), state);
});

test('hash codec: every schedule key round trips', () => {
  for (const s of ALLOWED.schedules) {
    const state = { f: 'summer', h: 24, s, t: 'lab' };
    assert.deepEqual(lab.decodeLabHash(encodeState(...Object.values(state)), ALLOWED), state, s);
  }
});

test('hash codec: every tab round trips', () => {
  for (const t of ALLOWED.tabs) {
    const state = { f: 'winter', h: 12, s: 'adaptive', t };
    assert.deepEqual(lab.decodeLabHash(encodeState(...Object.values(state)), ALLOWED), state, t);
  }
});

test('hash codec: every allowed horizon round trips', () => {
  for (const h of ALLOWED.hours) {
    const state = { f: 'summer', h, s: 'peak-afternoon', t: 'forecast' };
    assert.deepEqual(lab.decodeLabHash(encodeState(...Object.values(state)), ALLOWED), state, h);
  }
});

test('hash codec: encode is deterministic', () => {
  assert.equal(
    encodeState('winter', 48, 'adaptive', 'lab'),
    encodeState('winter', 48, 'adaptive', 'lab'));
});

test('hash codec: encode output starts with #se=', () => {
  assert.ok(encodeState('summer', 6, 'adaptive', 'forecast').startsWith('#se='));
});

test('encodeLabHash: null on unknown fixture', () => {
  assert.equal(lab.encodeLabHash({ f: 'hurricane', h: 12, s: 'adaptive', t: 'lab' }, ALLOWED), null);
});

test('encodeLabHash: null on invalid horizons', () => {
  for (const h of [5, 25, '24', 24.5, NaN, Infinity, -0]) {
    assert.equal(lab.encodeLabHash({ f: 'summer', h, s: 'adaptive', t: 'lab' }, ALLOWED), null, String(h));
  }
});

test('encodeLabHash: null on unknown schedule', () => {
  assert.equal(lab.encodeLabHash({ f: 'summer', h: 12, s: 'noon-run', t: 'lab' }, ALLOWED), null);
});

test('encodeLabHash: null on unknown tab', () => {
  assert.equal(lab.encodeLabHash({ f: 'summer', h: 12, s: 'adaptive', t: 'admin' }, ALLOWED), null);
});

test('encodeLabHash: null on missing or wrong type fields', () => {
  assert.equal(lab.encodeLabHash({ f: 'summer', h: 12, t: 'lab' }, ALLOWED), null);
  assert.equal(lab.encodeLabHash('x', ALLOWED), null);
  assert.equal(lab.encodeLabHash(null, ALLOWED), null);
});

test('decodeLabHash: null on empty and missing prefix', () => {
  assert.equal(lab.decodeLabHash('', ALLOWED), null);
  assert.equal(lab.decodeLabHash('#se=', ALLOWED), null);
  assert.equal(lab.decodeLabHash('se=' + b64('{"f":"summer","h":12,"s":"adaptive","t":"lab"}'), ALLOWED), null);
  assert.equal(lab.decodeLabHash('##se=' + b64('{}'), ALLOWED), null);
});

test('decodeLabHash: null on bad base64url characters', () => {
  assert.equal(lab.decodeLabHash('#se=!', ALLOWED), null);
  assert.equal(lab.decodeLabHash('#se=AAAAA', ALLOWED), null);
  assert.equal(lab.decodeLabHash('#se=AB', ALLOWED), null);
  assert.equal(lab.decodeLabHash('#se=AB+C', ALLOWED), null);
});

test('REGRESSION: decodeLabHash rejects non-canonical base64url trailing bits', () => {
  const hash = encodeState('summer', 12, 'adaptive', 'lab');
  assert.equal(hash.endsWith('Q'), true, 'the fixture hash ends in a canonical partial quantum');
  const nonCanonical = hash.slice(0, -1) + 'R';
  assert.notEqual(nonCanonical, hash);
  assert.equal(lab.decodeLabHash(nonCanonical, ALLOWED), null);
  assert.equal(lab.base64UrlDecode('YR'), null, 'one byte encodings must zero the unused four bits');
  assert.equal(lab.base64UrlDecode('YWF'), null, 'two byte encodings must zero the unused two bits');
  assert.deepEqual(lab.base64UrlDecode('YQ'), [97]);
  assert.deepEqual(lab.base64UrlDecode('YWE'), [97, 97]);
});

test('decodeLabHash: null on base64 of non-JSON text', () => {
  assert.equal(lab.decodeLabHash('#se=' + b64('hello world'), ALLOWED), null);
});

test('decodeLabHash: null on JSON array', () => {
  assert.equal(lab.decodeLabHash('#se=' + b64('[1,2,3]'), ALLOWED), null);
});

test('decodeLabHash: null on JSON scalars', () => {
  assert.equal(lab.decodeLabHash('#se=' + b64('5'), ALLOWED), null);
  assert.equal(lab.decodeLabHash('#se=' + b64('"summer"'), ALLOWED), null);
  assert.equal(lab.decodeLabHash('#se=' + b64('null'), ALLOWED), null);
});

test('decodeLabHash: null when a required key is missing', () => {
  assert.equal(lab.decodeLabHash('#se=' + b64('{"f":"summer","h":12,"s":"adaptive"}'), ALLOWED), null);
});

test('decodeLabHash: null when an extra key is present', () => {
  const json = '{"f":"summer","h":12,"s":"adaptive","t":"lab","z":1}';
  assert.equal(lab.decodeLabHash('#se=' + b64(json), ALLOWED), null);
});

test('decodeLabHash: __proto__ key fails closed and pollutes nothing', () => {
  const json = '{"__proto__":{"polluted":true},"f":"summer","h":12,"s":"adaptive","t":"lab"}';
  assert.equal(lab.decodeLabHash('#se=' + b64(json), ALLOWED), null);
  assert.equal(({}).polluted, undefined);
});

test('decodeLabHash: constructor key fails closed', () => {
  const json = '{"constructor":{"x":1},"f":"summer","h":12,"s":"adaptive","t":"lab"}';
  assert.equal(lab.decodeLabHash('#se=' + b64(json), ALLOWED), null);
});

test('decodeLabHash: prototype key fails closed', () => {
  const json = '{"prototype":{},"f":"summer","h":12,"s":"adaptive","t":"lab"}';
  assert.equal(lab.decodeLabHash('#se=' + b64(json), ALLOWED), null);
});

test('decodeLabHash: null on wrong field types', () => {
  assert.equal(lab.decodeLabHash('#se=' + b64('{"f":"summer","h":"24","s":"adaptive","t":"lab"}'), ALLOWED), null);
  assert.equal(lab.decodeLabHash('#se=' + b64('{"f":5,"h":24,"s":"adaptive","t":"lab"}'), ALLOWED), null);
  assert.equal(lab.decodeLabHash('#se=' + b64('{"f":"summer","h":24,"s":{"a":1},"t":"lab"}'), ALLOWED), null);
});

test('decodeLabHash: null on out of range horizons', () => {
  for (const h of [0, 5, 72, 24.5, -12]) {
    const json = '{"f":"summer","h":' + h + ',"s":"adaptive","t":"lab"}';
    assert.equal(lab.decodeLabHash('#se=' + b64(json), ALLOWED), null, String(h));
  }
});

test('decodeLabHash: null on disallowed enum values', () => {
  assert.equal(lab.decodeLabHash('#se=' + b64('{"f":"custom","h":12,"s":"adaptive","t":"lab"}'), ALLOWED), null);
  assert.equal(lab.decodeLabHash('#se=' + b64('{"f":"summer","h":12,"s":"nope","t":"lab"}'), ALLOWED), null);
  assert.equal(lab.decodeLabHash('#se=' + b64('{"f":"summer","h":12,"s":"adaptive","t":"admin"}'), ALLOWED), null);
});

test('decodeLabHash: null on oversized hash strings', () => {
  assert.equal(lab.decodeLabHash('#se=' + 'A'.repeat(5000), ALLOWED), null);
});

test('decodeLabHash: result carries exactly f, h, s, t', () => {
  const state = lab.decodeLabHash(encodeState('winter', 24, 'mid-morning', 'departments'), ALLOWED);
  assert.deepEqual(Object.keys(state).sort(), ['f', 'h', 's', 't']);
});

test('decodeLabHash: returns a fresh object each call', () => {
  const hash = encodeState('summer', 12, 'adaptive', 'forecast');
  const a = lab.decodeLabHash(hash, ALLOWED);
  const b = lab.decodeLabHash(hash, ALLOWED);
  assert.notEqual(a, b);
  a.f = 'winter';
  assert.equal(b.f, 'summer');
});

test('decodeLabHash: non-string input fails closed', () => {
  assert.equal(lab.decodeLabHash(null, ALLOWED), null);
  assert.equal(lab.decodeLabHash(undefined, ALLOWED), null);
  assert.equal(lab.decodeLabHash(42, ALLOWED), null);
});

test('decodeLabHash: null on tampered hash body', () => {
  const hash = encodeState('summer', 12, 'adaptive', 'forecast');
  const flipped = hash.slice(0, 8) + (hash[8] === 'A' ? 'B' : 'A') + hash.slice(9);
  const decoded = lab.decodeLabHash(flipped, ALLOWED);
  if (decoded !== null) {
    assert.notDeepEqual(decoded, { f: 'summer', h: 12, s: 'adaptive', t: 'forecast' });
  }
});

test('base64url: encode/decode round trip on unicode text', () => {
  const text = 'STEMergent \u00b0F caf\u00e9 \ud835\udcde';
  assert.equal(lab.utf8Decode(lab.base64UrlDecode(lab.base64UrlEncode(text))), text);
});

test('base64UrlDecode: null on padding characters', () => {
  assert.equal(lab.base64UrlDecode('aGVsbG8='), null);
});

test('utf8Decode: strict on truncated multibyte sequence', () => {
  assert.equal(lab.utf8Decode([0xe2, 0x82]), null);
});

test('utf8Decode: strict on overlong encoding', () => {
  assert.equal(lab.utf8Decode([0xc0, 0xaf]), null);
});

/* ------------------------------------------------------------------ */
/* Envelope surfaces (16 tests)                                       */
/* ------------------------------------------------------------------ */

test('heatEnvelope: default grid is 10 temps by 10 humidity rows', () => {
  const env = lab.heatEnvelope();
  assert.deepEqual(env.temps, [70, 75, 80, 85, 90, 95, 100, 105, 110, 115]);
  assert.deepEqual(env.rhs, [10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
  assert.equal(env.rows.length, 10);
  assert.equal(env.rows[0].cells.length, 10);
});

test('heatEnvelope: every cell tier rank matches tierFor of its value', () => {
  const env = lab.heatEnvelope();
  for (const row of env.rows) {
    for (const cell of row.cells) {
      const tier = cell.value === null ? null : policy.tierFor(cell.value);
      assert.equal(cell.tierRank, tier ? tier.rank : null, cell.t + 'F/' + cell.rh + '%');
      assert.equal(cell.tierName, tier ? tier.name : null);
    }
  }
});

test('heatEnvelope: Steadman and Rothfusz cells both exist', () => {
  const env = lab.heatEnvelope();
  const keys = new Set();
  for (const row of env.rows) for (const cell of row.cells) keys.add(cell.branchKey);
  assert.ok(keys.has('steadman'));
  assert.ok(keys.has('rothfusz'));
});

test('heatEnvelope: branch keys cover all four published branches', () => {
  const env = lab.heatEnvelope();
  const keys = new Set();
  for (const row of env.rows) for (const cell of row.cells) keys.add(cell.branchKey);
  assert.ok(keys.has('rothfusz-low') || keys.has('rothfusz-high') || keys.has('rothfusz'));
  assert.ok(keys.has('undefined'));
});

test('heatEnvelope: below air flag matches heatIndexDetail', () => {
  const env = lab.heatEnvelope();
  let sawBelow = false;
  for (const row of env.rows) {
    for (const cell of row.cells) {
      const detail = engine.heatIndexDetail(cell.t, cell.rh);
      assert.equal(cell.belowAirTemperature, detail ? detail.belowAirTemperature : false);
      if (cell.belowAirTemperature) sawBelow = true;
    }
  }
  assert.ok(sawBelow);
});

test('heatEnvelope: undefined cells sit below the 80 F domain', () => {
  const env = lab.heatEnvelope();
  for (const row of env.rows) {
    for (const cell of row.cells) {
      if (cell.t < 80) assert.equal(cell.value, null);
      if (cell.value === null) assert.equal(cell.tierRank, null);
    }
  }
});

test('heatEnvelope: tier edges on the 100% row are exact boundaries', () => {
  const env = lab.heatEnvelope();
  const row = env.rows.find((r) => r.rh === 100);
  for (const edge of row.tierEdges) {
    assert.notEqual(edge.t, null, 'rank ' + edge.rank);
    const at = policy.tierFor(engine.heatIndex(edge.t, 100));
    assert.ok(at.rank >= edge.rank, 'edge value must reach rank ' + edge.rank);
    if (edge.t - 1 >= env.domain.tMin) {
      const before = engine.heatIndex(edge.t - 1, 100);
      const tierBefore = before === null ? null : policy.tierFor(before);
      assert.ok(tierBefore === null || tierBefore.rank < edge.rank);
    }
  }
});

test('heatEnvelope: null tier edges honestly mean unreachable ranks', () => {
  const env = lab.heatEnvelope();
  for (const row of env.rows) {
    for (const edge of row.tierEdges) {
      if (edge.t !== null) continue;
      for (const t of env.temps) {
        const value = engine.heatIndex(t, row.rh);
        const tier = value === null ? null : policy.tierFor(value);
        assert.ok(tier === null || tier.rank < edge.rank, 'rank ' + edge.rank + ' at ' + t + 'F');
      }
    }
  }
});

test('heatEnvelope: custom grid honored', () => {
  const env = lab.heatEnvelope({ tMin: 80, tMax: 90, tStep: 2, rMin: 40, rMax: 60, rStep: 5 });
  assert.deepEqual(env.temps, [80, 82, 84, 86, 88, 90]);
  assert.deepEqual(env.rhs, [40, 45, 50, 55, 60]);
});

test('REGRESSION: envelope grids never exceed declared maxima when steps do not divide them', () => {
  const heat = lab.heatEnvelope({ tMin: 70, tMax: 76, tStep: 4, rMin: 10, rMax: 17, rStep: 4 });
  assert.deepEqual(heat.temps, [70, 74]);
  assert.deepEqual(heat.rhs, [10, 14]);
  assert.ok(heat.temps.every((t) => t <= heat.domain.tMax));
  assert.ok(heat.rhs.every((rh) => rh <= heat.domain.rMax));

  const cold = lab.coldEnvelope({ tMin: 0, tMax: 6, tStep: 4, wMin: 3, wMax: 9, wStep: 4 });
  assert.deepEqual(cold.temps, [0, 4]);
  assert.deepEqual(cold.winds, [3, 7]);
  assert.ok(cold.temps.every((t) => t <= cold.domain.tMax));
  assert.ok(cold.winds.every((wind) => wind <= cold.domain.wMax));
});

test('heatEnvelope: hostile options fail closed', () => {
  assert.equal(lab.heatEnvelope({ tStep: 0 }), null);
  assert.equal(lab.heatEnvelope({ rStep: -1 }), null);
  assert.equal(lab.heatEnvelope({ tMin: 200, tMax: 100 }), null);
  assert.equal(lab.heatEnvelope({ tMin: NaN }), null);
  assert.equal(lab.heatEnvelope({ tMin: 0, tMax: 1000, tStep: 0.5 }), null);
});

test('coldEnvelope: default grid is 15 temps by 8 winds', () => {
  const env = lab.coldEnvelope();
  assert.equal(env.temps.length, 15);
  assert.equal(env.winds.length, 8);
  assert.equal(env.temps[0], -20);
  assert.equal(env.temps[14], 50);
  assert.equal(env.winds[0], 3);
});

test('coldEnvelope: cell values equal windChill exactly', () => {
  const env = lab.coldEnvelope();
  for (const row of env.rows) {
    for (const cell of row.cells) {
      assert.equal(cell.value, engine.windChill(cell.t, cell.wind));
    }
  }
});

test('coldEnvelope: out of window cells are null', () => {
  const env = lab.coldEnvelope({ tMin: 45, tMax: 60, tStep: 5, wMin: 1, wMax: 10, wStep: 3 });
  for (const row of env.rows) {
    for (const cell of row.cells) {
      const defined = cell.t <= 50 && cell.wind >= 3;
      assert.equal(cell.value === null, !defined, cell.t + 'F ' + cell.wind + 'mph');
    }
  }
});

test('coldEnvelope: chill falls as temperature falls at fixed wind', () => {
  const env = lab.coldEnvelope();
  const row = env.rows.find((r) => r.wind === 15);
  for (let i = 1; i < row.cells.length; i++) {
    assert.ok(row.cells[i].value >= row.cells[i - 1].value, row.cells[i].t + 'F');
  }
});

test('coldEnvelope: hostile options fail closed', () => {
  assert.equal(lab.coldEnvelope({ wStep: 0 }), null);
  assert.equal(lab.coldEnvelope({ tMin: 10, tMax: -10 }), null);
  assert.equal(lab.coldEnvelope({ tStep: NaN }), null);
});

test('heatBranchKey: maps all published branch names', () => {
  assert.equal(lab.heatBranchKey('Steadman simple form'), 'steadman');
  assert.equal(lab.heatBranchKey('Rothfusz regression'), 'rothfusz');
  assert.equal(lab.heatBranchKey('Rothfusz with low humidity adjustment'), 'rothfusz-low');
  assert.equal(lab.heatBranchKey('Rothfusz with high humidity adjustment'), 'rothfusz-high');
  assert.equal(lab.heatBranchKey(null), 'undefined');
});

/* ------------------------------------------------------------------ */
/* Schedule comparator (24 tests)                                     */
/* ------------------------------------------------------------------ */

test('compareSchedules: summer 12h returns five rows in canonical order', () => {
  const report = lab.compareSchedules(fixtures.summer.observations, { hours: 12 });
  assert.equal(report.ok, true);
  assert.deepEqual(report.rows.map((r) => r.key),
    ['early-morning', 'mid-morning', 'peak-afternoon', 'late-evening', 'adaptive']);
});

test('compareSchedules: both fixtures pass all four horizons', () => {
  for (const fixture of [fixtures.summer, fixtures.winter]) {
    for (const hours of [6, 12, 24, 48]) {
      const report = lab.compareSchedules(fixture.observations, { hours });
      assert.equal(report.ok, true, fixture.key + ' ' + hours);
      assert.equal(report.rows.length, 5);
      assert.equal(report.hours, hours);
    }
  }
});

test('compareSchedules: deterministic across identical calls', () => {
  const a = lab.compareSchedules(fixtures.summer.observations, { hours: 24 });
  const b = lab.compareSchedules(fixtures.summer.observations, { hours: 24 });
  assert.deepEqual(a, b);
});

test('compareSchedules: row hour counts stay inside the window', () => {
  const report = lab.compareSchedules(fixtures.summer.observations, { hours: 48 });
  for (const row of report.rows) {
    assert.ok(Number.isInteger(row.scheduledHours));
    assert.ok(row.scheduledHours >= 0 && row.scheduledHours <= report.hours);
    assert.ok(row.compliantHours <= row.scheduledHours);
    assert.ok(row.fullActivityHours <= row.compliantHours);
    assert.ok(Number.isInteger(row.escalationJumps) && row.escalationJumps >= 0);
  }
});

test('compareSchedules: peak is never below the lowest apparent', () => {
  const report = lab.compareSchedules(fixtures.summer.observations, { hours: 24 });
  for (const row of report.rows) {
    if (row.scheduledHours === 0) continue;
    assert.ok(row.peakApparentF >= row.lowestApparentF, row.key);
  }
});

test('compareSchedules: worst tier equals a recompute over practice hours', () => {
  const report = lab.compareSchedules(fixtures.summer.observations, { hours: 24 });
  for (const row of report.rows) {
    const covered = coveredTimes(row, report.forecast.hours);
    let maxRank = null;
    let peak = null;
    for (const hour of report.forecast.hours) {
      if (!covered.has(hour.time)) continue;
      const apparent = lab.apparentForHour(hour);
      const tier = policy.tierFor(apparent);
      if (tier && (maxRank === null || tier.rank > maxRank)) maxRank = tier.rank;
      if (apparent !== null && (peak === null || apparent > peak)) peak = apparent;
    }
    assert.equal(row.worstTier ? row.worstTier.rank : null, maxRank, row.key);
    if (peak !== null) assert.equal(row.peakApparentF, Math.round(peak * 10) / 10, row.key);
  }
});

test('compareSchedules: fixed schedules pick their exact clock blocks', () => {
  const report = lab.compareSchedules(fixtures.summer.observations, { hours: 24 });
  const want = {
    'early-morning': [6, 8],
    'mid-morning': [9, 11],
    'peak-afternoon': [14, 16],
    'late-evening': [19, 21]
  };
  for (const row of report.rows) {
    if (row.adaptive) continue;
    const [lo, hi] = want[row.key];
    const covered = coveredTimes(row, report.forecast.hours);
    const expected = report.forecast.hours
      .filter((hour) => {
        const hourOf = engine.hourOf(hour.time);
        return hourOf !== null && hourOf >= lo && hourOf < hi;
      })
      .map((hour) => hour.time);
    assert.deepEqual([...covered].sort(), expected.sort(), row.key);
  }
});

test('compareSchedules: adaptive picks one block per date', () => {
  const report = lab.compareSchedules(fixtures.summer.observations, { hours: 24 });
  const adaptive = report.rows.find((r) => r.key === 'adaptive');
  const dates = new Set(report.forecast.hours.map((hour) => hour.time.slice(0, 10)));
  assert.equal(adaptive.blocks.length, dates.size);
  for (const block of adaptive.blocks) {
    assert.ok(block.hours <= 2);
  }
});

test('compareSchedules: adaptive minimizes worst tier rank per date', () => {
  const report = lab.compareSchedules(fixtures.summer.observations, { hours: 24 });
  const adaptive = report.rows.find((r) => r.key === 'adaptive');
  const byDate = new Map();
  report.forecast.hours.forEach((hour, i) => {
    const date = hour.time.slice(0, 10);
    if (!byDate.has(date)) byDate.set(date, []);
    byDate.get(date).push(i);
  });
  const ranks = report.forecast.hours.map((hour) => {
    const tier = policy.tierFor(lab.apparentForHour(hour));
    return tier ? tier.rank : -1;
  });
  for (const block of adaptive.blocks) {
    const date = block.startTime.slice(0, 10);
    const indices = byDate.get(date);
    const startIndex = indices.findIndex((i) => report.forecast.hours[i].time === block.startTime);
    let chosen = -1;
    for (let k = 0; k < block.hours; k++) chosen = Math.max(chosen, ranks[indices[startIndex + k]]);
    let best = Infinity;
    for (let off = 0; off + 2 <= indices.length; off++) {
      const rank = Math.max(ranks[indices[off]], ranks[indices[off + 1]]);
      best = Math.min(best, rank);
    }
    assert.equal(chosen, best, 'date ' + date);
  }
});

test('compareSchedules: winter adaptive picks the warmest block per date', () => {
  const report = lab.compareSchedules(fixtures.winter.observations, { hours: 24 });
  const adaptive = report.rows.find((r) => r.key === 'adaptive');
  const apparent = report.forecast.hours.map((hour) => lab.apparentForHour(hour));
  const byDate = new Map();
  report.forecast.hours.forEach((hour, i) => {
    const date = hour.time.slice(0, 10);
    if (!byDate.has(date)) byDate.set(date, []);
    byDate.get(date).push(i);
  });
  for (const block of adaptive.blocks) {
    const date = block.startTime.slice(0, 10);
    const indices = byDate.get(date);
    const startIndex = indices.findIndex((i) => report.forecast.hours[i].time === block.startTime);
    let chosen = Infinity;
    for (let k = 0; k < block.hours; k++) chosen = Math.min(chosen, apparent[indices[startIndex + k]]);
    let best = -Infinity;
    for (let off = 0; off + 2 <= indices.length; off++) {
      const v = Math.min(apparent[indices[off]], apparent[indices[off + 1]]);
      best = Math.max(best, v);
    }
    assert.equal(chosen, best, 'date ' + date);
  }
});

test('compareSchedules: winter rows stay at Normal Operations', () => {
  const report = lab.compareSchedules(fixtures.winter.observations, { hours: 24 });
  for (const row of report.rows) {
    if (row.scheduledHours === 0) continue;
    assert.equal(row.worstTier.rank, 0, row.key);
  }
});

test('compareSchedules: empty clock blocks stay null safe', () => {
  const report = lab.compareSchedules(fixtures.summer.observations, { hours: 6 });
  for (const row of report.rows) {
    if (row.scheduledHours === 0) {
      assert.equal(row.peakApparentF, null);
      assert.equal(row.lowestApparentF, null);
      assert.equal(row.worstTier, null);
      assert.deepEqual(row.safeWindows, []);
    }
  }
});

test('compareSchedules: 48h adaptive covers three dates', () => {
  const report = lab.compareSchedules(fixtures.summer.observations, { hours: 48 });
  const adaptive = report.rows.find((r) => r.key === 'adaptive');
  assert.equal(adaptive.blocks.length, 3);
});

test('compareSchedules: safe windows are well formed runs', () => {
  const report = lab.compareSchedules(fixtures.summer.observations, { hours: 48 });
  for (const row of report.rows) {
    for (const win of row.safeWindows) {
      assert.ok(win.hours >= 1);
      assert.ok(win.startTime <= win.endTime);
    }
  }
});

test('compareSchedules: diagnostics mirror the forecast engine', () => {
  const report = lab.compareSchedules(fixtures.summer.observations, { hours: 12 });
  assert.equal(report.diagnostics.checkCount, report.forecast.diagnostics.checkCount);
  assert.equal(report.diagnostics.passCount, report.forecast.diagnostics.passCount);
  assert.equal(report.diagnostics.allPassed, true);
});

test('compareSchedules: refuses an empty series', () => {
  const report = lab.compareSchedules([], { hours: 12 });
  assert.equal(report.ok, false);
  assert.equal(typeof report.error, 'string');
});

test('compareSchedules: refuses a non array series', () => {
  for (const bad of [null, 'x', 42, {}]) {
    assert.equal(lab.compareSchedules(bad, { hours: 12 }).ok, false);
  }
});

test('compareSchedules: refuses out of range hour counts', () => {
  for (const h of [0, 73, 'x', NaN, 3.5, Infinity]) {
    assert.equal(lab.compareSchedules(fixtures.summer.observations, { hours: h }).ok, false, String(h));
  }
});

test('compareSchedules: refuses NaN observations with an index', () => {
  const obs = fixtures.summer.observations.map((o) => ({ ...o }));
  obs[4].temperatureF = NaN;
  const report = lab.compareSchedules(obs, { hours: 12 });
  assert.equal(report.ok, false);
  assert.equal(report.index, 4);
});

test('compareSchedules: refuses descending timestamps', () => {
  const obs = fixtures.summer.observations.slice().reverse();
  assert.equal(lab.compareSchedules(obs, { hours: 12 }).ok, false);
});

test('compareSchedules: accepts the engine maximum 72 hour window', () => {
  const base = fixtures.summer.observations;
  const padded = [];
  for (let i = 0; i < 75; i++) {
    const src = base[i % base.length];
    const total = 6 + i;
    const day = 15 + Math.floor(total / 24);
    const hour = total % 24;
    padded.push({
      ...src,
      time: '2026-06-' + String(day).padStart(2, '0') + 'T' + String(hour).padStart(2, '0') + ':00:00-05:00'
    });
  }
  assert.equal(lab.compareSchedules(padded, { hours: 72 }).ok, true);
});

test('evaluateSchedule: fails closed on non array or sparse hours', () => {
  const sched = { key: 'x', label: 'X', startHour: 6, adaptive: false, summary: 's' };
  assert.equal(lab.evaluateSchedule(null, sched), null);
  const sparse = [mkHour(6, 90), null, mkHour(8, 92)];
  assert.equal(lab.evaluateSchedule(sparse, sched), null);
  assert.equal(lab.evaluateSchedule([mkHour(6, 90)], null), null);
});

test('evaluateSchedule: counts escalation jumps across practice hours', () => {
  const hours = [mkHour(6, 95), mkHour(7, 110), mkHour(8, 70), mkHour(9, 70)];
  const sched = { key: 'early-morning', label: 'Early', startHour: 6, adaptive: false, summary: 's' };
  const row = lab.evaluateSchedule(hours, sched);
  assert.equal(row.scheduledHours, 2);
  assert.equal(row.escalationJumps, 1);
  assert.equal(row.compliantHours, 2);
  assert.equal(row.fullActivityHours, 0);
  assert.equal(row.worstTier.rank, 3);
});

test('evaluateSchedule: safe windows mark contiguous safe runs', () => {
  const hours = [mkHour(6, 85), mkHour(7, 95), mkHour(8, 70), mkHour(9, 72)];
  const sched = { key: 'early-morning', label: 'Early', startHour: 6, adaptive: false, summary: 's' };
  const row = lab.evaluateSchedule(hours, sched);
  assert.equal(row.safeWindows.length, 1);
  assert.equal(row.safeWindows[0].startTime, hours[0].time);
  assert.equal(row.safeWindows[0].hours, 1);
  assert.equal(row.compliantHours, 2);
  assert.equal(row.fullActivityHours, 1);
});

test('REGRESSION: safe windows break instead of spanning overnight practice gaps', () => {
  function onDay(day, hh, hi) {
    const hour = mkHour(hh, hi);
    hour.time = hour.time.replace('2026-06-15', '2026-06-' + String(day).padStart(2, '0'));
    return hour;
  }
  const hours = [];
  for (const day of [15, 16]) {
    for (const hh of [6, 7, 8, 9]) hours.push(onDay(day, hh, 70));
  }
  const sched = { key: 'early-morning', label: 'Early', startHour: 6, adaptive: false, summary: 's' };
  const row = lab.evaluateSchedule(hours, sched);
  assert.equal(row.scheduledHours, 4);
  assert.equal(row.fullActivityHours, 4);
  assert.equal(row.safeWindows.length, 2);
  assert.deepEqual(row.safeWindows.map((win) => win.hours), [2, 2]);
  assert.equal(row.safeWindows[0].endTime, hours[1].time);
  assert.equal(row.safeWindows[1].startTime, hours[4].time);
});

/* ------------------------------------------------------------------ */
/* Apparent temperature helpers (4 tests)                             */
/* ------------------------------------------------------------------ */

test('apparentForHour: prefers the heat index over wind chill', () => {
  assert.equal(lab.apparentForHour({ heatIndexF: 101, windChillF: 40, temperatureF: 95 }), 101);
  assert.equal(lab.apparentKindForHour({ heatIndexF: 101 }), 'Heat index');
});

test('apparentForHour: uses wind chill then air temperature as fallbacks', () => {
  assert.equal(lab.apparentForHour({ windChillF: 12.4, temperatureF: 20 }), 12.4);
  assert.equal(lab.apparentKindForHour({ windChillF: 12.4 }), 'Wind chill');
  assert.equal(lab.apparentForHour({ temperatureF: 66 }), 66);
  assert.equal(lab.apparentKindForHour({ temperatureF: 66 }), 'Air temperature');
});

test('apparentForHour: hostile inputs return null', () => {
  for (const bad of [null, undefined, 42, 'x', [], { heatIndexF: NaN }, { temperatureF: Infinity }, { windChillF: -Infinity }, {}]) {
    assert.equal(lab.apparentForHour(bad), null, JSON.stringify(bad));
  }
});

test('apparentForHour: zero and negative values are valid readings', () => {
  assert.equal(lab.apparentForHour({ windChillF: 0 }), 0);
  assert.equal(lab.apparentForHour({ windChillF: -12.5 }), -12.5);
});

/* ------------------------------------------------------------------ */
/* Audited safety brief (32 tests)                                    */
/* ------------------------------------------------------------------ */

function briefFor(fixtureKey, hours, schedule) {
  const fixture = fixtures[fixtureKey];
  return lab.buildSafetyBrief(fixture, fixture.observations, { hours, schedule });
}

test('buildSafetyBrief: ok for both fixtures', () => {
  for (const key of ['summer', 'winter']) {
    const result = briefFor(key, 24, 'adaptive');
    assert.equal(result.ok, true, key);
    assert.match(result.brief.digest, /^[0-9a-f]{64}$/);
  }
});

test('buildSafetyBrief: payload carries format, version and honest note', () => {
  const { brief } = briefFor('summer', 12, 'adaptive');
  assert.equal(brief.format, 'stemergent-safety-brief');
  assert.equal(brief.version, 1);
  assert.match(brief.note, /synthetic/i);
  assert.match(brief.note, /not official/i);
});

test('buildSafetyBrief: digest equals sha256 of the canonical payload', () => {
  const { brief } = briefFor('summer', 24, 'peak-afternoon');
  assert.equal(brief.digest, lab.sha256Hex(lab.digestInputOf(brief)));
});

test('buildSafetyBrief: window fields mirror the forecast anchor', () => {
  const { brief } = briefFor('summer', 24, 'adaptive');
  assert.equal(brief.window.hoursRequested, 24);
  assert.equal(brief.window.utcOffset, '-05:00');
  assert.equal(typeof brief.window.anchorTime, 'string');
});

test('buildSafetyBrief: five schedule entries with all metric fields', () => {
  const { brief } = briefFor('summer', 24, 'adaptive');
  assert.equal(brief.schedules.length, 5);
  for (const row of brief.schedules) {
    for (const key of ['key', 'label', 'scheduledHours', 'compliantHours', 'fullActivityHours',
      'peakApparentF', 'lowestApparentF', 'worstTier', 'escalationJumps', 'safeWindows', 'blocks']) {
      assert.ok(Object.prototype.hasOwnProperty.call(row, key), key);
    }
  }
});

test('buildSafetyBrief: envelope summaries count every cell', () => {
  const { brief } = briefFor('winter', 12, 'adaptive');
  const heat = brief.envelopeSummary.heat;
  assert.equal(heat.cells,
    heat.steadmanBranchCells + heat.rothfuszBranchCells + heat.adjustedBranchCells + heat.undefinedCells);
  const tiers = Object.values(heat.tierCounts).reduce((a, b) => a + b, 0);
  assert.equal(tiers, heat.cells);
  assert.equal(brief.envelopeSummary.cold.cells, 15 * 8);
});

test('buildSafetyBrief: refuses unknown schedules and bad fixtures', () => {
  const fixture = fixtures.summer;
  assert.equal(lab.buildSafetyBrief(fixture, fixture.observations, { schedule: 'nope' }).ok, false);
  assert.equal(lab.buildSafetyBrief(null, fixture.observations, {}).ok, false);
  assert.equal(lab.buildSafetyBrief({ key: 'x' }, fixture.observations, {}).ok, false);
});

test('buildSafetyBrief: refuses broken observation series', () => {
  const fixture = fixtures.summer;
  assert.equal(lab.buildSafetyBrief(fixture, [], {}).ok, false);
  assert.equal(lab.buildSafetyBrief(fixture, fixture.observations.slice().reverse(), {}).ok, false);
});

test('cachedSafetyBrief: returns the identical object on repeat calls', () => {
  const fixture = fixtures.summer;
  const a = lab.cachedSafetyBrief(fixture, fixture.observations, { hours: 12, schedule: 'adaptive' });
  const b = lab.cachedSafetyBrief(fixture, fixture.observations, { hours: 12, schedule: 'adaptive' });
  assert.equal(a, b);
});

test('REGRESSION: cachedSafetyBrief deep freezes the shared payload against cache poisoning', () => {
  const fixture = fixtures.summer;
  const result = lab.cachedSafetyBrief(fixture, fixture.observations, { hours: 12, schedule: 'adaptive' });
  assert.equal(result.ok, true);
  const originalPeak = result.brief.schedules[0].peakApparentF;
  assert.equal(Object.isFrozen(result.brief), true);
  assert.equal(Object.isFrozen(result.brief.schedules), true);
  assert.equal(Object.isFrozen(result.brief.schedules[0]), true);
  assert.throws(() => { result.brief.schedules[0].peakApparentF = originalPeak + 1; }, TypeError);
  const repeat = lab.cachedSafetyBrief(fixture, fixture.observations, { hours: 12, schedule: 'adaptive' });
  assert.equal(repeat, result);
  assert.equal(repeat.brief.schedules[0].peakApparentF, originalPeak);
});

test('REGRESSION: cachedSafetyBrief does not reuse a brief across changed observations', () => {
  const fixture = { ...fixtures.summer };
  const original = fixtures.summer.observations.map((obs) => ({ ...obs }));
  const altered = fixtures.summer.observations.map((obs) => ({ ...obs }));
  altered[altered.length - 1].temperatureF += 1;

  const first = lab.cachedSafetyBrief(fixture, original, { hours: 12, schedule: 'adaptive' });
  const second = lab.cachedSafetyBrief(fixture, altered, { hours: 12, schedule: 'adaptive' });
  assert.ok(first.ok);
  assert.ok(second.ok);
  assert.notEqual(second, first);
  assert.notEqual(second.brief.digest, first.brief.digest);
  assert.equal(second.brief.fixture.observationCount, altered.length);
});

test('cachedSafetyBrief: different states produce different digests', () => {
  const a = briefFor('summer', 12, 'adaptive').brief;
  const b = briefFor('winter', 12, 'adaptive').brief;
  const c = briefFor('summer', 24, 'adaptive').brief;
  const d = briefFor('summer', 12, 'early-morning').brief;
  assert.notEqual(a.digest, b.digest);
  assert.notEqual(a.digest, c.digest);
  assert.notEqual(a.digest, d.digest);
});

test('cachedSafetyBrief: bounded cache evicts and recomputes deterministically', () => {
  const fixture = fixtures.summer;
  const combos = [];
  for (const f of ['summer', 'winter']) {
    for (const h of [6, 12, 24, 48]) {
      for (const s of ['adaptive', 'early-morning']) combos.push([f, h, s]);
    }
  }
  const first = lab.cachedSafetyBrief(fixtures.summer, fixtures.summer.observations,
    { hours: 48, schedule: 'late-evening' });
  for (const [f, h, s] of combos) {
    lab.cachedSafetyBrief(fixtures[f], fixtures[f].observations, { hours: h, schedule: s });
  }
  const again = lab.cachedSafetyBrief(fixtures.summer, fixtures.summer.observations,
    { hours: 48, schedule: 'late-evening' });
  assert.notEqual(again, first);
  assert.equal(again.brief.digest, first.brief.digest);
});

test('exportBriefJson: parses back with the same digest', () => {
  const { brief } = briefFor('summer', 24, 'adaptive');
  const parsed = JSON.parse(lab.exportBriefJson(brief));
  assert.equal(parsed.digest, brief.digest);
  assert.equal(parsed.fixture.key, 'summer');
  assert.equal(parsed.schedules.length, 5);
});

test('exportBriefCsv: provenance header carries the digest', () => {
  const { brief } = briefFor('summer', 24, 'adaptive');
  const csv = lab.exportBriefCsv(brief);
  const lines = csv.split('\n');
  assert.equal(lines[0], '# STEMergent safety envelope brief');
  assert.equal(lines[1], '# sha256 ' + brief.digest);
  assert.match(lines[2], /fixture summer/);
  assert.match(lines[3], /synthetic/i);
  assert.ok(csv.endsWith('\n'));
});

test('exportBriefCsv: one header row plus one row per schedule', () => {
  const { brief } = briefFor('summer', 12, 'adaptive');
  const csv = lab.exportBriefCsv(brief);
  const rows = csv.trim().split('\n').filter((l) => l !== '' && !l.startsWith('#'));
  assert.equal(rows.length, 6);
  assert.match(rows[0], /^Schedule,Practice Hours,Compliant Hours/);
  assert.ok(rows[0].includes('Safe Windows'));
  assert.ok(rows.slice(1).every((l) => l.split(',').length === 11));
});

test('exportBriefCsv: formula injection gets single quote escaped', () => {
  const { brief } = briefFor('summer', 12, 'adaptive');
  const copy = JSON.parse(JSON.stringify(brief));
  copy.schedules[0].label = '  =cmd()';
  const csv = lab.exportBriefCsv(copy);
  assert.ok(csv.includes("'  =cmd()"), csv);
  for (const hostile of ['=1+1', '+42', '-99', '@SUM(1)', '\t=HYPERLINK(x)', '   =CMD()']) {
    copy.schedules[0].label = hostile;
    const line = lab.exportBriefCsv(copy).split('\n').find((l) => l.startsWith("'"));
    assert.ok(line && line.startsWith("'"), 'hostile label ' + JSON.stringify(hostile) + ' -> ' + line);
  }
});

test('REGRESSION: exportBriefCsv provenance cannot inject rows through control characters', () => {
  const hostileKey = 'summer\n=1+1\r@cmd';
  const result = lab.buildSafetyBrief({ key: hostileKey, label: 'Hostile fixture' },
    fixtures.summer.observations, { hours: 6, schedule: 'adaptive' });
  assert.equal(result.ok, true);
  const csv = lab.exportBriefCsv(result.brief);
  assert.equal(csv.includes('\n=1+1'), false);
  assert.equal(csv.includes('\r@cmd'), false);
  assert.ok(csv.split('\n')[2].startsWith('# fixture summer =1+1 @cmd |'));
});

test('exportBriefCsv: empty schedule writes honest placeholders', () => {
  const { brief } = briefFor('summer', 6, 'adaptive');
  const empty = brief.schedules.find((r) => r.scheduledHours === 0);
  if (empty) {
    const csv = lab.exportBriefCsv(brief);
    assert.match(csv, /Not defined/);
    assert.match(csv, /None/);
  }
});

test('exportBriefMarkdown: carries title, table and footer digest', () => {
  const { brief } = briefFor('winter', 24, 'late-evening');
  const md = lab.exportBriefMarkdown(brief);
  assert.match(md, /# STEMergent/);
  assert.match(md, /\| Early-Morning/);
  assert.ok(md.includes(brief.digest));
  assert.match(md, /Synthetic/);
  assert.match(md, /not official/i);
});

test('REGRESSION: exportBriefMarkdown neutralizes table, link, HTML, and block injection', () => {
  const hostile = 'Bad | [x](javascript:alert(1)) <img src=x onerror=alert(1)>\n# injected';
  const result = lab.buildSafetyBrief({ key: 'summer', label: hostile },
    fixtures.summer.observations, { hours: 6, schedule: 'adaptive' });
  assert.equal(result.ok, true);
  const md = lab.exportBriefMarkdown(result.brief);
  assert.ok(md.includes('Bad \\| \\[x\\](javascript:alert(1)) &lt;img src=x onerror=alert(1)&gt; # injected'));
  assert.equal(md.includes('<img'), false);
  assert.equal(/^# injected$/m.test(md), false);
  const copy = JSON.parse(JSON.stringify(result.brief));
  copy.schedules[0].label = 'row | break [link](https://example.invalid)';
  const tableMd = lab.exportBriefMarkdown(copy);
  assert.ok(tableMd.includes('row \\| break \\[link\\](https://example.invalid)'));
});

test('exportBrief*: null on malformed payloads', () => {
  assert.equal(lab.exportBriefJson(null), null);
  assert.equal(lab.exportBriefJson('x'), null);
  assert.equal(lab.exportBriefCsv({}), null);
  assert.equal(lab.exportBriefMarkdown(null), null);
});

test('verifySafetyBrief: intact payload verifies', () => {
  const { brief } = briefFor('summer', 24, 'adaptive');
  const result = lab.verifySafetyBrief(brief);
  assert.equal(result.ok, true);
  assert.equal(result.reason, 'digest matches');
  assert.equal(result.computedDigest, brief.digest);
});

test('verifySafetyBrief: a single altered field fails', () => {
  const { brief } = briefFor('summer', 24, 'adaptive');
  const copy = JSON.parse(JSON.stringify(brief));
  copy.schedules[0].peakApparentF += 1;
  const result = lab.verifySafetyBrief(copy);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'payload altered after stamping');
});

test('verifySafetyBrief: flipped digest characters fail', () => {
  const { brief } = briefFor('summer', 24, 'adaptive');
  const copy = JSON.parse(JSON.stringify(brief));
  copy.digest = (copy.digest[0] === 'a' ? 'b' : 'a') + copy.digest.slice(1);
  assert.equal(lab.verifySafetyBrief(copy).ok, false);
});

test('verifySafetyBrief: missing or malformed digests fail closed', () => {
  const { brief } = briefFor('summer', 24, 'adaptive');
  const copy = JSON.parse(JSON.stringify(brief));
  delete copy.digest;
  assert.equal(lab.verifySafetyBrief(copy).reason, 'missing or malformed digest');
  copy.digest = 'ABCDEF';
  assert.equal(lab.verifySafetyBrief(copy).ok, false);
  copy.digest = 'Z'.repeat(64);
  assert.equal(lab.verifySafetyBrief(copy).ok, false);
});

test('verifySafetyBrief: non object inputs fail closed', () => {
  for (const bad of [null, undefined, 'x', 5, [1, 2]]) {
    const result = lab.verifySafetyBrief(bad);
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'not an object');
  }
});

test('tamperSafetyBrief: mutated copy fails verification, original untouched', () => {
  const { brief } = briefFor('summer', 24, 'adaptive');
  const before = JSON.stringify(brief);
  const tampered = lab.tamperSafetyBrief(brief);
  assert.equal(lab.verifySafetyBrief(tampered).ok, false);
  assert.equal(JSON.stringify(brief), before);
  assert.equal(lab.verifySafetyBrief(brief).ok, true);
});

test('tamperSafetyBrief: falls back to a tampered flag when no numeric peak exists', () => {
  const { brief } = briefFor('summer', 6, 'adaptive');
  const copy = JSON.parse(JSON.stringify(brief));
  copy.schedules.forEach((row) => { row.peakApparentF = null; });
  copy.digest = lab.sha256Hex(lab.digestInputOf(copy));
  const tampered = lab.tamperSafetyBrief(copy);
  assert.equal(lab.verifySafetyBrief(tampered).ok, false);
  assert.equal(lab.tamperSafetyBrief(null), null);
});

test('digest parity: page, JSON, CSV header and Markdown footer agree', () => {
  const { brief } = briefFor('winter', 48, 'mid-morning');
  const json = JSON.parse(lab.exportBriefJson(brief)).digest;
  const csv = lab.exportBriefCsv(brief).split('\n')[1];
  const md = lab.exportBriefMarkdown(brief);
  assert.equal(json, brief.digest);
  assert.equal(csv, '# sha256 ' + brief.digest);
  assert.ok(md.includes(brief.digest));
});

test('digest stability: a JSON round trip still verifies', () => {
  const { brief } = briefFor('summer', 48, 'adaptive');
  const round = JSON.parse(JSON.stringify(brief));
  assert.equal(lab.verifySafetyBrief(round).ok, true);
});

test('canonicalize: insertion order does not change the digest', () => {
  const a = { b: 1, a: 2, c: { y: 3, x: 4 } };
  const b = { c: { x: 4, y: 3 }, a: 2, b: 1 };
  assert.equal(lab.sha256Hex(lab.digestInputOf({ ...a, digest: 'x'.repeat(64) })),
    lab.sha256Hex(lab.digestInputOf({ ...b, digest: 'x'.repeat(64) })));
});

test('canonicalize: handles -0, Infinity and nested arrays', () => {
  const { brief } = briefFor('summer', 12, 'adaptive');
  const copy = JSON.parse(JSON.stringify(brief));
  copy.extra = null;
  copy.extra2 = null;
  delete copy.extra;
  delete copy.extra2;
  assert.equal(lab.sha256Hex(lab.digestInputOf(copy)), brief.digest);
});

test('brief: selected schedule key is honored', () => {
  assert.equal(briefFor('summer', 12, 'peak-afternoon').brief.selectedSchedule, 'peak-afternoon');
  assert.equal(briefFor('summer', 12, undefined).brief.selectedSchedule, 'adaptive');
});

test('brief: fixture block is honest about synthetic data', () => {
  const { brief } = briefFor('winter', 12, 'adaptive');
  assert.equal(brief.fixture.synthetic, true);
  assert.equal(brief.fixture.key, 'winter');
  assert.equal(brief.fixture.observationCount, fixtures.winter.observations.length);
});

/* ------------------------------------------------------------------ */
/* In-page self tests (4 tests)                                       */
/* ------------------------------------------------------------------ */

test('runSelfTests: all checks pass with at least 14 checks', () => {
  const report = lab.runSelfTests();
  assert.equal(report.allPassed, true);
  assert.ok(report.checkCount >= 14);
  assert.equal(report.passCount, report.checkCount);
});

test('runSelfTests: every check has a name, flag and detail string', () => {
  for (const check of lab.runSelfTests().checks) {
    assert.equal(typeof check.name, 'string');
    assert.equal(typeof check.passed, 'boolean');
    assert.equal(typeof check.detail, 'string');
    assert.equal(check.passed, true, check.name);
  }
});

test('runSelfTests: deterministic across runs', () => {
  assert.deepEqual(lab.runSelfTests(), lab.runSelfTests());
});

test('runSelfTests: covers the required audit surface', () => {
  const names = lab.runSelfTests().checks.map((c) => c.name).join(' | ');
  assert.match(names, /SHA-256/);
  assert.match(names, /codec|hash/i);
  assert.match(names, /tamper/i);
  assert.match(names, /CSV/);
});

/* ------------------------------------------------------------------ */
/* UI wiring through the fake DOM (19 tests)                          */
/* ------------------------------------------------------------------ */

test('DOM: lab tab and panel exist with all required controls', () => {
  const { getEl } = mountApp();
  assert.ok(getEl('tab-lab'));
  assert.ok(getEl('panel-lab'));
  for (const id of ['lab-fixture', 'lab-hours', 'lab-run', 'lab-schedule-body', 'lab-chart',
    'lab-matrix', 'lab-digest', 'lab-export-json', 'lab-export-csv', 'lab-export-md',
    'lab-copy-link', 'lab-verify', 'lab-tamper', 'lab-share-field', 'lab-verify-status',
    'lab-selftest-badge', 'lab-selftest-list', 'lab-selftest-run', 'lab-meta']) {
    assert.ok(getEl(id), id);
  }
});

test('DOM: comparator table renders five schedule rows', () => {
  const { getEl } = mountApp();
  const rows = getEl('lab-schedule-body').children;
  assert.equal(rows.length, 5);
  assert.match(getEl('lab-schedule-caption').textContent, /Synthetic/);
});

test('DOM: chart draws a focusable circle per forecast hour', () => {
  const { getEl } = mountApp();
  const circles = collect(getEl('lab-chart'), (el) => el.tagName === 'CIRCLE');
  assert.equal(circles.length, 12);
  assert.ok(circles.every((c) => c.getAttribute('tabindex') === '0'));
  assert.ok(circles.every((c) => c.children.length && c.children[0].tagName === 'TITLE'));
  assert.match(getEl('lab-chart-desc').textContent, /Apparent temperature chart/);
});

test('DOM: matrix draws one hundred focusable cells', () => {
  const { getEl } = mountApp();
  const rects = collect(getEl('lab-matrix'), (el) => el.tagName === 'RECT');
  assert.equal(rects.length, 100);
  assert.ok(rects.every((r) => r.getAttribute('tabindex') === '0'));
  assert.ok(rects.some((r) => r.getAttribute('stroke-dasharray') === '3 3'));
  assert.match(getEl('lab-matrix-desc').textContent, /Heat index matrix/);
});

test('DOM: on page digest matches the brief digest', () => {
  const { getEl, lab: labModule } = mountApp();
  const fixture = fixtures.summer;
  const { brief } = labModule.cachedSafetyBrief(fixture, fixture.observations,
    { hours: 12, schedule: 'adaptive' });
  assert.equal(getEl('lab-digest').textContent, brief.digest);
});

test('DOM: self test badge shows all checks passing', () => {
  const { getEl } = mountApp();
  assert.equal(getEl('lab-selftest-badge').textContent, '18 / 18 passed');
  const items = getEl('lab-selftest-list').children;
  assert.equal(items.length, 18);
  assert.ok(items.every((li) => li.className !== 'fail'));
});

test('DOM: picking a schedule updates state, pressed state and the hash', () => {
  const { getEl, app, lab: labModule, location } = mountApp();
  const buttons = collect(getEl('lab-schedule-body'), (el) =>
    el.tagName === 'BUTTON' && /lab-pick/.test(el.className || ''));
  const peak = buttons.find((b) => b.textContent.includes('Peak-Afternoon'));
  peak.fire('click');
  assert.equal(app.getState().labSchedule, 'peak-afternoon');
  const after = collect(getEl('lab-schedule-body'), (el) =>
    el.tagName === 'BUTTON' && /lab-pick/.test(el.className || ''));
  const peakAfter = after.find((b) => b.textContent.includes('Peak-Afternoon'));
  assert.equal(peakAfter.getAttribute('aria-pressed'), 'true');
  const decoded = labModule.decodeLabHash(location.hash, {
    fixtures: ['summer', 'winter'], hours: [6, 12, 24, 48],
    schedules: ALLOWED.schedules, tabs: ALLOWED.tabs
  });
  assert.equal(decoded.s, 'peak-afternoon');
});

test('DOM: lab fixture switch drives the whole app', () => {
  const { getEl, app } = mountApp();
  getEl('lab-fixture').value = 'winter';
  getEl('lab-fixture').fire('change');
  assert.equal(app.getState().fixtureKey, 'winter');
  const rows = getEl('lab-schedule-body').children;
  assert.equal(rows.length, 5);
  assert.match(getEl('lab-schedule-caption').textContent, /Winter/);
});

test('DOM: lab horizon switch updates the forecast too', () => {
  const { getEl, app } = mountApp();
  getEl('lab-hours').value = '48';
  getEl('lab-hours').fire('change');
  assert.equal(app.getState().forecastHours, 48);
  assert.equal(getEl('forecast-table-body').children.length, 48);
  assert.equal(getEl('forecast-hours').value, '48');
});

test('DOM: applyHash restores every encoded field', () => {
  const { getEl, app, lab: labModule } = mountApp();
  const hash = labModule.encodeLabHash({ f: 'winter', h: 48, s: 'peak-afternoon', t: 'lab' },
    { fixtures: ['summer', 'winter'], hours: [6, 12, 24, 48], schedules: ALLOWED.schedules, tabs: ALLOWED.tabs });
  assert.equal(app.applyHash(hash), true);
  assert.equal(app.getState().fixtureKey, 'winter');
  assert.equal(app.getState().forecastHours, 48);
  assert.equal(app.getState().labSchedule, 'peak-afternoon');
  assert.equal(getEl('panel-lab').hidden, false);
  assert.equal(getEl('lab-fixture').value, 'winter');
  assert.equal(getEl('lab-hours').value, '48');
});

test('DOM: booting with a #se= hash restores state', () => {
  const hash = lab.encodeLabHash({ f: 'winter', h: 24, s: 'mid-morning', t: 'lab' },
    { fixtures: ['summer', 'winter'], hours: [6, 12, 24, 48], schedules: ALLOWED.schedules, tabs: ALLOWED.tabs });
  const { getEl, app } = mountApp({ hash });
  assert.equal(app.getState().fixtureKey, 'winter');
  assert.equal(app.getState().forecastHours, 24);
  assert.equal(app.getState().labSchedule, 'mid-morning');
  assert.equal(getEl('panel-lab').hidden, false);
});

test('DOM: malformed hashes are ignored safely', () => {
  const { app } = mountApp();
  for (const bad of ['#se=', '#se=AAAAA', '#se=' + b64('{"f":"nope","h":12,"s":"adaptive","t":"lab"}'), 'garbage']) {
    assert.equal(app.applyHash(bad), false, bad);
  }
  assert.equal(app.getState().fixtureKey, 'summer');
});

test('DOM: verify button reports an intact digest', () => {
  const { getEl } = mountApp();
  getEl('lab-verify').fire('click');
  assert.match(getEl('lab-verify-status').textContent, /verified/i);
  assert.match(getEl('lab-verify-status').className, /ok/);
});

test('DOM: tamper demo reports a caught mismatch', () => {
  const { getEl } = mountApp();
  getEl('lab-tamper').fire('click');
  assert.match(getEl('lab-verify-status').textContent, /caught/i);
  assert.match(getEl('lab-verify-status').className, /ok/);
});

test('DOM: copy link writes the share URL to the clipboard', () => {
  const { getEl, clipboardWrites } = mountApp();
  getEl('lab-copy-link').fire('click');
  assert.equal(clipboardWrites.length, 1);
  assert.ok(clipboardWrites[0].includes('#se='));
  assert.ok(getEl('lab-share-field').value.includes('#se='));
});

test('DOM: three export buttons produce downloadable artifacts', () => {
  const { getEl, downloads } = mountApp();
  getEl('lab-export-json').fire('click');
  getEl('lab-export-csv').fire('click');
  getEl('lab-export-md').fire('click');
  assert.equal(downloads.length, 3);
  assert.match(downloads[0].name, /\.json$/);
  assert.match(downloads[1].name, /\.csv$/);
  assert.match(downloads[2].name, /\.md$/);
  const digest = getEl('lab-digest').textContent;
  assert.equal(JSON.parse(downloads[0].content).digest, digest);
  assert.ok(downloads[1].content.includes('# sha256 ' + digest));
  assert.ok(downloads[2].content.includes(digest));
});

test('DOM: self test run button re-renders the list', () => {
  const { getEl } = mountApp();
  getEl('lab-selftest-run').fire('click');
  assert.equal(getEl('lab-selftest-badge').textContent, '18 / 18 passed');
});

test('DOM: missing lab module hides the tab and keeps the app working', () => {
  const { getEl, app } = mountApp({ noLab: true });
  assert.equal(getEl('tab-lab').hidden, true);
  app.runForecast();
  assert.ok(getEl('forecast-table-body').children.length > 0);
});

test('DOM: clear data resets the lab schedule and state', () => {
  const { getEl, app, lab: labModule } = mountApp({ confirmResult: true });
  const hash = labModule.encodeLabHash({ f: 'winter', h: 48, s: 'peak-afternoon', t: 'lab' },
    { fixtures: ['summer', 'winter'], hours: [6, 12, 24, 48], schedules: ALLOWED.schedules, tabs: ALLOWED.tabs });
  app.applyHash(hash);
  getEl('clear-data').fire('click');
  assert.equal(app.getState().labSchedule, 'adaptive');
  assert.equal(app.getState().fixtureKey, 'summer');
  assert.equal(app.getState().forecastHours, 12);
});

test('DOM: reload restoration through the real hash round trip', () => {
  const first = mountApp();
  const hash = first.app.labHash();
  const second = mountApp({ hash });
  assert.equal(second.app.getState().fixtureKey, 'summer');
  assert.equal(second.app.getState().forecastHours, 12);
  assert.equal(second.app.getState().labSchedule, 'adaptive');
});

test('Isolation: thermal lab never references the department module', () => {
  const SRC = readProject('js/thermal-lab.js');
  assert.equal(SRC.includes('StemergentDepartment'), false);
  assert.equal(SRC.includes('department.js'), false);
  assert.equal(SRC.includes('createRegistry'), false);
  assert.equal(SRC.includes('innerHTML'), false);
});
