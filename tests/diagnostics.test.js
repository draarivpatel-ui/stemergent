'use strict';

/*
 * Analytical verification tests. Beyond checking that diagnostics pass on
 * clean data, these tests corrupt individual fields and confirm that the
 * independent recompute checks actually fail. A diagnostic that always
 * passes is not a diagnostic.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../js/forecast-engine.js');
const policy = require('../js/policy-tracker.js');
const fixtures = require('../data/fixtures.js');

function summerForecast(hours = 12) {
  return engine.buildHourlyForecast(fixtures.summer.observations, { hours });
}

function names(report) {
  return report.checks.map((c) => c.name);
}

function failingNames(report) {
  return report.checks.filter((c) => !c.passed).map((c) => c.name);
}

test('hourly schedule verification rejects shifted or gapped times that still ascend', () => {
  const clean = summerForecast(6);
  for (const corrupt of [
    (hours) => hours.forEach((h) => { h.time = engine.shiftIsoHour(h.time, 24); }),
    (hours) => { hours.at(-1).time = engine.shiftIsoHour(hours.at(-1).time, 2); },
    (hours) => { hours[1].time = hours[1].time.replace(':00:00', ':30:00'); }
  ]) {
    const hours = structuredClone(clean.hours);
    corrupt(hours);
    assert.ok(hours.every((h, i) => Date.parse(h.time) > Date.parse(i ? hours[i - 1].time : clean.anchor.time)));
    const report = recomputeDiagnostics(clean, hours);
    assert.equal(report.allPassed, false);
    assert.deepEqual(failingNames(report), ['Forecast times match the hourly schedule']);
  }
});

test('hourly schedule verification uses UTC instants across offsets and calendar rollover', () => {
  for (const time of ['2026-12-31T23:45:30Z', '2026-12-31T23:45:30+05:45', '2026-12-31T23:45:30-06:00']) {
    const anchor = { ...fixtures.summer.observations.at(-1), time };
    const forecast = engine.buildHourlyForecast([anchor], { hours: 48 });
    assert.equal(forecast.diagnostics.allPassed, true);
    forecast.hours.forEach((h, i) => assert.equal(Date.parse(h.time), Date.parse(time) + (i + 1) * 3600000));
    assert.equal(recomputeDiagnostics(forecast, forecast.hours).allPassed, true);
  }
});

test('wind verification recomputes every rounded decay value above, at, and below the floor', () => {
  for (const windSpeedMph of [0, 3.5, 6, 11, 200]) {
    const anchor = { ...fixtures.summer.observations.at(-1), windSpeedMph };
    const forecast = engine.buildHourlyForecast([anchor], { hours: 72 });
    assert.equal(forecast.diagnostics.allPassed, true);
    forecast.hours.forEach((h, i) => {
      const expected = Math.round((engine.WIND_FLOOR_MPH
        + (windSpeedMph - engine.WIND_FLOOR_MPH) * engine.WIND_DECAY ** (i + 1)) * 10) / 10;
      assert.equal(h.windSpeedMph, expected);
    });
    assert.equal(recomputeDiagnostics(forecast, forecast.hours).allPassed, true);
  }
});

test('wind verification rejects a monotone plateau and corruption of the first forecast wind', () => {
  const clean = summerForecast(6);
  assert.equal(clean.hours[0].windSpeedMph, 10.6);
  assert.equal(clean.hours[1].windSpeedMph, 10.2);
  for (const corrupt of [
    (hours) => { hours[1].windSpeedMph = 10.6; },
    (hours) => { hours[0].windSpeedMph = clean.anchor.windSpeedMph; }
  ]) {
    const hours = structuredClone(clean.hours);
    corrupt(hours);
    assert.ok(hours.every((h, i) => i === 0 || h.windSpeedMph <= hours[i - 1].windSpeedMph));
    const report = recomputeDiagnostics(clean, hours);
    assert.equal(report.allPassed, false);
    assert.deepEqual(failingNames(report), ['Wind matches the published decay formula']);
  }
});

test('policy verification rejects unsupported decisions even on an already flagged danger record', () => {
  for (const decision of ['Unsupported decision', ' Moved Indoors ', '', null, undefined, {}]) {
    const tracker = policy.createTracker();
    const record = tracker.addDecision({
      date: '2026-06-01', activity: 'Practice', heatIndexF: 108, decision: 'Full Outdoor Activity'
    });
    assert.equal(record.compliance, 'Needs Review');
    assert.equal(tracker.verify().allPassed, true);
    const records = tracker.getDecisions();
    records[0].decision = decision;
    const report = tracker.verify(records);
    assert.equal(report.allPassed, false);
    assert.ok(failingNames(report).includes('Every compliance verdict recomputes'));
  }
});

/* --------------------------------------------------------------------------
   Published formula vectors, recomputed from the formula text
   -------------------------------------------------------------------------- */

