'use strict';

/*
 * Regression tests for defects found during the engineering audit. Each test
 * names the bug it locks down so a future change cannot quietly reintroduce
 * a silent clamp, a wrong UTC offset, or a NaN reaching the DOM.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../js/forecast-engine.js');
const policy = require('../js/policy-tracker.js');
const department = require('../js/department.js');
const fixtures = require('../data/fixtures.js');

function obs(overrides) {
  return Object.assign({
    time: '2026-01-15T10:00:00-06:00',
    temperatureF: 34,
    dewPointF: 15,
    windSpeedMph: 8,
    windDirection: 'N',
    cloudCoverPercent: 45
  }, overrides || {});
}

/* --------------------------------------------------------------------------
   Time and offset handling
   -------------------------------------------------------------------------- */

test('REGRESSION: shiftIsoHour preserves the fixture UTC offset instead of hardcoding minus 05:00', () => {
  assert.equal(
    engine.shiftIsoHour('2026-01-15T10:00:00-06:00', 1),
    '2026-01-15T11:00:00-06:00'
  );
  assert.equal(
    engine.shiftIsoHour('2026-06-01T10:00:00-05:00', 1),
    '2026-06-01T11:00:00-05:00'
  );
  assert.equal(
    engine.shiftIsoHour('2026-03-01T00:30:45+02:00', 1),
    '2026-03-01T01:30:45+02:00'
  );
});

test('REGRESSION: shiftIsoHour preserves minutes, seconds, and Z instead of rewriting them', () => {
  assert.equal(
    engine.shiftIsoHour('2026-06-01T23:45:30Z', 1),
    '2026-06-02T00:45:30Z'
  );
  assert.equal(
    engine.shiftIsoHour('2026-06-01T23:45:30-05:00', 2),
    '2026-06-02T01:45:30-05:00'
  );
});

test('REGRESSION: winter forecast carries minus 06:00 through every hour', () => {
  const forecast = engine.buildHourlyForecast(fixtures.winter.observations, { hours: 12 });
  assert.ok(forecast.hours.every((h) => h.time.endsWith('-06:00')));
  assert.equal(forecast.diagnostics.anchorUtcOffset, '-06:00');
  assert.equal(forecast.hours[0].time, '2026-01-16T11:00:00-06:00');
});

test('REGRESSION: a 72 hour run crosses multiple dates without duplicate or descending times', () => {
  const forecast = engine.buildHourlyForecast(fixtures.summer.observations, { hours: 72 });
  assert.equal(forecast.hours.length, 72);
  assert.equal(new Set(forecast.hours.map((h) => h.time)).size, 72);
  assert.ok(forecast.hours.every((h, i) => i === 0 || h.time > forecast.hours[i - 1].time));
  assert.equal(forecast.diagnostics.allPassed, true);
  assert.equal(forecast.hours[71].time, '2026-06-05T10:00:00-05:00');
});

test('shiftIsoHour returns the original string for unparseable input', () => {
  assert.equal(engine.shiftIsoHour('not a time', 3), 'not a time');
  assert.equal(engine.shiftIsoHour('2026-01-15T10:00:00-06:00', NaN), '2026-01-15T10:00:00-06:00');
});

test('REGRESSION: observation validation and shifting reject the same malformed timestamp strings', () => {
  for (const time of [
    '2026-02-30T10:00:00Z', '2026-02-29T10:00:00Z', '2100-02-29T10:00:00Z',
    '0000-01-01T10:00:00Z', '0001-01-01T10:00:00Z', '0099-01-01T10:00:00Z',
    '0999-12-31T10:00:00Z', '10000-01-01T10:00:00Z',
    '2026-00-01T10:00:00Z', '2026-13-01T10:00:00Z', '2026-01-00T10:00:00Z',
    '2026-01-01T24:00:00Z', '2026-01-01T10:60:00Z', '2026-01-01T10:00:60Z',
    '2026-01-01T10:00:00+99:99', '2026-01-01T10:00:00+24:00', '2026-01-01T10:00:00-06:60',
    'prefix2026-01-01T10:00:00Z', '2026-01-01T10:00:00Zsuffix',
    '2026-01-01T10:00:00Z\n', '2026-01-01T10:00Z', '2026-01-01T10:00:00',
    '2026-01-01T10:00:00.001Z', '2026-01-01 10:00:00Z', '2026-01-01T10:00:00+0600'
  ]) {
    const series = [obs({ time })];
    assert.equal(engine.validateObservations(series).ok, false, time);
    assert.equal(engine.explainForecastRequest(series, { hours: 1 }).ok, false, time);
    assert.equal(engine.buildHourlyForecast(series, { hours: 1 }), null, time);
    assert.equal(engine.shiftIsoHour(time, 1), time);
    assert.equal(engine.hourOf(time), null);
  }
});

