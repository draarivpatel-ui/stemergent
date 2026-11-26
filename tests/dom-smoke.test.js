'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mountApp, readProject } = require('./support/fake-dom.js');
const { vocabularyPattern } = require('./support/repository-hygiene.js');

test('Runtime: malformed restored permissions cannot halt startup or restore invalid members', () => {
  for (const permissions of [[{ toString: null }], [' '], ['view', null]]) {
    const saved = {
      fixtureKey: 'winter', forecastHours: 24,
      department: {
        departments: [{ id: 'd1', name: 'Athletics' }],
        roles: [{ id: 'r4', name: 'Imported Role', permissions }],
        members: [{ id: 'm1', name: 'Fixture Member', departmentId: 'd1', roleId: 'r4' }]
      }
    };
    assert.doesNotThrow(() => {
      const { app, getEl } = mountApp({ stored: { 'stemergent.v1': JSON.stringify(saved) } });
      assert.equal(app.getState().fixtureKey, 'winter');
      assert.equal(app.getState().forecast.hours.length, 24);
      assert.equal(app.getState().forecast.diagnostics.allPassed, true);
      assert.equal(getEl('forecast-results').hidden, false);
      assert.equal(app.getState().registry.listRoles().length, 3);
      assert.equal(app.getState().registry.listMembers().length, 0);
    });
  }
});

/* --------------------------------------------------------------------------
   Static markup and stylesheet contracts
   -------------------------------------------------------------------------- */

test('DOM shell: doctype, language, charset, viewport, and title', () => {
  const HTML = readProject('index.html');
  assert.match(HTML, /^<!DOCTYPE html>/i);
  assert.match(HTML, /<html lang="en">/);
  assert.match(HTML, /<meta charset="utf-8">/i);
  assert.match(HTML, /<meta name="viewport"/);
  assert.match(HTML, /<title>STEMergent Forecast and Heat Policy Planner<\/title>/);
});

test('DOM shell: social metadata and icon are present', () => {
  const HTML = readProject('index.html');
  assert.match(HTML, /property="og:title"/);
  assert.match(HTML, /property="og:description"/);
  assert.match(HTML, /property="og:type" content="website"/);
  assert.match(HTML, /name="twitter:card" content="summary"/);
  assert.match(HTML, /<link rel="icon"/);
});

test('DOM shell: skip link, live status region, and noscript fallback exist', () => {
  const HTML = readProject('index.html');
  assert.match(HTML, /<a class="skip-link" href="#main">/);
  assert.match(HTML, /id="live-status"[^>]*role="status"[^>]*aria-live="polite"|id="live-status"[^>]*aria-live="polite"[^>]*role="status"/);
  assert.match(HTML, /<noscript>/);
});

test('DOM shell: four ARIA tabs match four labelled tabpanels', () => {
  const HTML = readProject('index.html');
  const tabs = [...HTML.matchAll(/role="tab"\s+id="([^"]+)"\s+aria-controls="([^"]+)"/g)];
  assert.equal(tabs.length, 4);
  for (const [, tabId, panelId] of tabs) {
    assert.ok(HTML.includes('id="' + panelId + '"'), panelId + ' must exist');
    assert.match(HTML, new RegExp('role="tabpanel"[^>]*aria-labelledby="' + tabId + '"'));
  }
  assert.match(HTML, /role="tablist"[^>]*aria-orientation="horizontal"/);
});

test('DOM shell: every form control has an associated label', () => {
  const HTML = readProject('index.html');
  /* Inputs and selects that are not radios or hidden infrastructure. */
  const controls = [...HTML.matchAll(/<(?:input|select)\s+([^>]*?)id="([^"]+)"([^>]*)>/g)];
  for (const [, , id] of controls) {
    if (id === 'use-forecast-peak') {
      /* Wrapped by a label element, checked separately. */
      continue;
    }
    assert.ok(
      HTML.includes('for="' + id + '"'),
      'control ' + id + ' needs a label with a for attribute'
    );
  }
  assert.match(HTML, /<label class="check-label">[\s\S]*?id="use-forecast-peak"/);
});

test('DOM shell: help text is connected with aria-describedby', () => {
  const HTML = readProject('index.html');
  for (const id of ['decision-hi-help', 'peak-help', 'blackouts-help']) {
    assert.ok(HTML.includes('id="' + id + '"'), id + ' must exist');
    assert.ok(HTML.includes('aria-describedby="' + id + '"'), id + ' must be referenced');
  }
  assert.match(HTML, /id="ribbon-note"/);
  assert.match(HTML, /aria-describedby="ribbon-note"/);
});