test('NWS heat index worked example 96 F at 65 percent equals 121 after rounding', () => {
  const t = 96;
  const r = 65;
  const rothfusz = -42.379 + 2.04901523 * t + 10.14333127 * r
    - 0.22475541 * t * r - 0.00683783 * t * t - 0.05481717 * r * r
    + 0.00122874 * t * t * r + 0.00085282 * t * r * r
    - 0.00000199 * t * t * r * r;
  assert.equal(Math.round(rothfusz), 121);
  assert.equal(engine.heatIndex(t, r), Math.round(rothfusz));
});

test('NWS wind chill chart case 20 F at 20 mph equals 4.2 after one decimal rounding', () => {
  const t = 20;
  const v = Math.pow(20, 0.16);
  const wc = 35.74 + 0.6215 * t - 35.75 * v + 0.4275 * t * v;
  assert.equal(Math.round(wc * 10) / 10, 4.2);
  assert.equal(engine.windChill(t, 20), Math.round(wc * 10) / 10);
});

test('Magnus humidity recomputes to the documented reference values', () => {
  function magnus(tempF, dewF) {
    const c = (f) => (f - 32) * 5 / 9;
    const es = (x) => 6.112 * Math.exp((17.67 * x) / (x + 243.5));
    return 100 * es(c(dewF)) / es(c(tempF));
  }
  assert.ok(Math.abs(magnus(100, 75) - 45.1) < 1);
  assert.ok(Math.abs(magnus(80, 60) - 50.5) < 1);
  assert.ok(Math.abs(engine.relativeHumidity(100, 75) - magnus(100, 75)) < 1e-9);
  assert.ok(Math.abs(engine.relativeHumidity(80, 60) - magnus(80, 60)) < 1e-9);
  assert.equal(engine.relativeHumidity(70, 70), 100);
});

test('diurnal table has 24 entries and the forecast uses its published constants', () => {
  assert.equal(engine.DIURNAL_OFFSETS_F.length, 24);
  assert.equal(engine.DIURNAL_DAMPING, 0.85);
  assert.equal(engine.WIND_FLOOR_MPH, 6);
  assert.equal(engine.WIND_DECAY, 0.92);
  assert.equal(engine.MAX_FORECAST_HOURS, 72);
  const forecast = summerForecast(6);
  const anchor = forecast.anchor;
  const first = forecast.hours[0];
  const expected = Math.round(
    (engine.DIURNAL_OFFSETS_F[engine.hourOf(first.time)]
      - engine.DIURNAL_OFFSETS_F[engine.hourOf(anchor.time)]) * engine.DIURNAL_DAMPING * 10
  ) / 10;
  assert.ok(Math.abs((first.temperatureF - anchor.temperatureF) - expected) <= 0.1001);
});

/* --------------------------------------------------------------------------
   Forecast diagnostics on clean data
   -------------------------------------------------------------------------- */

test('clean summer and winter forecasts pass every diagnostic at every supported window', () => {
  for (const key of ['summer', 'winter']) {
    for (const hours of [1, 6, 12, 24, 48, 72]) {
      const forecast = engine.buildHourlyForecast(fixtures[key].observations, { hours });
      assert.ok(forecast, key + ' ' + hours);
      assert.equal(forecast.diagnostics.checkCount, 13);
      assert.equal(forecast.diagnostics.passCount, 13, key + ' ' + hours + ': '
        + JSON.stringify(failingNames(forecast.diagnostics)));
      assert.equal(forecast.diagnostics.allPassed, true);
      assert.equal(forecast.diagnostics.hoursRequested, hours);
      assert.equal(forecast.diagnostics.hoursProduced, hours);
      assert.equal(forecast.diagnostics.observationCount, 30);
    }
  }
});