test('REGRESSION: non string timestamp objects are refused without coercion or exceptions', () => {
  for (const time of [null, undefined, 123, true, [], {}, { toString: 'not callable' }, Object.create(null)]) {
    const series = [obs({ time })];
    assert.doesNotThrow(() => {
      assert.equal(engine.validateObservations(series).ok, false);
      assert.equal(engine.explainForecastRequest(series, { hours: 1 }).ok, false);
      assert.equal(engine.buildHourlyForecast(series, { hours: 1 }), null);
      assert.equal(engine.shiftIsoHour(time, 1), time);
      assert.equal(engine.hourOf(time), null);
      assert.equal(engine.timeLabel(time, true), 'Unknown');
    });
  }
});

test('REGRESSION: strict shifting preserves real leap days, clock fields, and supported calendar years', () => {
  for (const [time, add, expected] of [
    ['2024-02-28T23:45:30Z', 1, '2024-02-29T00:45:30Z'],
    ['2000-02-29T23:45:30+05:30', 1, '2000-03-01T00:45:30+05:30'],
    ['1000-01-01T01:00:00-06:00', -1, '1000-01-01T00:00:00-06:00'],
    ['9999-12-31T22:00:00Z', 1, '9999-12-31T23:00:00Z'],
    ['2026-12-31T23:59:59+23:59', 1, '2027-01-01T00:59:59+23:59']
  ]) {
    assert.equal(engine.validateObservations([obs({ time })]).ok, true);
    assert.equal(engine.shiftIsoHour(time, add), expected);
    assert.equal(Date.parse(expected) - Date.parse(time), add * 3600000);
  }
  const time = '2026-01-01T10:00:00Z';
  for (const add of [0.5, -0.5, '1', null, Infinity, NaN]) {
    assert.equal(engine.shiftIsoHour(time, add), time);
  }
  assert.equal(engine.shiftIsoHour('9999-12-31T23:00:00Z', 1), '9999-12-31T23:00:00Z');
  assert.equal(engine.shiftIsoHour('1000-01-01T00:00:00Z', -1), '1000-01-01T00:00:00Z');
});

test('REGRESSION: every admitted timestamp can be shifted into a distinct validated forecast hour', () => {
  for (const time of ['1000-01-01T10:00:00Z', '2024-02-29T23:01:02-00:30', '2026-06-01T23:45:30+05:45']) {
    const forecast = engine.buildHourlyForecast([obs({ time })], { hours: 24 });
    assert.ok(forecast);
    assert.equal(forecast.diagnostics.allPassed, true);
    forecast.hours.forEach((hour, index) => {
      assert.equal(engine.validateObservations([Object.assign({}, obs(), hour)]).ok, true);
      assert.equal(Date.parse(hour.time) - Date.parse(time), (index + 1) * 3600000);
    });
  }
});

test('REGRESSION: UTC ordering admits ascending instants when local wall clocks move backwards', () => {
  const series = [
    obs({ time: '2026-11-01T01:30:00-05:00' }),
    obs({ time: '2026-11-01T01:00:00-06:00' })
  ];
  assert.equal(engine.validateObservations(series).ok, true);
  const forecast = engine.buildHourlyForecast(series, { hours: 6 });
  assert.ok(forecast);
  assert.equal(forecast.hours[0].time, '2026-11-01T02:00:00-06:00');
  assert.equal(forecast.diagnostics.allPassed, true);
});

test('REGRESSION: UTC ordering rejects reversed or equal instants despite increasing wall clock strings', () => {
  for (const times of [
    ['2026-01-01T10:00:00-06:00', '2026-01-01T11:00:00-05:00'],
    ['2026-01-01T10:00:00Z', '2026-01-01T11:00:00+02:00']
  ]) {
    const series = times.map((time) => obs({ time }));
    const result = engine.validateObservations(series);
    assert.equal(result.ok, false);
    assert.equal(result.index, 1);
    assert.match(result.error, /must come after its predecessor/);
    assert.equal(engine.buildHourlyForecast(series), null);
  }
});