test('DOM shell: forecast, policy, and department surfaces all exist', () => {
  const HTML = readProject('index.html');
  const required = [
    'fixture-form', 'run-forecast', 'forecast-hours', 'forecast-error', 'forecast-results',
    'stat-peak-temp', 'stat-peak-hi', 'stat-min-wc', 'stat-sky', 'provenance-value',
    'heat-ribbon', 'ribbon-scale', 'ribbon-note', 'ribbon-note-visible',
    'diagnostics-list', 'diagnostics-badge', 'diagnostics-meta',
    'forecast-table-body', 'forecast-caption', 'discussion-headline', 'forecast-method',
    'tier-legend', 'decision-form', 'decision-date', 'decision-department',
    'decision-activity', 'decision-hi', 'decision-type', 'decision-notes',
    'decision-feedback', 'feedback-empty', 'feedback-body',
    'stat-decisions', 'stat-flagged', 'stat-escalations', 'stat-span',
    'policy-verify-list', 'policy-verify-badge',
    'export-csv', 'export-json', 'decision-table-body', 'decision-empty', 'escalation-list',
    'clear-data', 'department-form', 'department-list', 'department-error',
    'member-form', 'member-list', 'member-error', 'season-form', 'season-list', 'season-error'
  ];
  required.forEach((id) => assert.ok(HTML.includes('id="' + id + '"'), id + ' must exist'));
});

test('CSS and copy hygiene: focus, tabular numerals, reduced motion, no banned typography', () => {
  const { HTML, CSS, APP_JS } = mountApp();
  assert.match(CSS, /:focus-visible/);
  assert.match(CSS, /tabular-nums/);
  assert.match(CSS, /prefers-reduced-motion:\s*reduce/);
  assert.match(CSS, /--font-mono:/);
  /* Built from code points so the test file itself contains no literal dash. */
  const bannedDash = new RegExp('[' + String.fromCharCode(0x2013) + String.fromCharCode(0x2014) + ']');
  for (const [label, text] of [['HTML', HTML], ['CSS', CSS], ['app.js', APP_JS]]) {
    assert.equal(bannedDash.test(text), false, label + ' must not contain en or em dashes');
    assert.equal(/font-variant:\s*small-caps|text-transform:\s*uppercase/.test(text), false,
      label + ' must not use small caps or uppercase transforms');
  }
});

test('Copy hygiene: no prohibited vocabulary in shipped UI text', () => {
  const HTML = readProject('index.html');
  const CSS = readProject('css/styles.css');
  const sources = [HTML, CSS, readProject('js/app.js')];
  const hype = vocabularyPattern;
  for (const source of sources) {
    assert.equal(hype.test(source), false, 'no hype vocabulary allowed');
  }
});

test('Runtime: multi day forecast labels carry local dates throughout the table and discussion', () => {
  for (const fixtureKey of ['summer', 'winter']) {
    const { getEl, radios, app } = mountApp();
    radios[0].checked = fixtureKey === 'summer';
    radios[1].checked = fixtureKey === 'winter';
    getEl('forecast-hours').value = '48';
    radios[fixtureKey === 'summer' ? 0 : 1].fire('change');
    const forecast = app.getState().forecast;
    const rows = getEl('forecast-table-body').children;
    const labels = rows.map((row) => row.children[0].textContent);
    assert.equal(new Set(labels).size, 48, 'local dates distinguish repeated clock hours');
    forecast.hours.forEach((hour, index) => {
      assert.ok(labels[index].startsWith(hour.time.slice(0, 10) + ' '));
      assert.ok(getEl('ribbon-scale').children[index].getAttribute('title').startsWith(hour.time.slice(0, 10) + ' '));
      assert.match(getEl('ribbon-scale').children[index].textContent, /^\d{1,2} (AM|PM)$/);
      assert.ok(getEl('heat-ribbon').children[index].getAttribute('title').startsWith(hour.time.slice(0, 10) + ' '));
    });
    assert.ok(getEl('forecast-caption').textContent.includes(forecast.anchor.time.slice(0, 10)));
    assert.ok(getEl('forecast-meta').textContent.includes(forecast.anchor.time.slice(0, 10)));
    assert.ok(getEl('ribbon-note').textContent.includes(forecast.hours[0].time.slice(0, 10)));
    assert.ok(getEl('ribbon-note').textContent.includes(forecast.hours[47].time.slice(0, 10)));
    assert.match(getEl('stat-peak-temp-sub').textContent, /\d{4}-\d{2}-\d{2}/);
    assert.match(getEl(fixtureKey === 'summer' ? 'stat-peak-hi-sub' : 'stat-min-wc-sub').textContent, /\d{4}-\d{2}-\d{2}/);
    assert.ok(getEl('discussion-headline').textContent.includes(forecast.hours[0].time.slice(0, 10)));
    assert.ok(getEl('discussion-headline').textContent.includes(forecast.hours[47].time.slice(0, 10)));
  }
});