test('diagnostics carry the anchor provenance and explicit clamp counts', () => {
  const summer = summerForecast(12).diagnostics;
  const winter = engine.buildHourlyForecast(fixtures.winter.observations, { hours: 12 }).diagnostics;
  assert.equal(summer.anchorUtcOffset, '-05:00');
  assert.equal(winter.anchorUtcOffset, '-06:00');
  assert.equal(summer.anchorTime, '2026-06-02T10:00:00-05:00');
  assert.equal(summer.anchorTemperatureF, 97);
  assert.equal(summer.anchorWindMph, 11);
  assert.equal(summer.humidityClampCount, 0);
  assert.equal(winter.humidityClampCount, 0);
  assert.equal(typeof summer.heatIndexBelowAirTemperatureCount, 'number');
  assert.deepEqual(names(summer), [
    'Hour count matches request',
    'Numeric fields stay within supported domains',
    'Forecast times match the hourly schedule',
    'Anchor UTC offset preserved',
    'First diurnal step matches offset table',
    'Humidity recomputes from published fields',
    'Heat index recomputes from published fields',
    'Wind chill recomputes from published fields',
    'Wind matches the published decay formula',
    'Sky cover persists from anchor',
    'Dew point and wind direction persist from anchor',
    'Category labels recompute from published fields',
    'Derived flags recompute from published fields'
  ]);
});

test('humidity saturation clamps are counted, not hidden', () => {
  const series = [{
    time: '2026-06-01T09:00:00-05:00', temperatureF: 90, dewPointF: 95,
    windSpeedMph: 8, windDirection: 'S', cloudCoverPercent: 20
  }];
  const forecast = engine.buildHourlyForecast(series, { hours: 12 });
  const clampedHours = forecast.hours.filter((h) => h.humidityClamped);
  assert.equal(forecast.diagnostics.humidityClampCount, clampedHours.length);
  assert.equal(forecast.diagnostics.humidityClampCount, 10);
  assert.ok(clampedHours.every((h) => h.relativeHumidity === 100));
  assert.ok(forecast.hours.every((h) => h.relativeHumidity <= 100));
  assert.equal(forecast.diagnostics.allPassed, true);
});

/* --------------------------------------------------------------------------
   Diagnostics detect corruption
   -------------------------------------------------------------------------- */

function recomputeDiagnostics(forecast, hours) {
  return engine.buildDiagnostics(hours, forecast.anchor, 30, hours.length);
}

test('each diagnostic check fails on targeted corruption, so passing means something', () => {
  const clean = summerForecast(6);
  assert.equal(recomputeDiagnostics(clean, clean.hours).allPassed, true);

  const cases = [
    ['Numeric fields stay within supported domains', (h) => { h[2].temperatureF = NaN; }],
    ['Forecast times match the hourly schedule', (h) => { h[3].time = h[1].time; }],
    ['Anchor UTC offset preserved', (h) => { h[0].time = h[0].time.replace(/-05:00$/, '-06:00'); }],
    ['First diurnal step matches offset table', (h) => { h[0].temperatureF += 5; }],
    ['Humidity recomputes from published fields', (h) => { h[1].relativeHumidity += 2; }],
    ['Wind chill recomputes from published fields', (h) => { h[1].windChillF = 999; }],
    ['Wind matches the published decay formula', (h) => { h[4].windSpeedMph = h[0].windSpeedMph + 5; }],
    ['Sky cover persists from anchor', (h) => { h[2].cloudCoverPercent += 5; }]
  ];
  for (const [expectedFailure, corrupt] of cases) {
    const hours = JSON.parse(JSON.stringify(clean.hours));
    corrupt(hours);
    const report = recomputeDiagnostics(clean, hours);
    assert.equal(report.allPassed, false, expectedFailure + ' must be detectable');
    assert.ok(failingNames(report).includes(expectedFailure),
      expectedFailure + ' should fail, got ' + JSON.stringify(failingNames(report)));
  }
});