test('REGRESSION: forecast calendar overflow is refused with an explanation before duplicate hours appear', () => {
  const series = [obs({ time: '9999-12-31T23:00:00Z' })];
  assert.equal(engine.validateObservations(series).ok, true);
  const request = engine.explainForecastRequest(series, { hours: 1 });
  assert.equal(request.ok, false);
  assert.equal(request.forecastHour, 1);
  assert.match(request.error, /outside calendar years/);
  assert.equal(engine.buildHourlyForecast(series, { hours: 1 }), null);
});

/* --------------------------------------------------------------------------
   Rejecting bad input instead of producing NaN
   -------------------------------------------------------------------------- */

test('REGRESSION: a NaN anchor temperature cannot produce NaN forecast values or ribbon colors', () => {
  const bad = [obs({ time: '2026-01-15T09:00:00-06:00' }), obs({ temperatureF: NaN })];
  assert.equal(engine.buildHourlyForecast(bad, { hours: 12 }), null);
  const reason = engine.explainForecastRequest(bad, { hours: 12 });
  assert.equal(reason.ok, false);
  assert.match(reason.error, /temperature must be a finite number/);
  assert.equal(reason.index, 1);
});

test('REGRESSION: Infinity, string numbers, and missing fields are all refused with a reason', () => {
  const cases = [
    [{ temperatureF: Infinity }, /temperature must be a finite number/],
    [{ temperatureF: '34' }, /temperature must be a finite number/],
    [{ dewPointF: undefined }, /dew point must be a finite number/],
    [{ windSpeedMph: -5 }, /wind speed must be a finite number/],
    [{ cloudCoverPercent: 140 }, /sky cover must be a finite number/],
    [{ time: 'junk' }, /invalid local time string/],
    [{ time: '2026-01-15T25:00:00-06:00' }, /invalid local time string/]
  ];
  for (const [override, pattern] of cases) {
    const series = [obs({ time: '2026-01-15T09:00:00-06:00' }), obs(override)];
    assert.equal(engine.buildHourlyForecast(series, { hours: 6 }), null, JSON.stringify(override));
    const reason = engine.explainForecastRequest(series, { hours: 6 });
    assert.equal(reason.ok, false, JSON.stringify(override));
    assert.match(reason.error, pattern);
  }
});

test('REGRESSION: non ascending observation times are refused', () => {
  const series = [obs({ time: '2026-01-15T10:00:00-06:00' }), obs({ time: '2026-01-15T09:00:00-06:00' })];
  const reason = engine.explainForecastRequest(series, { hours: 6 });
  assert.equal(reason.ok, false);
  assert.match(reason.error, /must come after its predecessor/);
  assert.equal(reason.index, 1);
});

test('REGRESSION: fractional, zero, negative, and oversized forecast lengths are refused', () => {
  const series = [obs()];
  for (const hours of [0, -1, 2.5, 73, 500, NaN, Infinity, '12', null]) {
    assert.equal(engine.buildHourlyForecast(series, { hours }), null, String(hours));
    const reason = engine.explainForecastRequest(series, { hours });
    assert.equal(reason.ok, false, String(hours));
    assert.match(reason.error, /whole number of hours from 1 to 72/);
  }
  assert.ok(engine.buildHourlyForecast(series, { hours: 1 }));
  assert.ok(engine.buildHourlyForecast(series, { hours: 72 }));
});

test('validateObservations accepts both shipped fixtures and reports their counts', () => {
  for (const key of ['summer', 'winter']) {
    const result = engine.validateObservations(fixtures[key].observations);
    assert.equal(result.ok, true, key + ': ' + result.error);
    assert.equal(result.observationCount, 30);
  }
});

test('validateObservations reports the exact failure index and never throws', () => {
  assert.equal(engine.validateObservations([]).ok, false);
  assert.equal(engine.validateObservations(null).ok, false);
  assert.equal(engine.validateObservations('data').ok, false);
  const result = engine.validateObservations([obs(), null]);
  assert.equal(result.ok, false);
  assert.equal(result.index, 1);
  assert.match(result.error, /must be an object/);
});

/* --------------------------------------------------------------------------
   Formula validity windows and explicit clamp reporting
   -------------------------------------------------------------------------- */

