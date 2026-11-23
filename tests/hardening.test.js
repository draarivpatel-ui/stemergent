'use strict';

/*
 * STEMergent hardening suite: the content security policy, the ban on
 * inline style attributes and smooth scrolling, title rule compliance,
 * direction aware discussion text, spreadsheet formula injection, and
 * storage resilience. Every assertion is a regression net for a defect
 * that was either fixed in this pass or could silently return.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const { mountApp, readProject } = require('./support/fake-dom.js');
const engine = require('../js/forecast-engine.js');
const policy = require('../js/policy-tracker.js');

const HTML = readProject('index.html');
const CSS = readProject('css/styles.css');
const APP_JS = readProject('js/app.js');
const ENGINE_JS = readProject('js/forecast-engine.js');
const POLICY_JS = readProject('js/policy-tracker.js');
const DEPARTMENT_JS = readProject('js/department.js');

/* ---------- content security policy ---------- */

test('index.html ships a content security policy meta tag', () => {
  const match = /<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i.exec(HTML);
  assert.ok(match, 'CSP meta tag is missing');
});

test('the CSP keeps script and style sources to self with no unsafe keywords', () => {
  const csp = /<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i.exec(HTML)[1];
  assert.match(csp, /script-src 'self'/);
  assert.match(csp, /style-src 'self'/);
  assert.ok(!/unsafe-inline|unsafe-eval|unsafe-hashes/.test(csp), 'inline or eval must stay blocked');
});

test('the CSP closes network, object, base and form channels for an offline tool', () => {
  const csp = /<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i.exec(HTML)[1];
  assert.match(csp, /connect-src 'none'/);
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /base-uri 'none'/);
  assert.match(csp, /form-action 'none'/);
});