test('a shifted heat index is caught by the heat index recompute check', () => {
  const clean = summerForecast(12);
  const hours = JSON.parse(JSON.stringify(clean.hours));
  const withHi = hours.findIndex((h) => h.heatIndexF !== null);
  assert.ok(withHi >= 0, 'summer must define a heat index somewhere');
  hours[withHi].heatIndexF += 1;
  const report = recomputeDiagnostics(clean, hours);
  assert.ok(failingNames(report).includes('Heat index recomputes from published fields'));
  assert.equal(report.allPassed, false);
});

test('an hour count mismatch is caught by the hour count check', () => {
  const clean = summerForecast(6);
  const report = engine.buildDiagnostics(clean.hours.slice(0, 4), clean.anchor, 30, 6);
  assert.ok(failingNames(report).includes('Hour count matches request'));
  assert.equal(report.allPassed, false);
});

test('buildDiagnostics tolerates an empty hour list without throwing', () => {
  const clean = summerForecast(6);
  const report = engine.buildDiagnostics([], clean.anchor, 30, 0);
  assert.equal(report.hoursProduced, 0);
  assert.equal(report.allPassed, true, 'an empty requested window has nothing to violate');
  assert.equal(report.checkCount, 13);
});

test('forecast requests reject computed temperature overflow at either supported domain edge', () => {
  for (const [temperatureF, time] of [[150, '2026-06-01T07:00:00Z'], [-100, '2026-06-01T00:00:00Z']]) {
    const observations = [{ time, temperatureF, dewPointF: 0, windSpeedMph: 8, cloudCoverPercent: 20 }];
    assert.equal(engine.validateObservations(observations).ok, true);
    const request = engine.explainForecastRequest(observations, { hours: 6 });
    assert.equal(request.ok, false);
    assert.equal(request.forecastHour, 1);
    assert.match(request.error, /temperature must stay from -100 to 150 F/);
    assert.equal(engine.buildHourlyForecast(observations, { hours: 6 }), null);
  }
});

test('admissible extreme anchors produce defined humidity and a clean domain verification', () => {
  for (const [temperatureF, time] of [[150, '2026-06-01T14:00:00Z'], [-100, '2026-06-01T05:00:00Z']]) {
    const forecast = engine.buildHourlyForecast([{ time, temperatureF, dewPointF: -120, windSpeedMph: 8, cloudCoverPercent: 20 }], { hours: 1 });
    assert.ok(forecast);
    assert.ok(Number.isFinite(forecast.hours[0].relativeHumidity));
    assert.equal(forecast.diagnostics.allPassed, true);
  }
  assert.equal(engine.heatIndex(150.1, 50), null);
  assert.equal(engine.windChill(-100.1, 10), null);
});

test('numeric domain verification catches missing fields, extreme temperatures, and non finite heat indexes', () => {
  const clean = summerForecast(6);
  for (const [field, value] of [
    ['temperatureF', null], ['dewPointF', null], ['windSpeedMph', null], ['cloudCoverPercent', null],
    ['relativeHumidity', null], ['temperatureF', 151], ['temperatureF', -101],
    ['heatIndexF', Infinity], ['heatIndexF', NaN], ['relativeHumidity', 101]
  ]) {
    const hours = structuredClone(clean.hours);
    hours[1][field] = value;
    const report = recomputeDiagnostics(clean, hours);
    assert.equal(report.allPassed, false, field);
    assert.ok(failingNames(report).includes('Numeric fields stay within supported domains'), field);
  }
});

test('humidity verification compares expected nullness rather than accepting an absent calculation', () => {
  const clean = summerForecast(6);
  const missing = structuredClone(clean.hours);
  missing[1].relativeHumidity = null;
  missing[1].heatIndexF = null;
  assert.ok(failingNames(recomputeDiagnostics(clean, missing)).includes('Humidity recomputes from published fields'));
  const invalid = structuredClone(clean.hours);
  invalid[1].temperatureF = 151;
  invalid[1].relativeHumidity = 0;
  assert.ok(failingNames(recomputeDiagnostics(clean, invalid)).includes('Humidity recomputes from published fields'));
  invalid[1].relativeHumidity = null;
  assert.equal(recomputeDiagnostics(clean, invalid).allPassed, false, 'null cannot disguise an invalid computed temperature');
});