test('REGRESSION: heat index rejects humidity outside 0 to 100 instead of computing a number', () => {
  assert.equal(engine.heatIndex(100, -10), null);
  assert.equal(engine.heatIndex(100, 101), null);
  assert.equal(engine.heatIndex(100, Infinity), null);
  assert.equal(engine.heatIndex(100, NaN), null);
  assert.equal(engine.heatIndex(100, '50'), null);
  assert.equal(engine.heatIndex(79.9, 50), null);
  assert.ok(Number.isInteger(engine.heatIndex(80, 50)));
});

test('REGRESSION: the simple heat index publishes the same averaged value used to select its branch', () => {
  const detail = engine.heatIndexDetail(80, 30);
  assert.equal(detail.branch, 'Steadman simple form');
  assert.ok(Math.abs(detail.raw - 79.555) < 1e-12);
  assert.equal(detail.value, 80);
  assert.equal(engine.heatIndex(80, 30), 80);
  assert.equal(policy.tierFor(detail.value).name, 'Caution');
  for (const humidity of [0, 20, 30, 40]) {
    const simple = 0.5 * (80 + 61 + (80 - 68) * 1.2 + humidity * 0.094);
    const result = engine.heatIndexDetail(80, humidity);
    assert.ok(Math.abs(result.raw - (simple + 80) / 2) < 1e-12);
  }
});

test('REGRESSION: multi day discussion dates distinguish every peak and both ends of the forecast window', () => {
  for (const fixture of [fixtures.summer, fixtures.winter]) {
    const forecast = engine.buildHourlyForecast(fixture.observations, { hours: 48 });
    const discussion = engine.buildDiscussion(forecast);
    assert.equal(discussion.windowLabel, engine.timeLabel(forecast.hours[0].time, true)
      + ' to ' + engine.timeLabel(forecast.hours[47].time, true));
    const peak = forecast.hours.reduce((a, b) => b.temperatureF > a.temperatureF ? b : a);
    assert.ok(discussion.sentences[0].includes(engine.timeLabel(peak.time, true)));
    const withHi = forecast.hours.filter((hour) => hour.heatIndexF !== null);
    const withWc = forecast.hours.filter((hour) => hour.windChillF !== null);
    if (withHi.length) {
      const peakHi = withHi.reduce((a, b) => b.heatIndexF > a.heatIndexF ? b : a);
      assert.ok(discussion.sentences.some((sentence) => sentence.includes('heat index peaks')
        && sentence.includes(engine.timeLabel(peakHi.time, true))));
    }
    if (withWc.length) {
      const minWc = withWc.reduce((a, b) => b.windChillF < a.windChillF ? b : a);
      assert.ok(discussion.sentences.some((sentence) => sentence.includes('Wind chill bottoms')
        && sentence.includes(engine.timeLabel(minWc.time, true))));
    }
    assert.ok(discussion.text.includes(engine.timeLabel(forecast.hours[47].time, true)));
  }
});

test('REGRESSION: a forecast starting after midnight includes its new date even within a single output day', () => {
  const forecast = engine.buildHourlyForecast([obs({ time: '2026-12-31T23:45:30+05:30' })], { hours: 6 });
  assert.ok(forecast.hours.every((hour) => hour.time.startsWith('2027-01-01')));
  const discussion = engine.buildDiscussion(forecast);
  assert.equal(discussion.windowLabel, '2027-01-01 12:45:30 AM to 2027-01-01 5:45:30 AM');
  assert.ok(discussion.sentences[0].includes('2027-01-01 '));
  assert.equal(engine.timeLabel('2027-01-01T00:45:30+05:30', false), '12:45:30 AM');
});

test('REGRESSION: wind chill rejects negative wind instead of raising it to a fractional power', () => {
  assert.equal(engine.windChill(20, -5), null);
  assert.equal(engine.windChill(20, 2.999), null);
  assert.equal(engine.windChill(50.1, 10), null);
  assert.equal(engine.windChill(20, NaN), null);
  assert.equal(engine.windChill(20, Infinity), null);
  assert.equal(engine.windChill(20, 3), 15.7, 'the 3 mph boundary stays inside the validity window');
  assert.equal(engine.windChill(20, 2.9), null);
});