test('Runtime: same day forecast labels keep their concise clock format', () => {
  const { getEl } = mountApp();
  const labels = getEl('forecast-table-body').children.map((row) => row.children[0].textContent);
  assert.equal(labels[0], '11 AM');
  assert.equal(labels[11], '10 PM');
  assert.ok(labels.every((label) => !/\d{4}-\d{2}-\d{2}/.test(label)));
  assert.doesNotMatch(getEl('discussion-headline').textContent, /\d{4}-\d{2}-\d{2}/);
});

test('DOM shell: decision caption describes its eight headers and rendered cells', () => {
  const { getEl } = mountApp();
  const table = /<table id="decision-table">([\s\S]*?)<\/table>/.exec(readProject('index.html'))[1];
  const caption = /<caption>([^<]+)<\/caption>/.exec(table)[1];
  const headers = [...table.matchAll(/<th\b[^>]*>([^<]+)<\/th>/g)].map((match) => match[1]);
  assert.deepEqual(headers, ['Date', 'Department', 'Activity', 'Heat Index', 'Tier', 'Decision', 'Status', 'Notes']);
  assert.doesNotMatch(caption, /\breason\b/i);
  getEl('decision-date').value = '2026-06-03';
  getEl('decision-activity').value = 'Practice';
  getEl('decision-hi').value = '95';
  getEl('decision-type').value = 'Moved Indoors';
  getEl('decision-form').fire('submit');
  assert.equal(getEl('decision-table-body').children.length, 1);
  assert.equal(getEl('decision-table-body').children[0].children.length, headers.length);
});

/* --------------------------------------------------------------------------
   Interactive runtime wiring
   -------------------------------------------------------------------------- */

test('Runtime: initial summer forecast renders 12 hours and a fully passing diagnostic report', () => {
  const { getEl, app } = mountApp();
  assert.equal(getEl('forecast-results').hidden, false);
  assert.equal(getEl('forecast-error').hidden, true);
  assert.equal(getEl('heat-ribbon').children.length, 12);
  assert.equal(getEl('ribbon-scale').children.length, 12);
  assert.equal(getEl('forecast-table-body').children.length, 12);
  assert.match(getEl('stat-peak-hi').textContent, /°F$/);
  assert.equal(getEl('stat-min-wc').textContent, 'Not defined');
  assert.equal(getEl('stat-sky').textContent, 'Mostly Clear');

  const report = app.getState().forecast.diagnostics;
  assert.equal(report.allPassed, true, JSON.stringify(report.checks.filter((c) => !c.passed)));
  assert.equal(report.checkCount, 13);
  assert.equal(report.passCount, 13);
  assert.equal(report.anchorUtcOffset, '-05:00');
  assert.equal(getEl('diagnostics-badge').textContent, '13 / 13 passed');
  assert.equal(getEl('diagnostics-list').children.length, 13);
  assert.ok(getEl('diagnostics-list').children.every((li) => !li.classList.contains('fail')),
    'every diagnostic row must be in the passing state');
  assert.equal(getEl('diagnostics-meta').children.length, 8);
});

test('Runtime: winter fixture keeps its own UTC offset and defines wind chill instead of heat index', () => {
  const { getEl, radios, app } = mountApp();
  radios[0].checked = false;
  radios[1].checked = true;
  radios[1].fire('change');

  assert.equal(getEl('stat-peak-hi').textContent, 'Not defined');
  assert.match(getEl('stat-min-wc').textContent, /°F$/);
  const report = app.getState().forecast.diagnostics;
  assert.equal(report.anchorUtcOffset, '-06:00');
  assert.ok(app.getState().forecast.hours.every((h) => h.time.endsWith('-06:00')));
  assert.equal(report.allPassed, true);
  assert.match(getEl('forecast-caption').textContent, /-06:00/);
  assert.match(getEl('forecast-meta').textContent, /Synthetic Winter Cold Snap/);
  assert.match(getEl('discussion-headline').textContent, /Cold|Bitter/i);
});

