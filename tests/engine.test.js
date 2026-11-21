'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../js/forecast-engine.js');
const policy = require('../js/policy-tracker.js');
const fixtures = require('../data/fixtures.js');

test('engine pipeline: summer forecast peak heat index feeds into policy tracker Danger tier', () => {
  const forecast = engine.buildHourlyForecast(fixtures.summer.observations, { hours: 12 });
  assert.ok(forecast);
  const peakHi = forecast.hours
    .map((h) => h.heatIndexF)
    .filter((v) => v !== null)
    .reduce((a, b) => Math.max(a, b), -Infinity);
  assert.ok(peakHi >= 103 && peakHi < 125, 'summer peak heat index should fall in Danger band');

  const tracker = policy.createTracker();
  const flagged = tracker.addDecision({
    date: '2026-06-02',
    department: 'Athletics',
    activity: 'Afternoon Scrimmage',
    heatIndexF: peakHi,
    decision: 'Full Outdoor Activity',
    notes: 'Checked against summer fixture peak'
  });
  assert.equal(flagged.tier, 'Danger');
  assert.equal(flagged.compliance, 'Needs Review');

  const compliant = tracker.addDecision({
    date: '2026-06-02',
    department: 'Athletics',
    activity: 'Evening Walk-Through',
    heatIndexF: peakHi,
    decision: 'Moved Indoors',
    notes: 'Shifted to gym'
  });
  assert.equal(compliant.tier, 'Danger');
  assert.equal(compliant.compliance, 'Compliant');
});

test('engine pipeline: winter forecast keeps heat index null and computes wind chill', () => {
  const forecast = engine.buildHourlyForecast(fixtures.winter.observations, { hours: 12 });
  assert.ok(forecast);
  assert.equal(forecast.hours.every((h) => h.heatIndexF === null), true);
  const minWc = forecast.hours
    .map((h) => h.windChillF)
    .filter((v) => v !== null)
    .reduce((a, b) => Math.min(a, b), Infinity);
  assert.ok(minWc < 20, 'winter wind chill should drop below 20 F');
  const discussion = engine.buildDiscussion(forecast);
  assert.match(discussion.headline, /Cold|Bitter/i);
});

test('engine pipeline: both fixtures pass the engine observation validator and every diagnostic', () => {
  ['summer', 'winter'].forEach((key) => {
    const observations = fixtures[key].observations;
    const validation = engine.validateObservations(observations);
    assert.equal(validation.ok, true, key + ': ' + validation.error);
    assert.equal(validation.observationCount, 30);
    for (const hours of [6, 12, 24, 48, 72]) {
      const forecast = engine.buildHourlyForecast(observations, { hours });
      assert.ok(forecast, key + ' ' + hours);
      assert.equal(forecast.diagnostics.allPassed, true,
        key + ' ' + hours + ': ' + JSON.stringify(forecast.diagnostics.checks.filter((c) => !c.passed)));
      assert.equal(forecast.diagnostics.passCount, 13);
    }
  });
});

test('engine pipeline: the forecast peak can be logged directly as a policy decision', () => {
  const forecast = engine.buildHourlyForecast(fixtures.summer.observations, { hours: 12 });
  const peakHi = forecast.hours
    .map((h) => h.heatIndexF)
    .filter((v) => v !== null)
    .reduce((a, b) => Math.max(a, b), -Infinity);
  const tracker = policy.createTracker();
  const record = tracker.addDecision({
    date: '2026-06-02',
    activity: 'Peak Reading Check',
    heatIndexF: peakHi,
    decision: 'Moved Indoors'
  });
  assert.equal(record.tier, policy.tierFor(peakHi).name);
  assert.equal(record.compliance, 'Compliant');
  assert.equal(record.tierRank, policy.tierFor(peakHi).rank);
  assert.equal(tracker.verify().allPassed, true);
});

test('engine pipeline: discussion headlines name the actual window, not a fixed afternoon', () => {
  ['summer', 'winter'].forEach((key) => {
    const forecast = engine.buildHourlyForecast(fixtures[key].observations, { hours: 12 });
    const discussion = engine.buildDiscussion(forecast);
    assert.match(discussion.headline, new RegExp(discussion.windowLabel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.equal(discussion.text.startsWith(discussion.headline), true);
    assert.ok(discussion.sentences.length >= 4);
  });
});

test('engine pipeline: forecast refusal is explained rather than silent', () => {
  const broken = fixtures.summer.observations.slice(0, 5).concat([
    Object.assign({}, fixtures.summer.observations[5], { temperatureF: NaN })
  ]);
  const reason = engine.explainForecastRequest(broken, { hours: 12 });
  assert.equal(reason.ok, false);
  assert.equal(reason.index, 5);
  assert.match(reason.error, /temperature must be a finite number/);
  assert.equal(engine.buildHourlyForecast(broken, { hours: 12 }), null);
});