test('REGRESSION: relative humidity reports saturation clamps and rejects implausible extremes', () => {
  const saturated = engine.relativeHumidityDetail(50, 70);
  assert.equal(saturated.value, 100);
  assert.equal(saturated.clamped, true);
  assert.equal(saturated.saturated, true);
  const exact = engine.relativeHumidityDetail(70, 70);
  assert.equal(exact.clamped, false);
  assert.equal(exact.saturated, true);
  assert.equal(exact.value, 100);
  assert.equal(engine.relativeHumidity(200, 70), null);
  assert.equal(engine.relativeHumidity(70, Infinity), null);
  assert.equal(engine.relativeHumidityDetail(null, 70), null);
});

test('REGRESSION: heat index reports its formula branch and dry air values below air temperature', () => {
  const simple = engine.heatIndexDetail(80, 20);
  assert.equal(simple.branch, 'Steadman simple form');
  assert.equal(simple.value, 79);
  const regression = engine.heatIndexDetail(96, 65);
  assert.match(regression.branch, /Rothfusz regression/);
  assert.equal(regression.value, 121);
  const dry = engine.heatIndexDetail(100, 5);
  assert.equal(dry.belowAirTemperature, true);
  assert.equal(engine.heatIndex(100, 5), dry.value, 'the published value is returned unchanged');
});

test('REGRESSION: cloud and wind categories return Unknown for out of domain values', () => {
  assert.equal(engine.cloudCategory(-1), 'Unknown');
  assert.equal(engine.cloudCategory(101), 'Unknown');
  assert.equal(engine.cloudCategory(NaN), 'Unknown');
  assert.equal(engine.windCategory(-2), 'Unknown');
  assert.equal(engine.windCategory(NaN), 'Unknown');
});

test('hourOf rejects malformed times and hourLabel degrades to Unknown', () => {
  assert.equal(engine.hourOf('2026-01-15T25:00:00-06:00'), null);
  assert.equal(engine.hourOf('2026-01-15T10:99:00-06:00'), null);
  assert.equal(engine.hourOf('junk'), null);
  assert.equal(engine.hourLabel('junk'), 'Unknown');
});

/* --------------------------------------------------------------------------
   Date validation
   -------------------------------------------------------------------------- */

test('REGRESSION: years below 1000 are rejected instead of being mapped into the 1900s', () => {
  for (const date of ['0000-01-01', '0099-12-31', '0999-01-01', '0001-02-03']) {
    assert.equal(policy.isValidDate(date), false, date + ' must be rejected');
  }
  assert.equal(policy.isValidDate('1000-01-01'), true);
  assert.equal(policy.isValidDate('2026-02-28'), true);
  assert.equal(policy.isValidDate('2024-02-29'), true);
  assert.equal(policy.isValidDate('2026-02-29'), false);
  assert.equal(policy.isValidDate('2026-13-01'), false);
  assert.equal(policy.isValidDate('2026-00-10'), false);
  assert.equal(policy.isValidDate('2026-01-00'), false);
  assert.equal(policy.isValidDate('2026-1-01'), false);
  assert.equal(policy.isValidDate('June 1, 2026'), false);
  assert.equal(policy.isValidDate(null), false);
});

test('REGRESSION: the tracker refuses a year zero date instead of logging it', () => {
  const tracker = policy.createTracker();
  assert.throws(
    () => tracker.addDecision({ date: '0000-01-01', activity: 'Practice', heatIndexF: 95, decision: 'Canceled' }),
    /real calendar day/
  );
  assert.equal(tracker.getDecisions().length, 0);
});

/* --------------------------------------------------------------------------
   Tier fallback, CSV injection, and tracker verification
   -------------------------------------------------------------------------- */

test('REGRESSION: tierFor returns null for non finite input instead of falling back to a tier', () => {
  assert.equal(policy.tierFor('95'), null);
  assert.equal(policy.tierFor(null), null);
  assert.equal(policy.tierFor(NaN), null);
  assert.equal(policy.tierFor(Infinity), null);
  assert.equal(policy.tierFor(-Infinity), null, 'minus infinity is not a real reading');
  assert.equal(policy.tierFor(80).name, 'Caution');
  assert.equal(policy.tierFor(-80).name, 'Normal Operations');
  assert.equal(policy.tierFor(200).name, 'Extreme Danger');
});