test('heat index and wind chill verification require values exactly when their formulas are admissible', () => {
  for (const [fixtureKey, field, checkName] of [
    ['summer', 'heatIndexF', 'Heat index recomputes from published fields'],
    ['winter', 'windChillF', 'Wind chill recomputes from published fields']
  ]) {
    const clean = engine.buildHourlyForecast(fixtures[fixtureKey].observations, { hours: 6 });
    const missing = structuredClone(clean.hours);
    missing[1][field] = null;
    assert.ok(failingNames(recomputeDiagnostics(clean, missing)).includes(checkName));
    const otherField = field === 'heatIndexF' ? 'windChillF' : 'heatIndexF';
    const otherCheck = field === 'heatIndexF' ? 'Wind chill recomputes from published fields' : 'Heat index recomputes from published fields';
    const unexpected = structuredClone(clean.hours);
    unexpected[1][otherField] = 0;
    assert.ok(failingNames(recomputeDiagnostics(clean, unexpected)).includes(otherCheck));
  }
});

test('forecast determinism holds byte for byte across windows and fixtures', () => {
  for (const key of ['summer', 'winter']) {
    for (const hours of [6, 12, 48]) {
      const a = engine.buildHourlyForecast(fixtures[key].observations, { hours });
      const b = engine.buildHourlyForecast(fixtures[key].observations, { hours });
      assert.equal(JSON.stringify(a), JSON.stringify(b), key + ' ' + hours);
      assert.equal(engine.buildDiscussion(a).text, engine.buildDiscussion(b).text);
    }
  }
});

/* --------------------------------------------------------------------------
   Policy tracker verification detects corruption
   -------------------------------------------------------------------------- */

test('an empty season file verifies cleanly with zero decisions and six passing checks', () => {
  const tracker = policy.createTracker();
  const report = tracker.verify();
  assert.equal(report.checkCount, 6);
  assert.equal(report.passCount, 6);
  assert.equal(report.allPassed, true);
  assert.equal(report.decisionCount, 0);
  assert.deepEqual(names(report), [
    'Every record tier matches its reading',
    'Every compliance verdict recomputes',
    'Decision ids are unique',
    'Every date is a real calendar day',
    'Escalation history matches date ordered jumps',
    'Summary counts match records'
  ]);
});

test('a full season verifies cleanly and the summary is internally consistent', () => {
  const tracker = policy.createTracker();
  const entries = [
    ['2026-06-01', 84, 'Full Outdoor Activity'],
    ['2026-06-02', 95, 'Full Outdoor Activity'],
    ['2026-06-03', 108, 'Moved Indoors'],
    ['2026-06-04', 126, 'Canceled'],
    ['2026-06-05', 84, 'Moved Indoors']
  ];
  entries.forEach(([date, hi, decision]) => tracker.addDecision({
    date, activity: 'Practice', heatIndexF: hi, decision
  }));
  const report = tracker.verify();
  assert.equal(report.allPassed, true);
  assert.equal(report.decisionCount, 5);
  assert.equal(report.escalationCount, 3);
  const summary = tracker.getSummary();
  assert.equal(summary.decisionCount, 5);
  assert.equal(summary.flaggedCount, 1);
  assert.equal(summary.compliantCount, 4);
  assert.equal(summary.flaggedCount + summary.compliantCount, summary.decisionCount);
  assert.equal(summary.highestTier, 'Extreme Danger');
  assert.equal(summary.firstDate, '2026-06-01');
  assert.equal(summary.lastDate, '2026-06-05');
  assert.equal(Object.values(summary.tierCounts).reduce((a, b) => a + b, 0), 5);
});

test('corrupted tier ranks fail verification without throwing or controlling the highest tier', () => {
  for (const tierRank of [99, -1, 2.5, '3', null, undefined, {}, { toString: 'not callable' }, NaN, Infinity]) {
    const tracker = policy.createTracker();
    tracker.addDecision({ date: '2026-06-01', activity: 'Practice', heatIndexF: 108, decision: 'Moved Indoors' });
    const records = tracker.getDecisions();
    records[0].tierRank = tierRank;
    assert.doesNotThrow(() => {
      const report = tracker.verify(records);
      assert.equal(report.allPassed, false);
      assert.ok(failingNames(report).includes('Every record tier matches its reading'));
      assert.equal(tracker.getSummary().highestTier, 'Danger');
      assert.equal(JSON.parse(tracker.exportJson()).summary.highestTier, 'Danger');
    });
  }
});