test('Runtime: forecast window selector changes hour count, diagnostics, and scale', () => {
  const { getEl, app } = mountApp();
  for (const hours of [6, 24, 48]) {
    getEl('forecast-hours').value = String(hours);
    getEl('forecast-hours').fire('change');
    assert.equal(app.getState().forecast.hours.length, hours);
    assert.equal(getEl('heat-ribbon').children.length, hours);
    assert.equal(getEl('forecast-table-body').children.length, hours);
    assert.equal(getEl('ribbon-scale').children.length, hours);
    assert.equal(getEl('diagnostics-badge').textContent, '13 / 13 passed');
    assert.equal(app.getState().forecast.diagnostics.allPassed, true);
    assert.match(getEl('forecast-caption').textContent, new RegExp(hours + ' forecast hours'));
  }
});

test('Runtime: forecast times stay valid and offset stable across a 48 hour winter run', () => {
  const { getEl, radios, app } = mountApp();
  radios[0].checked = false;
  radios[1].checked = true;
  getEl('forecast-hours').value = '48';
  radios[1].fire('change');

  const hours = app.getState().forecast.hours;
  assert.equal(hours.length, 48);
  assert.equal(new Set(hours.map((h) => h.time)).size, 48, 'no repeated timestamps');
  assert.ok(hours.every((h, i) => i === 0 || h.time > hours[i - 1].time));
  assert.ok(hours.every((h) => /T\d{2}:00:00-06:00$/.test(h.time)));
  assert.equal(app.getState().forecast.diagnostics.allPassed, true);
});

test('Runtime: accessible ribbon description is always populated', () => {
  const { getEl } = mountApp();
  const note = getEl('ribbon-note').textContent;
  assert.match(note, /Ribbon of 12 forecast hours/);
  assert.match(note, /Temperatures range from/);
  assert.equal(getEl('ribbon-note-visible').textContent, note);
  assert.equal(getEl('heat-ribbon').getAttribute('role'), 'img');
  assert.equal(getEl('heat-ribbon').getAttribute('aria-describedby'), 'ribbon-note');
});

test('Runtime: tabs switch by click and by every keyboard key, with focus and hidden state', () => {
  const { getEl } = mountApp();
  getEl('tab-policy').fire('click');
  assert.equal(getEl('tab-policy').getAttribute('aria-selected'), 'true');
  assert.equal(getEl('tab-forecast').getAttribute('aria-selected'), 'false');
  assert.equal(getEl('panel-policy').hidden, false);
  assert.equal(getEl('panel-forecast').hidden, true);
  assert.equal(getEl('tab-policy').tabIndex, 0);
  assert.equal(getEl('tab-forecast').tabIndex, -1);

  const event = getEl('tab-policy').fire('keydown', { key: 'ArrowRight' });
  assert.equal(event.defaultPrevented, true);
  assert.equal(getEl('tab-departments').getAttribute('aria-selected'), 'true');
  assert.equal(getEl('tab-departments').focused, true);
  assert.equal(getEl('panel-departments').hidden, false);

  getEl('tab-departments').fire('keydown', { key: 'Home' });
  assert.equal(getEl('tab-forecast').getAttribute('aria-selected'), 'true');
  getEl('tab-forecast').fire('keydown', { key: 'End' });
  assert.equal(getEl('tab-lab').getAttribute('aria-selected'), 'true');
  getEl('tab-lab').fire('keydown', { key: 'ArrowRight' });
  assert.equal(getEl('tab-forecast').getAttribute('aria-selected'), 'true');
  getEl('tab-forecast').fire('keydown', { key: 'End' });
  getEl('tab-lab').fire('keydown', { key: 'ArrowLeft' });
  assert.equal(getEl('tab-departments').getAttribute('aria-selected'), 'true');
  getEl('tab-departments').fire('keydown', { key: 'ArrowLeft' });
  assert.equal(getEl('tab-policy').getAttribute('aria-selected'), 'true');
  getEl('tab-policy').fire('keydown', { key: 'ArrowLeft' });
  assert.equal(getEl('tab-forecast').getAttribute('aria-selected'), 'true');
});