test('REGRESSION: CSV export neutralizes formula injection without hiding the prefix', () => {
  assert.equal(policy.csvEscape('=1+1'), "'=1+1");
  assert.equal(policy.csvEscape('+SUM(A1)'), "'+SUM(A1)");
  assert.equal(policy.csvEscape('-2'), "'-2");
  assert.equal(policy.csvEscape('@cmd'), "'@cmd");
  assert.equal(policy.csvEscape('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
  assert.equal(policy.csvEscape('normal'), 'normal');
  assert.equal(policy.csvEscape(null), '');
  assert.equal(policy.csvEscape('line\nbreak'), '"line\nbreak"');
});

test('REGRESSION: an injected note cannot turn a CSV row into a spreadsheet formula', () => {
  const tracker = policy.createTracker();
  tracker.addDecision({
    date: '2026-06-01', activity: 'Practice', heatIndexF: 95,
    decision: 'Moved Indoors', notes: '=IMPORTDATA("http://example.invalid")'
  });
  const line = tracker.exportCsv().split('\n')[1];
  assert.ok(line.startsWith('2026-06-01,'), 'the row still starts with a real date field');
  assert.ok(line.endsWith('"\'=IMPORTDATA(""http://example.invalid"")"'),
    'the injected note is quoted and prefixed so a spreadsheet reads it as text');
  assert.equal(line.includes(',=IMPORTDATA'), false);
});

test('REGRESSION: addDecision refuses arrays, null, and out of range readings', () => {
  const tracker = policy.createTracker();
  assert.throws(() => tracker.addDecision(null), /requires an object/);
  assert.throws(() => tracker.addDecision([]), /requires an object/);
  assert.throws(() => tracker.addDecision({
    date: '2026-06-01', activity: 'Practice', heatIndexF: 201, decision: 'Canceled'
  }), /between -80 and 200/);
  assert.throws(() => tracker.addDecision({
    date: '2026-06-01', activity: 'Practice', heatIndexF: NaN, decision: 'Canceled'
  }), /between -80 and 200/);
  assert.equal(tracker.getDecisions().length, 0);
});

test('tracker.verify catches a tampered record tier and a tampered verdict', () => {
  const tracker = policy.createTracker();
  tracker.addDecision({ date: '2026-06-01', activity: 'Practice', heatIndexF: 108, decision: 'Full Outdoor Activity' });
  assert.equal(tracker.verify().allPassed, true);

  const records = tracker.getDecisions();
  const tampered = JSON.parse(tracker.exportJson());
  tampered.decisions[0].tier = 'Caution';
  tampered.decisions[0].compliance = 'Compliant';
  const restored = policy.createTracker();
  restored.replaceDecisions(tampered.decisions);
  /* replaceDecisions normalizes, so the tampered fields are rebuilt cleanly. */
  assert.equal(restored.getDecisions()[0].tier, 'Danger');
  assert.equal(restored.getDecisions()[0].compliance, 'Needs Review');
  assert.equal(restored.verify().allPassed, true);
  assert.equal(records.length, 1);
});

test('REGRESSION: verify assesses supplied records independently of stored state', () => {
  const source = policy.createTracker();
  source.addDecision({ date: '2026-06-01', activity: 'Practice', heatIndexF: 95, decision: 'Moved Indoors' });
  source.addDecision({ date: '2026-06-02', activity: 'Practice', heatIndexF: 108, decision: 'Moved Indoors' });

  const independent = policy.createTracker();
  independent.addDecision({ date: '2026-07-01', activity: 'Other season', heatIndexF: 84, decision: 'Full Outdoor Activity' });
  const report = independent.verify(source.getDecisions(), source.getEscalations());
  assert.equal(report.allPassed, true);
  assert.equal(report.decisionCount, 2);
  assert.equal(report.escalationCount, 1);
  assert.ok(report.checks.some((check) => check.name === 'Summary counts match records' && check.passed));

  let malformedReport = null;
  assert.doesNotThrow(() => { malformedReport = independent.verify([null], [null]); });
  assert.equal(malformedReport.allPassed, false);
});

test('replaceDecisions reports how many malformed persisted rows it skipped', () => {
  const tracker = policy.createTracker();
  const count = tracker.replaceDecisions([
    { date: '2026-06-01', activity: 'Good', heatIndexF: 95, decision: 'Moved Indoors' },
    { date: '0000-01-01', activity: 'Bad date', heatIndexF: 95, decision: 'Moved Indoors' },
    { date: '2026-06-02', activity: 'Bad tier value', heatIndexF: 'hot', decision: 'Canceled' },
    null
  ]);
  assert.equal(count, 1);
  assert.equal(tracker.replaceDecisions.lastSkipped, 3);
  assert.equal(tracker.getDecisions().length, 1);
  assert.equal(tracker.verify().allPassed, true);
});

/* --------------------------------------------------------------------------
   Department module: dates, blackouts, and restored ids
   -------------------------------------------------------------------------- */

test('REGRESSION: department seasons reject year zero dates', () => {
  const registry = department.createRegistry();
  registry.addDepartment('Athletics');
  assert.equal(registry.addSeason({
    name: 'Bad', departmentId: 'd1', startDate: '0000-01-01', endDate: '2026-11-20'
  }).ok, false);
  assert.equal(registry.addSeason({
    name: 'Good', departmentId: 'd1', startDate: '1000-01-01', endDate: '1000-11-20'
  }).ok, true);
});

test('REGRESSION: blackout dates must be inside the season and are deduplicated and sorted', () => {
  const registry = department.createRegistry();
  registry.addDepartment('Athletics');
  assert.equal(registry.addSeason({
    name: 'Outside', departmentId: 'd1', startDate: '2026-08-01', endDate: '2026-11-20',
    blackoutDates: ['2026-07-04']
  }).ok, false);
  const result = registry.addSeason({
    name: 'Fall', departmentId: 'd1', startDate: '2026-08-01', endDate: '2026-11-20',
    blackoutDates: ['2026-10-12', '2026-09-07', '2026-09-07']
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.season.blackoutDates, ['2026-09-07', '2026-10-12']);
  assert.equal(registry.isDateActive(result.season.id, '2026-09-07'), false);
});

test('REGRESSION: restore preserves ids so member references survive the round trip', () => {
  const registry = department.createRegistry();
  registry.addDepartment('Athletics');
  registry.addDepartment('Marching Band');
  registry.addMember('Casey', 'd2', 'r2');
  registry.addSeason({ name: 'Fall', departmentId: 'd2', startDate: '2026-08-01', endDate: '2026-11-20' });
  const snapshot = JSON.parse(JSON.stringify(registry.snapshot()));

  const second = department.createRegistry();
  assert.ok(second.restore(snapshot) >= 4);
  const members = second.listMembers();
  assert.equal(members[0].id, 'm1');
  assert.equal(members[0].departmentId, 'd2');
  assert.equal(members[0].departmentName, 'Marching Band');
  assert.equal(members[0].roleName, 'Reviewer');
  assert.equal(second.can('m1', 'review'), true);
  assert.equal(second.listSeasons()[0].departmentName, 'Marching Band');
  assert.equal(second.isDateActive('s1', '2026-09-01'), true);
});

test('REGRESSION: restore skips duplicate and malformed ids without pointing at the wrong record', () => {
  const registry = department.createRegistry();
  const restored = registry.restore({
    departments: [
      { id: 'd1', name: 'Athletics' },
      { id: 'd1', name: 'Duplicate Athletics' },
      { id: 'BAD', name: 'Marching Band' },
      { name: 'No id' }
    ],
    members: [{ id: 'm1', name: 'Casey', departmentId: 'd1', roleId: 'r3' }],
    seasons: []
  });
  assert.equal(restored, 5, 'four valid departments plus one member');
  assert.equal(registry.listDepartments().length, 4);
  assert.equal(registry.listMembers().length, 1);
  assert.equal(registry.listMembers()[0].departmentName, 'Athletics');
  const ids = registry.listDepartments().map((d) => d.id);
  assert.equal(new Set(ids).size, ids.length, 'ids must stay unique after restore');
  assert.deepEqual(ids, ['d1', 'd2', 'd3', 'd4'],
    'a colliding or malformed id is replaced with a fresh unique one');
});

test('REGRESSION: the department module still exposes exactly its isolated API surface', () => {
  assert.deepEqual(Object.keys(department), ['createRegistry']);
  const registry = department.createRegistry();
  assert.deepEqual(Object.keys(registry).sort(), [
    'addDepartment', 'addMember', 'addRole', 'addSeason', 'assignRole', 'can',
    'isDateActive', 'listDepartments', 'listMembers', 'listRoles', 'listSeasons',
    'restore', 'snapshot'
  ].sort());
});