test('summary highest tier ignores inadmissible readings while verification marks their records as failed', () => {
  for (const reading of [201, -81, null, {}, '108', NaN, Infinity]) {
    const tracker = policy.createTracker();
    tracker.addDecision({ date: '2026-06-01', activity: 'Early', heatIndexF: 84, decision: 'Moved Indoors' });
    tracker.addDecision({ date: '2026-06-02', activity: 'Later', heatIndexF: 126, decision: 'Canceled' });
    const records = tracker.getDecisions();
    records[1].heatIndexF = reading;
    records[1].tierRank = 99;
    assert.equal(tracker.verify(records).allPassed, false);
    assert.ok(failingNames(tracker.verify(records)).includes('Every record tier matches its reading'));
    const restored = policy.createTracker();
    restored.replaceDecisions(records);
    assert.equal(restored.getSummary().highestTier, 'Caution',
      'a corrupted record cannot reach or control the summary, reading=' + JSON.stringify(reading));
    assert.equal(restored.verify().allPassed, true);
  }
});

test('escalations record rank jumps in date order and de-escalations are excluded', () => {
  const tracker = policy.createTracker();
  tracker.addDecision({ date: '2026-06-04', activity: 'D', heatIndexF: 84, decision: 'Moved Indoors' });
  tracker.addDecision({ date: '2026-06-01', activity: 'A', heatIndexF: 84, decision: 'Moved Indoors' });
  tracker.addDecision({ date: '2026-06-03', activity: 'C', heatIndexF: 126, decision: 'Canceled' });
  tracker.addDecision({ date: '2026-06-02', activity: 'B', heatIndexF: 108, decision: 'Moved Indoors' });
  const escalations = tracker.getEscalations();
  assert.equal(escalations.length, 2);
  assert.deepEqual(escalations.map((e) => e.date), ['2026-06-02', '2026-06-03']);
  assert.equal(escalations[0].fromRank, 1);
  assert.equal(escalations[0].toRank, 3);
  assert.equal(escalations[1].toRank, 4);
  assert.ok(escalations.every((e) => e.toRank > e.fromRank));
  assert.equal(tracker.verify().allPassed, true);
});

test('the exported JSON carries limits and a verification friendly summary', () => {
  const tracker = policy.createTracker();
  tracker.addDecision({ date: '2026-06-01', activity: 'Practice', heatIndexF: 95, decision: 'Moved Indoors' });
  const parsed = JSON.parse(tracker.exportJson());
  assert.equal(parsed.limits.heatIndexMinF, -80);
  assert.equal(parsed.limits.heatIndexMaxF, 200);
  assert.equal(parsed.limits.decisions.length, 5);
  assert.equal(parsed.limits.tiers.length, 5);
  assert.match(parsed.note, /not official rule text/);
  assert.equal(parsed.summary.highestTier, 'Extreme Caution');
  assert.equal(parsed.decisions[0].reason, 'indoor or stopped activity');
  assert.equal(parsed.decisions[0].tierRank, 2);
});

test('CSV export header includes the rule reason column and every row has nine fields', () => {
  const tracker = policy.createTracker();
  tracker.addDecision({ date: '2026-06-01', activity: 'Practice, Split', heatIndexF: 95, decision: 'Moved Indoors', notes: 'A "quoted" note' });
  const lines = tracker.exportCsv().split('\n');
  assert.equal(lines.length, 2);
  assert.equal(lines[0], 'Date,Department,Activity,Heat Index F,Tier,Decision,Status,Reason,Notes');
  const fields = lines[1].match(/(?:"(?:[^"]|"")*"|[^,])*/g).filter((s) => s !== '');
  assert.equal(fields.length, 9);
  assert.match(lines[1], /"Practice, Split"/);
  assert.match(lines[1], /"A ""quoted"" note"/);
  assert.match(lines[1], /indoor or stopped activity/);
});