test('index.html contains no inline style attributes', () => {
  assert.equal(/\sstyle="/i.test(HTML), false, 'an inline style attribute survived');
});

test('every script tag in index.html loads an external file', () => {
  const tags = HTML.match(/<script\b[^>]*>/gi) || [];
  assert.equal(tags.length, 6);
  for (const tag of tags) {
    assert.ok(/\bsrc="[^"]+"/.test(tag), 'inline script found: ' + tag);
  }
});

test('app.js never writes a style attribute and its builder refuses one', () => {
  assert.ok(!/setAttribute\(\s*'style'/.test(APP_JS), 'setAttribute style call found');
  assert.ok(/key === 'style'[\s\S]{0,220}throw new Error/.test(APP_JS),
    'h() must reject style attributes so the CSP cannot be bypassed');
});

test('no shipped JavaScript assigns innerHTML at all', () => {
  for (const src of [APP_JS, ENGINE_JS, POLICY_JS, DEPARTMENT_JS]) {
    assert.ok(!/innerHTML/.test(src), 'innerHTML is an injection sink and must stay unused');
  }
});

/* ---------- stylesheet and title rules ---------- */

test('no stylesheet anywhere sets scroll-behavior', () => {
  assert.equal(/scroll-behavior/i.test(CSS), false);
});

test('the title rule holds: no tagline classes remain in markup or styles', () => {
  assert.equal(/brand-tag|panel-lede/.test(HTML), false);
  assert.equal(/\.brand-tag|\.panel-lede/.test(CSS), false);
});

test('section notes sit after their content, never directly under a section title', () => {
  const bad = /<h2[^>]*class="section-title"[^>]*>[^<]*<\/h2>\s*<p class="section-note"/;
  assert.equal(bad.test(HTML), false, 'a helper line still sits under a title');
});

test('the ribbon accessible description still mirrors to the visible note', () => {
  const mounted = mountApp();
  const note = mounted.getEl('ribbon-note').textContent;
  assert.ok(note.length > 0);
  assert.equal(mounted.getEl('ribbon-note-visible').textContent, note);
});

/* ---------- CSP safe runtime styling ---------- */

test('ribbon cells are colored through CSSOM, leaving no style attribute', () => {
  const mounted = mountApp();
  const ribbon = mounted.getEl('heat-ribbon');
  assert.ok(ribbon.children.length > 0, 'the boot forecast must render ribbon cells');
  for (const cell of ribbon.children) {
    assert.equal(cell.getAttribute('style'), null, 'a style attribute would violate the CSP');
    assert.equal(typeof cell.style, 'object');
    assert.ok(String(cell.style.background || '').length > 0, 'cell color missing');
    assert.match(String(cell.style.animationDelay || ''), /^\d+ms$/);
  }
});

/* ---------- keyboard and WCAG 2.1.4 ---------- */

test('the app binds no single character keyboard shortcuts', () => {
  assert.ok(!/event\.key\s*===\s*'[^']'/.test(APP_JS),
    'a character key shortcut would raise a WCAG 2.1.4 obligation');
});

test('the tab list keeps the documented arrow and home end navigation', () => {
  assert.match(APP_JS, /event\.key === 'ArrowRight'/);
  assert.match(APP_JS, /event\.key === 'ArrowLeft'/);
  assert.match(APP_JS, /event\.key === 'Home'/);
  assert.match(APP_JS, /event\.key === 'End'/);
});

/* ---------- discussion text direction ---------- */

function windForecast(firstMph, lastMph) {
  return {
    anchor: { time: '2026-06-15T12:00:00-05:00', windDirection: 'S', cloudCoverPercent: 40 },
    hours: [
      { time: '2026-06-15T13:00:00-05:00', temperatureF: 88, heatIndexF: 92, windChillF: null, windSpeedMph: firstMph },
      { time: '2026-06-15T17:00:00-05:00', temperatureF: 96, heatIndexF: 101, windChillF: null, windSpeedMph: lastMph },
    ],
  };
}

test('a falling wind reads easing, not a fixed verb', () => {
  const d = engine.buildDiscussion(windForecast(14, 5));
  const wind = d.sentences.find((s) => s.includes('Winds run'));
  assert.match(wind, /easing toward 5 mph/, wind);
});

test('a rising wind reads building, the fix for the hardcoded verb', () => {
  const d = engine.buildDiscussion(windForecast(4, 16));
  const wind = d.sentences.find((s) => s.includes('Winds run'));
  assert.match(wind, /building toward 16 mph/, wind);
});

test('a steady wind reads holding instead of claiming it eases', () => {
  const d = engine.buildDiscussion(windForecast(9, 9));
  const wind = d.sentences.find((s) => s.includes('Winds run'));
  assert.match(wind, /holding near 9 mph/, wind);
});

test('buildDiscussion returns null for an empty forecast instead of fabricating', () => {
  assert.equal(engine.buildDiscussion(null), null);
  assert.equal(engine.buildDiscussion({ hours: [] }), null);
});

/* ---------- forecast request boundaries ---------- */

test('a forecast crossing the maximum calendar year is refused with a reason', () => {
  const anchor = {
    time: '9999-12-31T23:30:00+00:00', temperatureF: 70, dewPointF: 50,
    windSpeedMph: 5, windDirection: 'N', cloudCoverPercent: 30,
  };
  const obs = [anchor, { ...anchor, time: '9999-12-31T23:45:00+00:00' }];
  const r = engine.explainForecastRequest(obs, { hours: 2 });
  assert.equal(r.ok, false);
  assert.match(r.error, /calendar years/);
});

/* ---------- CSV formula injection ---------- */

test('csvEscape neutralizes every spreadsheet formula trigger', () => {
  for (const trigger of ['=', '+', '-', '@', '\t', '\r']) {
    const out = policy.csvEscape(trigger + 'SUM(A1)');
    assert.notEqual(out[0], trigger, 'trigger ' + JSON.stringify(trigger) + ' leads the cell');
    assert.ok(out.includes("'"), 'trigger ' + JSON.stringify(trigger) + ' lost its quote prefix');
  }
});

test('csvEscape still quotes and doubles quotes inside hostile fields', () => {
  assert.equal(policy.csvEscape('a,b'), '"a,b"');
  assert.equal(policy.csvEscape('say "hi"'), '"say ""hi"""');
  assert.equal(policy.csvEscape('line\nbreak'), '"line\nbreak"');
});

test('csvEscape renders null and undefined as empty cells', () => {
  assert.equal(policy.csvEscape(null), '');
  assert.equal(policy.csvEscape(undefined), '');
});

test('exportCsv neutralizes a formula shaped activity name end to end', () => {
  const tracker = policy.createTracker();
  tracker.addDecision({
    date: '2026-08-20', activity: '=2+2', department: 'Athletics',
    heatIndexF: 95, decision: 'Modified Outdoor Activity', notes: 'x',
  });
  const csv = tracker.exportCsv();
  assert.match(csv, /^Date,Department,Activity/);
  assert.ok(csv.includes("'=2+2"), 'the leading equals sign must be quoted');
});

test('exportJson emits parseable data with the documented limits and rows', () => {
  const tracker = policy.createTracker();
  tracker.addDecision({
    date: '2026-08-20', activity: 'Practice', department: 'Athletics',
    heatIndexF: 95, decision: 'Modified Outdoor Activity', notes: 'n',
  });
  const parsed = JSON.parse(tracker.exportJson());
  assert.equal(parsed.decisions.length, 1);
  assert.equal(parsed.limits.heatIndexMinF, -80);
  assert.equal(parsed.limits.heatIndexMaxF, 200);
  assert.ok(parsed.limits.decisions.includes('Canceled'));
});

test('replaceDecisions skips malformed rows and keeps a skip counter honest', () => {
  const tracker = policy.createTracker();
  const count = tracker.replaceDecisions([
    { date: '2026-08-20', activity: 'Practice', heatIndexF: 95, decision: 'Canceled' },
    { date: 'not a date', activity: 'Bad', heatIndexF: 95, decision: 'Canceled' },
    { activity: 'Missing date', heatIndexF: 95, decision: 'Canceled' },
    'garbage',
  ]);
  assert.equal(count, 1);
  assert.equal(tracker.replaceDecisions.lastSkipped, 3);
  assert.equal(tracker.getSummary().decisionCount, 1);
});

/* ---------- storage resilience ---------- */

test('the app still boots when local storage throws on every access', () => {
  const mounted = mountApp({ noStorage: true });
  assert.equal(mounted.app.getState().fixtureKey, 'summer');
  assert.equal(mounted.getEl('forecast-results').hidden, false);
});

/* ---------- adversarial pass 2 regressions ---------- */

const dept = require('../js/department.js');
const fixtures = require('../data/fixtures.js');

test('diagnostics verify persisted fields, category labels, and derived flags', () => {
  const forecast = engine.buildHourlyForecast(fixtures.summer.observations, { hours: 12 });
  assert.equal(forecast.diagnostics.checkCount, 13);
  const cases = [
    ['Dew point and wind direction persist from anchor', (h) => { h[1].dewPointF += 3; }],
    ['Dew point and wind direction persist from anchor', (h) => { h[0].windDirection = 'N_TAMPERED'; }],
    ['Category labels recompute from published fields', (h) => { h[2].cloudCategory = 'Cloudy'; }],
    ['Category labels recompute from published fields', (h) => { h[2].windCategory = 'Very Windy'; }],
    ['Derived flags recompute from published fields', (h) => { h[1].humidityClamped = !h[1].humidityClamped; }],
    ['Derived flags recompute from published fields', (h) => { h[1].heatIndexBranch = 'bogus branch'; }],
    ['Derived flags recompute from published fields', (h) => { h[1].heatIndexBelowAirTemperature = !h[1].heatIndexBelowAirTemperature; }],
  ];
  for (const [name, corrupt] of cases) {
    const hours = JSON.parse(JSON.stringify(forecast.hours));
    corrupt(hours);
    const report = engine.buildDiagnostics(hours, forecast.anchor, 30, hours.length);
    const failing = report.checks.filter((c) => !c.passed).map((c) => c.name);
    assert.ok(failing.includes(name), name + ' must fail, got ' + JSON.stringify(failing));
  }
});

test('humidity and first step checks require an exact recompute, not a loose tolerance', () => {
  const forecast = engine.buildHourlyForecast(fixtures.summer.observations, { hours: 12 });
  const drifted = JSON.parse(JSON.stringify(forecast.hours));
  drifted[1].relativeHumidity += 0.04;
  const rhReport = engine.buildDiagnostics(drifted, forecast.anchor, 30, drifted.length);
  assert.ok(rhReport.checks.some(
    (c) => c.name === 'Humidity recomputes from published fields' && !c.passed),
    'a relative humidity drift of 0.04 must fail the exact recompute');
  const stepped = JSON.parse(JSON.stringify(forecast.hours));
  stepped[0].temperatureF += 0.04;
  const stepReport = engine.buildDiagnostics(stepped, forecast.anchor, 30, stepped.length);
  assert.ok(stepReport.checks.some(
    (c) => c.name === 'First diurnal step matches offset table' && !c.passed),
    'a first step drift of 0.04 must fail the exact recompute');
});

test('policy verify recomputes reason and message so fabricated text cannot hide', () => {
  const tracker = policy.createTracker();
  tracker.addDecision({ date: '2026-06-01', activity: 'Practice', heatIndexF: 108, decision: 'Full Outdoor Activity' });
  const records = tracker.getDecisions();
  records[0].reason = 'FABRICATED';
  assert.equal(tracker.verify(records).allPassed, false);
  assert.ok(tracker.verify(records).checks.some(
    (c) => c.name === 'Every compliance verdict recomputes' && !c.passed));
  records[0].reason = tracker.getDecisions()[0].reason;
  records[0].message = 'X';
  assert.equal(tracker.verify(records).allPassed, false);
  assert.equal(tracker.verify().allPassed, true, 'mutated copies must not reach stored records');
});

test('tracker getters hand out copies, not live internal records', () => {
  const tracker = policy.createTracker();
  tracker.addDecision({ date: '2026-06-01', activity: 'Practice', heatIndexF: 108, decision: 'Full Outdoor Activity' });
  tracker.addDecision({ date: '2026-06-02', activity: 'P2', heatIndexF: 126, decision: 'Canceled' });
  tracker.getDecisions()[0].activity = 'HACKED';
  tracker.getDecisions()[0].reason = 'HACKED';
  tracker.getEscalations()[0].activity = 'HACKED';
  assert.equal(tracker.verify().allPassed, true);
  assert.equal(tracker.getDecisions()[0].activity, 'Practice');
  assert.ok(!tracker.exportCsv().includes('HACKED'));
});

test('department mutators return copies so post add edits cannot bypass validation', () => {
  const r = dept.createRegistry();
  const d = r.addDepartment('Athletics').department;
  d.name = 'X';
  assert.equal(r.listDepartments()[0].name, 'Athletics');
  const role = r.addRole('Coach', ['review']).role;
  role.permissions.push('godmode');
  r.addMember('Casey', 'd1', 'r1');
  assert.equal(r.can('m1', 'godmode'), false);
  const m = r.addMember('Riley', 'd1', 'r1').member;
  m.roleId = 'r_fake';
  assert.equal(r.listMembers()[1].roleId, 'r1');
  const s = r.addSeason({ name: 'Fall', departmentId: 'd1', startDate: '2026-08-01', endDate: '2026-11-01' }).season;
  s.startDate = '2027-01-01';
  assert.equal(r.isDateActive(s.id, '2026-09-01'), true);
});

test('buildDiscussion tolerates a missing anchor and sparse hour fields', () => {
  const out = engine.buildDiscussion({
    hours: [{ time: '2026-06-01T10:00:00-05:00', temperatureF: 90, heatIndexF: 95, windChillF: null, windSpeedMph: 5 }],
  });
  assert.ok(out, 'an anchor free forecast must not throw');
  assert.ok(!/NaN|undefined/.test(out.text), 'no NaN or undefined text: ' + out.text);
  const sparse = engine.buildDiscussion({ hours: [{ time: 'not a time' }, {}] });
  assert.ok(sparse, 'fully sparse hours must not throw');
  assert.ok(!/NaN|undefined/.test(sparse.text), 'no NaN or undefined text: ' + sparse.text);
});

test('csvEscape guards formula triggers hidden behind leading whitespace', () => {
  for (const s of ['  =1+1', '\u00a0=x', '\u000b=x', '\n=cmd', ' @x']) {
    const out = policy.csvEscape(s);
    assert.ok(out.startsWith("'") || out.startsWith('"' + "'"),
      JSON.stringify(s) + ' must be neutralized, got ' + JSON.stringify(out));
  }
});

test('normalizeDecision caps text fields and rejects a non string department', () => {
  const tracker = policy.createTracker();
  const base = { date: '2026-06-01', activity: 'Practice', heatIndexF: 95, decision: 'Moved Indoors' };
  assert.throws(() => tracker.addDecision({ ...base, activity: 'x'.repeat(121) }), /120 characters/);
  assert.throws(() => tracker.addDecision({ ...base, notes: 'n'.repeat(241) }), /240 characters/);
  assert.throws(() => tracker.addDecision({ ...base, department: 'd'.repeat(81) }), /80 characters/);
  for (const dep of [42, ['Athletics'], { name: 'x' }]) {
    assert.throws(() => tracker.addDecision({ ...base, department: dep }), /department must be a string/);
  }
  assert.equal(tracker.getDecisions().length, 0);
});

test('can() trims its permission argument to match the write path', () => {
  const r = dept.createRegistry();
  r.addDepartment('Athletics');
  r.addRole('Coach', ['review']);
  r.addMember('Casey', 'd1', 'r1');
  assert.equal(r.can('m1', ' review '), true);
  assert.equal(r.can('m1', 'review'), true);
  assert.equal(r.can('m1', 5), false);
});