test('Runtime: tier legend lists every required action for every tier', () => {
  const { getEl, policy } = mountApp();
  const legend = getEl('tier-legend');
  assert.equal(legend.children.length, 5);
  const actions = policy.listTiers().reduce((sum, t) => sum + t.requiredActions.length, 0);
  const renderedItems = legend.children.reduce(
    (sum, li) => sum + li.children.filter((c) => c.tagName === 'UL').reduce((n, ul) => n + ul.children.length, 0),
    0
  );
  assert.equal(renderedItems, actions);
  assert.match(legend.textContent, /Water available at all activity areas/);
  assert.match(legend.textContent, /Cooling station ready/);
});

test('Runtime: peak checkbox disables the manual input and reads the forecast value', () => {
  const { getEl, app } = mountApp();
  const peak = Math.max.apply(null, app.getState().forecast.hours
    .map((h) => h.heatIndexF).filter((v) => v !== null));

  getEl('decision-date').value = '2026-08-21';
  getEl('decision-activity').value = 'Afternoon Scrimmage';
  getEl('decision-hi').value = '84';
  getEl('decision-type').value = 'Full Outdoor Activity';
  getEl('use-forecast-peak').checked = true;
  getEl('use-forecast-peak').fire('change');
  assert.equal(getEl('decision-hi').disabled, true);
  getEl('decision-form').fire('submit');

  const record = app.getState().tracker.getDecisions()[0];
  assert.equal(record.heatIndexF, peak);
  assert.equal(record.compliance, 'Needs Review');
  assert.equal(getEl('stat-decisions').textContent, '1');
  assert.equal(getEl('stat-flagged').textContent, '1');
  assert.match(getEl('feedback-body').textContent, /Rule reason:/);
});

test('Runtime: invalid and out of range manual readings show an error and log nothing', () => {
  const { getEl, app } = mountApp();
  getEl('decision-date').value = '2026-08-20';
  getEl('decision-activity').value = 'Warmup';
  getEl('decision-type').value = 'Moved Indoors';

  getEl('decision-hi').value = '';
  getEl('decision-form').fire('submit');
  assert.equal(app.getState().tracker.getDecisions().length, 0);
  assert.match(getEl('feedback-body').textContent, /Enter a heat index reading/);

  getEl('decision-hi').value = '500';
  getEl('decision-form').fire('submit');
  assert.equal(app.getState().tracker.getDecisions().length, 0);
  assert.match(getEl('feedback-body').textContent, /between -80 and 200/);

  getEl('decision-hi').value = '95';
  getEl('decision-date').value = '2026-02-30';
  getEl('decision-form').fire('submit');
  assert.equal(app.getState().tracker.getDecisions().length, 0);
  assert.match(getEl('feedback-body').textContent, /real calendar day/);
});

test('Runtime: decision log, escalation list, summary, and season verification all agree', () => {
  const { getEl, app } = mountApp();
  const entries = [
    { date: '2026-06-01', hi: '84', decision: 'Full Outdoor Activity' },
    { date: '2026-06-02', hi: '95', decision: 'Full Outdoor Activity' },
    { date: '2026-06-03', hi: '108', decision: 'Moved Indoors' },
    { date: '2026-06-04', hi: '126', decision: 'Canceled' },
    { date: '2026-06-05', hi: '84', decision: 'Full Outdoor Activity' }
  ];
  for (const entry of entries) {
    getEl('decision-date').value = entry.date;
    getEl('decision-activity').value = 'Practice ' + entry.date;
    getEl('decision-hi').value = entry.hi;
    getEl('decision-type').value = entry.decision;
    getEl('decision-form').fire('submit');
  }
  assert.equal(getEl('decision-table-body').children.length, 5);
  assert.equal(getEl('decision-empty').hidden, true);
  assert.equal(getEl('stat-decisions').textContent, '5');
  assert.equal(getEl('stat-flagged').textContent, '1');
  assert.equal(getEl('stat-escalations').textContent, '3');
  assert.match(getEl('stat-span').textContent, /From 2026-06-01 to 2026-06-05/);
  assert.equal(getEl('policy-verify-badge').textContent, '6 / 6 passed');
  assert.equal(getEl('policy-verify-list').children.length, 6);
  assert.equal(app.getState().tracker.verify().allPassed, true);
  assert.equal(getEl('escalation-list').children.length, 3);
  assert.match(getEl('escalation-list').textContent, /Caution rose to Extreme Caution/);
});

test('Runtime: CSV and JSON exports produce downloadable content with a verifying summary', () => {
  const { getEl, downloads } = mountApp();
  getEl('decision-date').value = '2026-06-01';
  getEl('decision-activity').value = 'Morning Practice, Split';
  getEl('decision-hi').value = '108';
  getEl('decision-type').value = 'Full Outdoor Activity';
  getEl('decision-notes').value = 'Kept "short" breaks';
  getEl('decision-form').fire('submit');

  getEl('export-csv').fire('click');
  getEl('export-json').fire('click');
  assert.equal(downloads.length, 2);

  const csv = downloads.find((d) => d.name.endsWith('.csv'));
  assert.equal(csv.mime, 'text/csv');
  assert.match(csv.content, /^Date,Department,Activity,Heat Index F/);
  assert.match(csv.content, /"Morning Practice, Split"/);
  assert.match(csv.content, /"Kept ""short"" breaks"/);

  const json = downloads.find((d) => d.name.endsWith('.json'));
  const parsed = JSON.parse(json.content);
  assert.equal(parsed.summary.decisionCount, 1);
  assert.equal(parsed.summary.flaggedCount, 1);
  assert.equal(parsed.summary.highestTier, 'Danger');
  assert.equal(parsed.decisions[0].tierRank, 3);
  assert.equal(parsed.limits.heatIndexMaxF, 200);
});

test('Runtime: department, member, and season forms render with validation errors', () => {
  const { getEl } = mountApp();
  getEl('department-name').value = 'Athletics';
  getEl('department-description').value = 'Track and field';
  getEl('department-form').fire('submit');
  assert.equal(getEl('department-list').children.length, 1);
  assert.equal(getEl('department-error').hidden, true);

  getEl('department-name').value = 'athletics';
  getEl('department-form').fire('submit');
  assert.equal(getEl('department-error').hidden, false);
  assert.match(getEl('department-error').textContent, /already exists/);

  getEl('member-name').value = 'Coach Rivera';
  getEl('member-department').value = 'd1';
  getEl('member-role').value = 'r1';
  getEl('member-form').fire('submit');
  assert.equal(getEl('member-list').children.length, 1);
  assert.match(getEl('member-list').textContent, /approve/);

  getEl('season-name').value = 'Fall Track';
  getEl('season-department').value = 'd1';
  getEl('season-start').value = '2026-08-15';
  getEl('season-end').value = '2026-11-15';
  getEl('season-blackouts').value = '2026-09-07';
  getEl('season-form').fire('submit');
  assert.equal(getEl('season-list').children.length, 1);
  assert.match(getEl('season-list').textContent, /1 blackout dates/);

  getEl('season-name').value = 'Bad Season';
  getEl('season-blackouts').value = '2027-01-01';
  getEl('season-form').fire('submit');
  assert.equal(getEl('season-error').hidden, false);
  assert.match(getEl('season-error').textContent, /inside the season range/);
});

test('Runtime: state persists to local storage and restores fixture, hours, decisions, and registry ids', () => {
  const { getEl, radios, store } = mountApp();
  radios[0].checked = false;
  radios[1].checked = true;
  getEl('forecast-hours').value = '24';
  radios[1].fire('change');
  getEl('department-name').value = 'Athletics';
  getEl('department-form').fire('submit');
  getEl('member-name').value = 'Casey';
  getEl('member-department').value = 'd1';
  getEl('member-role').value = 'r1';
  getEl('member-form').fire('submit');
  getEl('decision-date').value = '2026-08-20';
  getEl('decision-activity').value = 'Warmup';
  getEl('decision-hi').value = '95';
  getEl('decision-type').value = 'Moved Indoors';
  getEl('decision-form').fire('submit');

  const saved = JSON.parse(store['stemergent.v1']);
  assert.equal(saved.fixtureKey, 'winter');
  assert.equal(saved.forecastHours, 24);
  assert.equal(saved.decisions.length, 1);
  assert.equal(saved.department.members[0].id, 'm1');

  const restored = mountApp({ stored: { 'stemergent.v1': JSON.stringify(saved) } });
  assert.equal(restored.app.getState().fixtureKey, 'winter');
  assert.equal(restored.app.getState().forecastHours, 24);
  assert.equal(restored.getEl('forecast-hours').value, '24');
  assert.equal(restored.getEl('forecast-table-body').children.length, 24);
  assert.equal(restored.getEl('stat-decisions').textContent, '1');
  assert.equal(restored.getEl('department-list').children.length, 1);
  assert.equal(restored.getEl('member-list').children.length, 1);
  assert.equal(restored.radios[1].checked, true);
  assert.equal(restored.radios[0].checked, false);
});

test('Runtime: corrupt persisted JSON is ignored and the app still boots', () => {
  const mounted = mountApp({ stored: { 'stemergent.v1': '{not json' } });
  assert.equal(mounted.app.getState().fixtureKey, 'summer');
  assert.equal(mounted.getEl('forecast-results').hidden, false);
  assert.equal(mounted.getEl('heat-ribbon').children.length, 12);
});

test('Runtime: clear data requires confirmation and resets every panel', () => {
  const { getEl } = mountApp({ confirmResult: false });
  getEl('decision-date').value = '2026-08-20';
  getEl('decision-activity').value = 'Warmup';
  getEl('decision-hi').value = '95';
  getEl('decision-type').value = 'Moved Indoors';
  getEl('decision-form').fire('submit');
  getEl('clear-data').fire('click');
  assert.equal(getEl('stat-decisions').textContent, '1', 'a cancelled clear must keep data');

  const cleared = mountApp({ confirmResult: true });
  cleared.getEl('department-name').value = 'Athletics';
  cleared.getEl('department-form').fire('submit');
  cleared.getEl('decision-date').value = '2026-08-20';
  cleared.getEl('decision-activity').value = 'Warmup';
  cleared.getEl('decision-hi').value = '95';
  cleared.getEl('decision-type').value = 'Moved Indoors';
  cleared.getEl('decision-form').fire('submit');
  cleared.getEl('use-forecast-peak').checked = true;
  cleared.getEl('use-forecast-peak').fire('change');
  cleared.radios[0].checked = false;
  cleared.radios[1].checked = true;
  cleared.getEl('forecast-hours').value = '48';
  cleared.getEl('run-forecast').fire('click');
  cleared.getEl('clear-data').fire('click');

  assert.equal(cleared.getEl('stat-decisions').textContent, '0');
  assert.equal(cleared.getEl('department-list').children.length, 1);
  assert.match(cleared.getEl('department-list').textContent, /No departments yet/);
  assert.equal(cleared.getEl('heat-ribbon').children.length, 12);
  assert.equal(cleared.getEl('forecast-hours').value, '12');
  assert.equal(cleared.radios[0].checked, true);
  assert.equal(cleared.radios[1].checked, false);
  assert.equal(cleared.getEl('use-forecast-peak').checked, false);
  assert.equal(cleared.getEl('decision-hi').disabled, false);
  assert.equal(cleared.getEl('feedback-empty').hidden, false);
  assert.equal(cleared.getEl('feedback-body').hidden, true);
});

test('Runtime: live region announces the forecast result and decision outcome', () => {
  const { getEl, liveMessages } = mountApp();
  assert.ok(liveMessages.some((m) => /Forecast ready.*13 of 13 checks passed/.test(m)));
  getEl('decision-date').value = '2026-08-20';
  getEl('decision-activity').value = 'Warmup';
  getEl('decision-hi').value = '95';
  getEl('decision-type').value = 'Moved Indoors';
  getEl('decision-form').fire('submit');
  assert.ok(liveMessages.some((m) => /Decision logged at Extreme Caution/.test(m)));
});

test('Static markup: no generic div carries a prohibited author name', () => {
  const HTML = readProject('index.html');
  const offenders = [...HTML.matchAll(/<div\b[^>]*>/g)]
    .map((match) => match[0])
    .filter((tag) => /\baria-label=|\baria-labelledby=/.test(tag))
    .filter((tag) => !/\brole=/.test(tag));
  assert.deepEqual(offenders, [], 'a roleless div has a name that assistive tech drops');
});

test('Static markup: provenance plates and the decision feedback panel are named groups', () => {
  const HTML = readProject('index.html');
  assert.equal((HTML.match(/<div class="status-plate" role="group" aria-label="/g) || []).length, 4);
  assert.match(HTML, /id="decision-feedback" role="group" aria-live="polite" aria-labelledby="feedback-heading"/);
});
