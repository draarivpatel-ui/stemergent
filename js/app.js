/*
 * STEMergent app layer.
 *
 * Wires the three modules into the page: the forecast engine renders the
 * outlook, discussion, and analytical checks; the policy tracker logs and
 * validates decisions; the department registry manages departments, roles,
 * and season calendars. This file is the only place the modules meet.
 * Decisions, departments, and calendars persist to local storage here.
 */
(function () {
  'use strict';

  var engine = window.StemergentForecast;
  var policy = window.StemergentPolicy;
  var departmentModule = window.StemergentDepartment;
  var fixtures = window.StemergentFixtures;
  var lab = window.StemergentThermalLab || null;

  if (!engine || !policy || !departmentModule || !fixtures) {
    return;
  }

  var STORAGE_KEY = 'stemergent.v1';

  var state = {
    fixtureKey: 'summer',
    forecastHours: 12,
    forecast: null,
    discussion: null,
    labSchedule: 'adaptive',
    activeTab: 'forecast',
    tracker: policy.createTracker(),
    registry: departmentModule.createRegistry()
  };

  /* ---------------------------------------------------------------------
     Small helpers
     --------------------------------------------------------------------- */

  function $(id) {
    return document.getElementById(id);
  }

  function h(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (key) {
        var value = attrs[key];
        if (value === null || value === undefined) {
          return;
        }
        if (key === 'class') {
          node.className = value;
        } else if (key === 'text') {
          node.textContent = String(value);
        } else if (key === 'style') {
          /* Inline style attributes are blocked by the CSP, so callers set
             node.style properties directly after creation instead. */
          throw new Error('h() refuses inline style attributes; use node.style');
        } else if (key.slice(0, 2) === 'on') {
          node.addEventListener(key.slice(2), value);
        } else {
          node.setAttribute(key, String(value));
        }
      });
    }
    (children || []).forEach(function (child) {
      if (child === null || child === undefined) {
        return;
      }
      node.appendChild(typeof child === 'string' ? document.createTextNode(String(child)) : child);
    });
    return node;
  }

  function announce(message) {
    var live = $('live-status');
    live.textContent = '';
    window.setTimeout(function () {
      live.textContent = message;
    }, 60);
  }

  function showFormError(id, message) {
    var node = $(id);
    node.textContent = message;
    node.hidden = false;
  }

  function clearFormError(id) {
    var node = $(id);
    node.textContent = '';
    node.hidden = true;
  }

  function todayLocal() {
    var d = new Date();
    var pad = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  /*
   * Color scale from 10 F to 115 F. Non finite input returns a neutral
   * swatch instead of hsl(NaN, ...), and out of range values are reported
   * through the ribbon note rather than silently clamped.
   */
  function tempColor(tempF) {
    if (typeof tempF !== 'number' || !Number.isFinite(tempF)) {
      return 'hsl(210, 12%, 32%)';
    }
    var clamped = Math.max(10, Math.min(115, tempF));
    var frac = (clamped - 10) / 105;
    var hue = 208 - 190 * frac;
    var light = 42 + 12 * Math.abs(frac - 0.5);
    return 'hsl(' + hue.toFixed(1) + ', 68%, ' + light.toFixed(1) + '%)';
  }

  function tierChip(tierName, colorKey) {
    return h('span', { class: 'tier-chip', 'data-key': colorKey || '', text: tierName });
  }

  function colorKeyFor(tierName) {
    var tier = policy.listTiers().filter(function (t) { return t.name === tierName; })[0];
    return tier ? tier.colorKey : '';
  }

  function downloadFile(name, content, mime) {
    var blob = new Blob([content], { type: mime });
    var url = URL.createObjectURL(blob);
    var link = h('a', { href: url, download: name });
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 500);
  }

  function saveState() {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify({
        fixtureKey: state.fixtureKey,
        forecastHours: state.forecastHours,
        decisions: state.tracker.getDecisions(),
        department: state.registry.snapshot()
      }));
    } catch (err) {
      /* Storage may be unavailable in private browsing; the session still works. */
    }
  }

  function loadState() {
    var saved;
    try {
      saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || 'null');
    } catch (err) {
      saved = null;
    }
    if (!saved || typeof saved !== 'object') {
      return;
    }
    if (saved.fixtureKey === 'winter' || saved.fixtureKey === 'summer') {
      state.fixtureKey = saved.fixtureKey;
    }
    if ([6, 12, 24, 48].indexOf(saved.forecastHours) !== -1) {
      state.forecastHours = saved.forecastHours;
    }
    if (Array.isArray(saved.decisions)) {
      state.tracker.replaceDecisions(saved.decisions);
    }
    if (saved.department) {
      state.registry.restore(saved.department);
    }
  }

  /* ---------------------------------------------------------------------
     Tabs
     --------------------------------------------------------------------- */

  var TAB_IDS = lab ? ['forecast', 'policy', 'departments', 'lab'] : ['forecast', 'policy', 'departments'];

  function activateTab(key) {
    if (TAB_IDS.indexOf(key) === -1) {
      return;
    }
    TAB_IDS.forEach(function (id) {
      var tab = $('tab-' + id);
      var panel = $('panel-' + id);
      var selected = id === key;
      tab.setAttribute('aria-selected', selected ? 'true' : 'false');
      tab.tabIndex = selected ? 0 : -1;
      panel.hidden = !selected;
      if (selected) {
        panel.classList.remove('panel-enter');
        void panel.offsetWidth;
        panel.classList.add('panel-enter');
      }
    });
    state.activeTab = key;
    writeLabHash();
  }

  function setupTabs() {
    var tabs = TAB_IDS.map(function (id) { return $('tab-' + id); });

    tabs.forEach(function (tab, index) {
      tab.addEventListener('click', function () {
        activateTab(TAB_IDS[index]);
      });
      tab.addEventListener('keydown', function (event) {
        var target = null;
        if (event.key === 'ArrowRight') {
          target = (index + 1) % tabs.length;
        } else if (event.key === 'ArrowLeft') {
          target = (index - 1 + tabs.length) % tabs.length;
        } else if (event.key === 'Home') {
          target = 0;
        } else if (event.key === 'End') {
          target = tabs.length - 1;
        }
        if (target !== null) {
          event.preventDefault();
          activateTab(TAB_IDS[target]);
          tabs[target].focus();
        }
      });
    });
  }

  /* ---------------------------------------------------------------------
     Forecast panel
     --------------------------------------------------------------------- */

  function getSelectedFixture() {
    var checked = document.querySelector('input[name="fixture"]:checked');
    return checked && (checked.value === 'summer' || checked.value === 'winter')
      ? checked.value : 'summer';
  }

  function readForecastHours() {
    var node = $('forecast-hours');
    var value = parseInt(node && node.value, 10);
    return [6, 12, 24, 48].indexOf(value) !== -1 ? value : 12;
  }

  function forecastPeakHeatIndex(hours) {
    var values = (hours || [])
      .map(function (h2) { return h2.heatIndexF; })
      .filter(function (v) { return typeof v === 'number' && Number.isFinite(v); });
    return values.length ? Math.max.apply(null, values) : null;
  }

  function forecastLowestWindChill(hours) {
    var values = (hours || [])
      .map(function (h2) { return h2.windChillF; })
      .filter(function (v) { return typeof v === 'number' && Number.isFinite(v); });
    return values.length ? Math.min.apply(null, values) : null;
  }

  function renderCheckList(listId, badgeId, report) {
    var list = $(listId);
    var badge = $(badgeId);
    list.textContent = '';
    if (!report) {
      badge.textContent = 'No data';
      badge.className = 'check-badge';
      list.appendChild(h('li', { text: 'No verification report is available yet.' }));
      return;
    }
    badge.textContent = report.passCount + ' / ' + report.checkCount + ' passed';
    badge.className = 'check-badge ' + (report.allPassed ? 'pass' : 'fail');
    report.checks.forEach(function (entry) {
      list.appendChild(h('li', { class: entry.passed ? '' : 'fail' }, [
        h('span', null, [
          h('span', { class: 'check-name', text: entry.name }),
          h('span', { class: 'check-detail', text: entry.detail })
        ])
      ]));
    });
  }

  function renderDiagnostics(forecast, fixture, observationCount) {
    var report = forecast.diagnostics;
    renderCheckList('diagnostics-list', 'diagnostics-badge', report);
    var meta = $('diagnostics-meta');
    meta.textContent = '';
    var rows = [
      ['Observations in fixture', String(observationCount)],
      ['Hours computed', String(report.hoursProduced)],
      ['Anchor time', report.anchorTime],
      ['Anchor UTC offset', report.anchorUtcOffset],
      ['Anchor temperature', report.anchorTemperatureF + ' F'],
      ['Anchor wind', report.anchorWindMph + ' mph'],
      ['Humidity saturation clamps', String(report.humidityClampCount)],
      ['Heat index below air temperature', String(report.heatIndexBelowAirTemperatureCount)]
    ];
    rows.forEach(function (pair) {
      meta.appendChild(h('div', null, [
        h('dt', { text: pair[0] }),
        h('dd', { text: pair[1] })
      ]));
    });
  }

  function renderForecast() {
    var fixture = fixtures[state.fixtureKey];
    var observations = fixture.observations;
    var request = engine.explainForecastRequest(observations, { hours: state.forecastHours });
    if (!request.ok) {
      showFormError('forecast-error', 'Forecast refused: ' + request.error);
      $('forecast-results').hidden = true;
      state.forecast = null;
      state.discussion = null;
      announce('Forecast refused. ' + request.error);
      return;
    }
    clearFormError('forecast-error');

    state.forecast = engine.buildHourlyForecast(observations, { hours: state.forecastHours });
    state.discussion = engine.buildDiscussion(state.forecast);
    var hours = state.forecast.hours;
    var anchor = state.forecast.anchor;
    var count = hours.length;
    var includeDates = hours.some(function (hour) { return hour.time.slice(0, 10) !== anchor.time.slice(0, 10); });
    function label(time) { return engine.timeLabel(time, includeDates); }

    var peak = hours.reduce(function (a, b) { return b.temperatureF > a.temperatureF ? b : a; }, hours[0]);
    var coldest = hours.reduce(function (a, b) { return b.temperatureF < a.temperatureF ? b : a; }, hours[0]);
    var peakHi = forecastPeakHeatIndex(hours);
    var minWc = forecastLowestWindChill(hours);
    var peakHiHour = peakHi === null ? null : hours.filter(function (h2) { return h2.heatIndexF === peakHi; })[0];
    var minWcHour = minWc === null ? null : hours.filter(function (h2) { return h2.windChillF === minWc; })[0];

    $('stat-peak-temp').textContent = Math.round(peak.temperatureF) + '°F';
    $('stat-peak-temp-sub').textContent = 'around ' + label(peak.time);

    $('stat-peak-hi').textContent = peakHi === null ? 'Not defined' : Math.round(peakHi) + '°F';
    $('stat-peak-hi-sub').textContent = peakHi === null
      ? 'No hour reaches 80 F in this window'
      : 'around ' + label(peakHiHour.time);

    $('stat-min-wc').textContent = minWc === null ? 'Not defined' : Math.round(minWc) + '°F';
    $('stat-min-wc-sub').textContent = minWc === null
      ? 'No hour meets the 50 F and 3 mph limit'
      : 'around ' + label(minWcHour.time);

    $('stat-sky').textContent = engine.cloudCategory(anchor.cloudCoverPercent);
    $('stat-sky-sub').textContent = anchor.cloudCoverPercent + ' percent cover at the anchor';
    $('provenance-value').textContent = fixture.label;

    var ribbon = $('heat-ribbon');
    var scale = $('ribbon-scale');
    ribbon.textContent = '';
    scale.textContent = '';
    hours.forEach(function (hour, index) {
      var timeText = label(hour.time);
      var cell = h('div', {
        class: 'ribbon-cell',
        title: timeText + ', ' + hour.temperatureF + '°F'
      });
      /* CSSOM property assignment stays inside the CSP; a style attribute would not. */
      cell.style.background = tempColor(hour.temperatureF);
      cell.style.animationDelay = (index * 30) + 'ms';
      ribbon.appendChild(cell);
      scale.appendChild(h('span', { text: engine.hourLabel(hour.time), title: timeText }));
    });

    var ribbonText = 'Ribbon of ' + count + ' forecast hours from '
      + label(hours[0].time) + ' to ' + label(hours[count - 1].time)
      + '. Temperatures range from ' + Math.round(coldest.temperatureF) + ' to '
      + Math.round(peak.temperatureF) + ' degrees Fahrenheit. The hourly table below carries the exact values.';
    $('ribbon-note').textContent = ribbonText;
    $('ribbon-note-visible').textContent = ribbonText;

    var body = $('forecast-table-body');
    body.textContent = '';
    hours.forEach(function (hour) {
      body.appendChild(h('tr', null, [
        h('td', { text: label(hour.time) }),
        h('td', { class: 'num', text: hour.temperatureF + '°' }),
        h('td', { class: 'num', text: hour.dewPointF + '°' }),
        h('td', { class: 'num', text: hour.windSpeedMph + ' mph' + (hour.windDirection ? ' ' + hour.windDirection : '') }),
        h('td', { class: 'num', text: hour.cloudCoverPercent + '%' }),
        h('td', { class: 'num', text: hour.relativeHumidity === null ? 'Not defined' : hour.relativeHumidity + '%' }),
        hour.heatIndexF === null
          ? h('td', { class: 'num none', text: 'Not defined' })
          : h('td', { class: 'num', text: hour.heatIndexF + '°' }),
        hour.windChillF === null
          ? h('td', { class: 'num none', text: 'Not defined' })
          : h('td', { class: 'num', text: hour.windChillF + '°' })
      ]));
    });
    $('forecast-caption').textContent = fixture.label + ' fixture, ' + count
      + ' forecast hours from an anchor at ' + label(anchor.time)
      + ', UTC offset ' + state.forecast.diagnostics.anchorUtcOffset + '. Synthetic data.';

    $('discussion-headline').textContent = state.discussion.headline;
    var sentences = $('discussion-sentences');
    sentences.textContent = '';
    state.discussion.sentences.forEach(function (sentence) {
      sentences.appendChild(h('p', { text: sentence }));
    });
    $('forecast-method').textContent = 'Method: ' + state.forecast.method
      + '. Computed locally from a labeled synthetic fixture. No live data is used.';

    $('forecast-meta').textContent = fixture.label + ', ' + observations.length
      + ' observations, ' + count + ' hour window, anchor at ' + label(anchor.time) + '.';

    renderDiagnostics(state.forecast, fixture, observations.length);
    $('forecast-results').hidden = false;
    announce('Forecast ready for ' + fixture.label + ', ' + count + ' hours, '
      + state.forecast.diagnostics.passCount + ' of ' + state.forecast.diagnostics.checkCount + ' checks passed.');
  }

  function syncWindowControls() {
    document.querySelectorAll('input[name="fixture"]').forEach(function (radio) {
      radio.checked = radio.value === state.fixtureKey;
    });
    $('forecast-hours').value = String(state.forecastHours);
    if (lab) {
      $('lab-fixture').value = state.fixtureKey;
      $('lab-hours').value = String(state.forecastHours);
    }
  }

  function runForecast() {
    state.fixtureKey = getSelectedFixture();
    state.forecastHours = readForecastHours();
    saveState();
    syncWindowControls();
    renderForecast();
    if (lab) {
      renderLab();
      writeLabHash();
    }
  }

  function setupForecast() {
    var radios = document.querySelectorAll('input[name="fixture"]');
    radios.forEach(function (radio) {
      radio.addEventListener('change', runForecast);
    });
    $('forecast-hours').addEventListener('change', runForecast);
    $('run-forecast').addEventListener('click', runForecast);
    $('judge-demo').addEventListener('click', runJudgeDemo);
    syncWindowControls();
    renderForecast();
  }

  /* ---------------------------------------------------------------------
     Judge demo proof card
     --------------------------------------------------------------------- */

  function buildJudgeProof(forecast) {
    var hours = forecast && Array.isArray(forecast.hours) ? forecast.hours : [];
    var peak = hours.length
      ? hours.reduce(function (a, b) { return b.temperatureF > a.temperatureF ? b : a; }, hours[0])
      : null;
    var peakHi = forecastPeakHeatIndex(hours);
    var nwsValue = engine.heatIndex(96, 65);
    var diagnostics = forecast && forecast.diagnostics ? forecast.diagnostics : null;
    var digest = '';
    var digestVerified = false;
    var tamperCaught = false;

    if (lab) {
      var briefResult = lab.buildSafetyBrief(fixtures.summer, fixtures.summer.observations, {
        hours: 12,
        schedule: 'adaptive'
      });
      if (briefResult.ok) {
        digest = briefResult.brief.digest;
        var intact = lab.verifySafetyBrief(briefResult.brief);
        var tampered = lab.tamperSafetyBrief(briefResult.brief);
        digestVerified = !!(intact && intact.ok);
        tamperCaught = !!(tampered && lab.verifySafetyBrief(tampered).ok === false);
      }
    }

    var digestPassed = digestVerified && tamperCaught;
    var passed = !!(peak && peakHi !== null && nwsValue === 121
      && diagnostics && diagnostics.allPassed && digestPassed);

    return {
      passed: passed,
      peakText: peak
        ? peak.temperatureF.toFixed(1) + ' F air, '
          + (peakHi === null ? 'heat index not defined' : Math.round(peakHi) + ' F heat index')
        : 'No summer peak computed',
      nwsText: '96 F at 65 percent recomputes to ' + nwsValue + ' F',
      nwsPassed: nwsValue === 121,
      diagnosticsText: diagnostics
        ? diagnostics.passCount + ' / ' + diagnostics.checkCount + ' passed'
        : 'No diagnostics computed',
      diagnosticsPassed: !!(diagnostics && diagnostics.allPassed),
      tamperText: lab
        ? (digestPassed ? 'intact verified, altered copy caught' : 'digest proof did not pass')
        : 'safety lab unavailable',
      digestPassed: digestPassed,
      digestText: digest ? digest.slice(0, 20) + '...' : 'Unavailable'
    };
  }

  function renderJudgeProof(proof) {
    var status = $('judge-proof-status');
    status.textContent = proof.passed ? 'Proof passed' : 'Proof incomplete';
    status.className = 'check-badge ' + (proof.passed ? 'pass' : 'fail');
    $('judge-proof-empty').hidden = true;
    $('judge-proof-grid').hidden = false;
    $('judge-peak').textContent = proof.peakText;
    $('judge-nws').textContent = proof.nwsText + (proof.nwsPassed ? '' : ' (expected 121 F)');
    $('judge-diagnostics').textContent = proof.diagnosticsText;
    $('judge-tamper').textContent = proof.tamperText;
    $('judge-digest').textContent = proof.digestText;
  }

  function resetJudgeProof() {
    var status = $('judge-proof-status');
    status.textContent = 'Waiting';
    status.className = 'check-badge';
    $('judge-proof-empty').hidden = false;
    $('judge-proof-grid').hidden = true;
  }

  function runJudgeDemo() {
    state.fixtureKey = 'summer';
    state.forecastHours = 12;
    saveState();
    syncWindowControls();
    renderForecast();
    if (lab) {
      renderLab();
      writeLabHash();
    }
    activateTab('forecast');
    var proof = buildJudgeProof(state.forecast);
    renderJudgeProof(proof);
    announce(proof.passed
      ? 'Judge demo proof passed. Summer forecast, heat index check, and tamper check verified.'
      : 'Judge demo proof incomplete. Inspect the proof card for the failing step.');
  }

  /* ---------------------------------------------------------------------
     Policy panel
     --------------------------------------------------------------------- */

  function renderTierLegend() {
    var list = $('tier-legend');
    list.textContent = '';
    policy.listTiers().forEach(function (tier) {
      var range = tier.min === null
        ? 'Below ' + tier.max
        : (tier.max === null ? tier.min + ' and above' : tier.min + ' to under ' + tier.max);
      var actions = h('ul', { class: 'tier-actions' });
      tier.requiredActions.forEach(function (action) {
        actions.appendChild(h('li', { text: action }));
      });
      list.appendChild(h('li', null, [
        tierChip(tier.name, tier.colorKey),
        h('span', { class: 'tier-range', text: 'Heat index ' + range + ' F' }),
        actions
      ]));
    });
  }

  function renderDecisionTypeOptions() {
    var select = $('decision-type');
    select.textContent = '';
    policy.listDecisions().forEach(function (decision) {
      select.appendChild(h('option', { value: decision, text: decision }));
    });
  }

  function renderFeedback(record) {
    $('feedback-empty').hidden = true;
    var body = $('feedback-body');
    body.hidden = false;
    body.textContent = '';

    var tier = policy.listTiers().filter(function (t) { return t.name === record.tier; })[0];
    var actions = tier ? tier.requiredActions : [];
    var actionList = h('ul', { class: 'required-list' });
    actions.forEach(function (action) {
      actionList.appendChild(h('li', { text: action }));
    });

    body.appendChild(h('div', { class: 'verdict-body' }, [
      h('p', { class: 'record-line' }, [
        document.createTextNode(record.date + ' | ' + record.activity + ' | heat index ' + record.heatIndexF + '°F | '),
        tierChip(record.tier, colorKeyFor(record.tier))
      ]),
      h('p', { class: 'verdict-line' + (record.compliance === 'Needs Review' ? ' flag' : ''), text: record.message }),
      h('p', { class: 'record-line', text: 'Rule reason: ' + record.reason + '. Required actions at this tier:' }),
      actionList,
      h('p', { class: 'record-line', text: 'Status recorded as ' + record.compliance + '. ' + (record.notes ? 'Notes: ' + record.notes + '.' : '') })
    ]));
  }

  function renderDecisionTable() {
    var body = $('decision-table-body');
    body.textContent = '';
    var decisions = state.tracker.getDecisions().slice().reverse();
    $('decision-empty').hidden = decisions.length > 0;
    decisions.forEach(function (record) {
      body.appendChild(h('tr', null, [
        h('td', { text: record.date }),
        h('td', { text: record.department }),
        h('td', { text: record.activity }),
        h('td', { class: 'num', text: record.heatIndexF + '°' }),
        h('td', null, [tierChip(record.tier, colorKeyFor(record.tier))]),
        h('td', { text: record.decision }),
        h('td', { text: record.compliance }),
        h('td', { text: record.notes || '' })
      ]));
    });
  }

  function renderEscalations() {
    var list = $('escalation-list');
    list.textContent = '';
    var escalations = state.tracker.getEscalations();
    if (!escalations.length) {
      list.appendChild(h('li', { class: 'calm', text: 'No escalations recorded yet. When conditions climb a tier between decisions, the jump is recorded here.' }));
      return;
    }
    escalations.forEach(function (escalation) {
      list.appendChild(h('li', {
        text: escalation.date + ': ' + escalation.from + ' rose to ' + escalation.to
          + ' during ' + escalation.activity + ' (' + escalation.department + ').'
      }));
    });
  }

  function renderPolicyStats() {
    var summary = state.tracker.getSummary();
    $('stat-decisions').textContent = String(summary.decisionCount);
    $('stat-flagged').textContent = String(summary.flaggedCount);
    $('stat-escalations').textContent = String(summary.escalationCount);
    $('stat-span').textContent = summary.firstDate
      ? 'From ' + summary.firstDate + ' to ' + summary.lastDate + ', highest tier ' + summary.highestTier
      : 'Across the season';
    renderCheckList('policy-verify-list', 'policy-verify-badge', state.tracker.verify());
  }

  function refreshDepartmentSelects() {
    var departments = state.registry.listDepartments();

    var decisionSelect = $('decision-department');
    var previous = decisionSelect.value;
    decisionSelect.textContent = '';
    decisionSelect.appendChild(h('option', { value: 'Unassigned', text: 'Unassigned' }));
    departments.forEach(function (department) {
      decisionSelect.appendChild(h('option', { value: department.name, text: department.name }));
    });
    if (previous && Array.prototype.some.call(decisionSelect.children || [], function (o) { return o.value === previous; })) {
      decisionSelect.value = previous;
    }

    [['member-department', 'Add a department first'], ['season-department', 'Add a department first']]
      .forEach(function (pair) {
        var select = $(pair[0]);
        select.textContent = '';
        if (!departments.length) {
          select.appendChild(h('option', { value: '', text: pair[1] }));
        } else {
          departments.forEach(function (department) {
            select.appendChild(h('option', { value: department.id, text: department.name }));
          });
        }
      });
  }

  function showFeedbackError(message) {
    $('feedback-empty').hidden = true;
    var body = $('feedback-body');
    body.hidden = false;
    body.textContent = '';
    body.appendChild(h('p', { class: 'verdict-line flag', text: message }));
  }

  function setupPolicy() {
    renderTierLegend();
    renderDecisionTypeOptions();
    renderDecisionTable();
    renderEscalations();
    renderPolicyStats();

    $('use-forecast-peak').addEventListener('change', function (event) {
      $('decision-hi').disabled = event.target.checked;
    });

    $('decision-form').addEventListener('submit', function (event) {
      event.preventDefault();
      var heatIndexF;
      if ($('use-forecast-peak').checked) {
        if (!state.forecast) {
          showFeedbackError('Run the forecast once, then log the decision.');
          return;
        }
        heatIndexF = forecastPeakHeatIndex(state.forecast.hours);
        if (heatIndexF === null) {
          showFeedbackError('The current forecast window never defines a heat index. Enter a reading instead.');
          return;
        }
      } else {
        heatIndexF = parseFloat($('decision-hi').value);
        if (!Number.isFinite(heatIndexF)) {
          showFeedbackError('Enter a heat index reading, or check the forecast peak box.');
          return;
        }
      }

      var input = {
        date: $('decision-date').value,
        department: $('decision-department').value,
        activity: $('decision-activity').value,
        heatIndexF: heatIndexF,
        decision: $('decision-type').value,
        notes: $('decision-notes').value
      };

      try {
        var record = state.tracker.addDecision(input);
        renderFeedback(record);
        renderDecisionTable();
        renderEscalations();
        renderPolicyStats();
        saveState();
        announce('Decision logged at ' + record.tier + '. ' + record.message);
      } catch (err) {
        showFeedbackError(err.message);
      }
    });

    $('export-csv').addEventListener('click', function () {
      downloadFile('stemergent-heat-policy-summary.csv', state.tracker.exportCsv(), 'text/csv');
      announce('CSV summary downloaded.');
    });

    $('export-json').addEventListener('click', function () {
      downloadFile('stemergent-heat-policy-summary.json', state.tracker.exportJson(), 'application/json');
      announce('JSON summary downloaded.');
    });

    $('clear-data').addEventListener('click', function () {
      var sure = window.confirm('Clear all stored decisions, departments, and calendars from this browser?');
      if (!sure) {
        return;
      }
      try {
        window.localStorage.removeItem(STORAGE_KEY);
      } catch (err) {
        /* Nothing stored in the first place. */
      }
      state.tracker = policy.createTracker();
      state.registry = departmentModule.createRegistry();
      state.fixtureKey = 'summer';
      state.forecastHours = 12;
      state.labSchedule = 'adaptive';
      document.querySelectorAll('input[name="fixture"]').forEach(function (radio) {
        radio.checked = radio.value === 'summer';
      });
      $('forecast-hours').value = '12';
      $('use-forecast-peak').checked = false;
      $('decision-hi').disabled = false;
      renderForecast();
      if (lab) {
        renderLab();
        writeLabHash();
      }
      renderDecisionTable();
      renderEscalations();
      renderPolicyStats();
      renderDepartments();
      renderMembers();
      renderSeasons();
      renderRoleOptions();
      refreshDepartmentSelects();
      $('feedback-empty').hidden = false;
      $('feedback-body').hidden = true;
      resetJudgeProof();
      announce('Stored data cleared.');
    });
  }

  /* ---------------------------------------------------------------------
     Departments panel
     --------------------------------------------------------------------- */

  function renderDepartments() {
    var list = $('department-list');
    list.textContent = '';
    var departments = state.registry.listDepartments();
    if (!departments.length) {
      list.appendChild(h('li', { text: 'No departments yet. Add the first one above.' }));
      return;
    }
    departments.forEach(function (department) {
      list.appendChild(h('li', null, [
        h('span', { class: 'dept-name', text: department.name }),
        h('span', { class: 'dept-meta', text: department.memberCount + (department.memberCount === 1 ? ' member' : ' members') }),
        department.description ? h('span', { class: 'dept-desc', text: department.description }) : null
      ]));
    });
  }

  function renderMembers() {
    var list = $('member-list');
    list.textContent = '';
    var members = state.registry.listMembers();
    if (!members.length) {
      list.appendChild(h('li', { text: 'No members yet. Add one with a department and role.' }));
      return;
    }
    members.forEach(function (member) {
      list.appendChild(h('li', null, [
        h('span', { class: 'dept-name', text: member.name }),
        tierChip(member.roleName, ''),
        h('span', { class: 'dept-meta', text: member.departmentName + ' | ' + member.permissions.join(', ') })
      ]));
    });
  }

  function renderSeasons() {
    var list = $('season-list');
    list.textContent = '';
    var seasons = state.registry.listSeasons();
    if (!seasons.length) {
      list.appendChild(h('li', { text: 'No season calendars yet. Add one with a start and end date.' }));
      return;
    }
    var today = todayLocal();
    seasons.forEach(function (season) {
      var active = state.registry.isDateActive(season.id, today);
      list.appendChild(h('li', null, [
        h('span', { class: 'dept-name', text: season.name }),
        h('span', { class: 'dept-meta', text: season.departmentName + ' | ' + season.startDate + ' to ' + season.endDate }),
        h('span', { class: 'dept-meta', text: season.blackoutDates.length + ' blackout dates' }),
        active ? tierChip('Active today', 'moss') : null
      ]));
    });
  }

  function renderRoleOptions() {
    var select = $('member-role');
    select.textContent = '';
    state.registry.listRoles().forEach(function (role) {
      select.appendChild(h('option', { value: role.id, text: role.name }));
    });
  }

  function setupDepartments() {
    $('department-form').addEventListener('submit', function (event) {
      event.preventDefault();
      var result = state.registry.addDepartment(
        $('department-name').value,
        $('department-description').value
      );
      if (!result.ok) {
        showFormError('department-error', result.error);
        return;
      }
      clearFormError('department-error');
      $('department-name').value = '';
      $('department-description').value = '';
      renderDepartments();
      refreshDepartmentSelects();
      saveState();
      announce('Department ' + result.department.name + ' added.');
    });

    $('member-form').addEventListener('submit', function (event) {
      event.preventDefault();
      var result = state.registry.addMember(
        $('member-name').value,
        $('member-department').value,
        $('member-role').value
      );
      if (!result.ok) {
        showFormError('member-error', result.error);
        return;
      }
      clearFormError('member-error');
      $('member-name').value = '';
      renderMembers();
      renderDepartments();
      saveState();
      announce('Member ' + result.member.name + ' added.');
    });

    $('season-form').addEventListener('submit', function (event) {
      event.preventDefault();
      var blackouts = $('season-blackouts').value
        .split(',')
        .map(function (s) { return s.trim(); })
        .filter(Boolean);
      var result = state.registry.addSeason({
        name: $('season-name').value,
        departmentId: $('season-department').value,
        startDate: $('season-start').value,
        endDate: $('season-end').value,
        blackoutDates: blackouts
      });
      if (!result.ok) {
        showFormError('season-error', result.error);
        return;
      }
      clearFormError('season-error');
      $('season-name').value = '';
      $('season-blackouts').value = '';
      renderSeasons();
      saveState();
      announce('Season calendar ' + result.season.name + ' added.');
    });

    renderDepartments();
    renderMembers();
    renderSeasons();
    renderRoleOptions();
  }

  /* ---------------------------------------------------------------------
     Safety envelope lab panel
     --------------------------------------------------------------------- */

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var TIER_RANK_COLORS = ['#6ccb9a', '#f2b134', '#f4865b', '#ff8b8b', '#e04848'];

  function svgEl(tag, attrs, children) {
    var node = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (key) {
        var value = attrs[key];
        if (value === null || value === undefined) {
          return;
        }
        if (key === 'text') {
          node.textContent = String(value);
        } else {
          node.setAttribute(key, String(value));
        }
      });
    }
    (children || []).forEach(function (child) {
      if (child !== null && child !== undefined) {
        node.appendChild(child);
      }
    });
    return node;
  }

  function labAllowed() {
    return {
      fixtures: ['summer', 'winter'],
      hours: [6, 12, 24, 48],
      schedules: lab.SCHEDULES.map(function (schedule) { return schedule.key; }),
      tabs: TAB_IDS.slice()
    };
  }

  function labStatePayload() {
    return {
      f: state.fixtureKey,
      h: state.forecastHours,
      s: state.labSchedule,
      t: state.activeTab
    };
  }

  function labHash() {
    return lab ? lab.encodeLabHash(labStatePayload(), labAllowed()) : null;
  }

  function shareLink() {
    var encoded = labHash();
    if (!encoded) { return ''; }
    var base = window.location && typeof window.location.href === 'string'
      ? window.location.href.split('#')[0]
      : '';
    return base + encoded;
  }

  function writeLabHash() {
    if (!lab || !window.history || !window.location) {
      return;
    }
    var encoded = labHash();
    if (!encoded) {
      return;
    }
    try {
      window.history.replaceState(null, '', encoded);
    } catch (err) {
      /* Some contexts refuse replaceState; the link field still carries the hash. */
    }
  }

  function applyHash(hash) {
    if (!lab) {
      return false;
    }
    var decoded = lab.decodeLabHash(hash, labAllowed());
    if (!decoded) {
      return false;
    }
    state.fixtureKey = decoded.f;
    state.forecastHours = decoded.h;
    state.labSchedule = decoded.s;
    syncWindowControls();
    renderForecast();
    renderLab();
    activateTab(decoded.t);
    saveState();
    return true;
  }

  function applyHashFromLocation() {
    if (!lab || !window.location || typeof window.location.hash !== 'string') {
      return false;
    }
    var decoded = lab.decodeLabHash(window.location.hash, labAllowed());
    if (!decoded) {
      return false;
    }
    state.fixtureKey = decoded.f;
    state.forecastHours = decoded.h;
    state.labSchedule = decoded.s;
    state.activeTab = decoded.t;
    return true;
  }

  function tierRankColor(rank) {
    return TIER_RANK_COLORS[rank] || '#7e93a8';
  }

  function apparentLabelFor(hour) {
    var kind = lab.apparentKindForHour(hour) || 'No reading';
    var value = lab.apparentForHour(hour);
    return { kind: kind, value: value };
  }

  function renderScheduleTable(report) {
    var body = $('lab-schedule-body');
    body.textContent = '';
    var includeDates = report.hours >= 24;
    report.rows.forEach(function (row) {
      var pick = h('button', {
        class: 'lab-pick',
        type: 'button',
        'aria-pressed': row.key === state.labSchedule ? 'true' : 'false',
        text: row.label
      });
      pick.addEventListener('click', function () {
        state.labSchedule = row.key;
        saveState();
        renderLab();
        writeLabHash();
        announce('Schedule ' + row.label + ' selected.');
      });
      var tr = h('tr', { class: row.key === state.labSchedule ? 'lab-row-active' : '' }, [
        h('td', null, [pick]),
        h('td', { class: 'num', text: String(row.scheduledHours) }),
        h('td', { class: 'num', text: row.peakApparentF === null ? 'No hours' : row.peakApparentF + '°' }),
        h('td', { class: 'num', text: row.lowestApparentF === null ? 'No hours' : row.lowestApparentF + '°' }),
        h('td', null, [row.worstTier ? tierChip(row.worstTier.name, row.worstTier.colorKey) : h('span', { class: 'none', text: 'No hours' })]),
        h('td', { class: 'num', text: row.compliantHours + ' / ' + row.scheduledHours }),
        h('td', { class: 'num', text: String(row.escalationJumps) }),
        h('td', {
          class: 'num',
          text: row.safeWindows.length
            ? row.safeWindows.map(function (w) {
              return engine.timeLabel(w.startTime, includeDates) + ' to ' + engine.timeLabel(w.endTime, includeDates);
            }).join('; ')
            : 'None'
        })
      ]);
      body.appendChild(tr);
    });
    var fixture = fixtures[state.fixtureKey];
    $('lab-schedule-caption').textContent = fixture.label + ', ' + report.hours
      + ' forecast hours from an anchor at ' + engine.timeLabel(report.anchorTime, false)
      + ', UTC offset ' + report.utcOffset + '. Synthetic data.';
  }

  function renderLabChart(report) {
    var chart = $('lab-chart');
    chart.textContent = '';
    var hours = report.forecast.hours;
    var W = 760;
    var H = 280;
    var m = { l: 46, r: 14, t: 12, b: 40 };
    var plotW = W - m.l - m.r;
    var plotH = H - m.t - m.b;

    var apparent = hours.map(apparentLabelFor);
    var values = apparent.map(function (a) { return a.value === null ? 0 : a.value; });
    var lo = Math.floor((Math.min.apply(null, values) - 4) / 5) * 5;
    var hi = Math.ceil((Math.max.apply(null, values) + 4) / 5) * 5;
    if (hi <= lo) { hi = lo + 10; }
    function x(i) { return m.l + (hours.length === 1 ? plotW / 2 : (i / (hours.length - 1)) * plotW); }
    function y(v) { return m.t + plotH - ((v - lo) / (hi - lo)) * plotH; }

    var selectedRow = report.rows.filter(function (row) { return row.key === state.labSchedule; })[0];
    var practiceTimes = {};
    if (selectedRow) {
      selectedRow.blocks.forEach(function (block) {
        var inside = false;
        hours.forEach(function (hour, i) {
          if (hour.time === block.startTime) { inside = true; }
          if (inside) { practiceTimes[i] = true; }
          if (hour.time === block.endTime) { inside = false; }
        });
      });
    }

    var bands = [
      { rank: 0, top: 80 }, { rank: 1, top: 90 }, { rank: 2, top: 103 },
      { rank: 3, top: 125 }, { rank: 4, top: Infinity }
    ];
    var prevTop = -Infinity;
    bands.forEach(function (band) {
      var bandBottom = Math.max(lo, prevTop);
      var bandTop = Math.min(hi, band.top);
      if (bandTop > bandBottom) {
        chart.appendChild(svgEl('rect', {
          x: m.l, y: y(bandTop), width: plotW, height: y(bandBottom) - y(bandTop),
          fill: tierRankColor(band.rank), 'fill-opacity': '0.08'
        }));
      }
      prevTop = band.top;
      if (band.top !== Infinity && band.top > lo && band.top < hi) {
        chart.appendChild(svgEl('line', {
          x1: m.l, x2: m.l + plotW, y1: y(band.top), y2: y(band.top),
          stroke: tierRankColor(band.rank), 'stroke-opacity': '0.45', 'stroke-dasharray': '4 4'
        }));
        chart.appendChild(svgEl('text', {
          x: m.l + plotW + 2, y: y(band.top) + 3, 'font-size': '9', fill: tierRankColor(band.rank),
          text: String(band.top)
        }));
      }
    });

    var step = Math.max(1, Math.ceil(hours.length / 8));
    hours.forEach(function (hour, i) {
      var a = apparent[i];
      var value = a.value === null ? 0 : a.value;
      if (i > 0) {
        var prev = apparent[i - 1].value === null ? 0 : apparent[i - 1].value;
        chart.appendChild(svgEl('line', {
          x1: x(i - 1), y1: y(prev), x2: x(i), y2: y(value),
          stroke: '#4fd1c5', 'stroke-width': '1.6', 'stroke-opacity': '0.75'
        }));
      }
      if (i % step === 0 || i === hours.length - 1) {
        chart.appendChild(svgEl('text', {
          x: x(i), y: H - m.b + 18, 'text-anchor': 'middle',
          text: engine.hourLabel(hour.time)
        }));
      }
    });

    var includeDates = report.hours >= 24;
    hours.forEach(function (hour, i) {
      var a = apparent[i];
      var value = a.value === null ? 0 : a.value;
      var rank = policy.tierFor(value) ? policy.tierFor(value).rank : null;
      var title = engine.timeLabel(hour.time, includeDates) + ': apparent ' + value + ' F ('
        + a.kind + '), ' + (rank === null ? 'no tier' : policy.tierFor(value).name);
      var dot = svgEl('circle', {
        cx: x(i), cy: y(value), r: practiceTimes[i] ? 6 : 4,
        fill: rank === null ? '#7e93a8' : tierRankColor(rank),
        stroke: practiceTimes[i] ? '#4fd1c5' : '#0d1621',
        'stroke-width': practiceTimes[i] ? '2' : '1',
        tabindex: '0', focusable: 'true'
      }, [svgEl('title', { text: title })]);
      dot.setAttribute('aria-label', title);
      dot.addEventListener('focus', function () {
        $('lab-chart-detail').textContent = title;
      });
      dot.addEventListener('mouseover', function () {
        $('lab-chart-detail').textContent = title;
      });
      chart.appendChild(dot);
    });

    var desc = 'Apparent temperature chart of ' + hours.length + ' forecast hours from '
      + engine.timeLabel(hours[0].time, includeDates) + ' to '
      + engine.timeLabel(hours[hours.length - 1].time, includeDates) + ', ranging '
      + Math.round(Math.min.apply(null, values)) + ' to ' + Math.round(Math.max.apply(null, values))
      + ' F against the five policy tier bands.';
    $('lab-chart-desc').textContent = desc;
  }

  function renderLabMatrix() {
    var matrix = $('lab-matrix');
    matrix.textContent = '';
    var envelope = lab.heatEnvelope();
    var W = 760;
    var H = 470;
    var m = { l: 52, r: 14, t: 14, b: 44 };
    var plotW = W - m.l - m.r;
    var plotH = H - m.t - m.b;
    var cols = envelope.temps.length;
    var rows = envelope.rhs.length;
    var cw = plotW / cols;
    var ch = plotH / rows;

    /* Rows render hottest humidity on top so the matrix reads like a chart. */
    var ordered = envelope.rows.slice().reverse();
    ordered.forEach(function (row, ri) {
      row.cells.forEach(function (cell, ci) {
        var cx = m.l + ci * cw;
        var cy = m.t + ri * ch;
        var fill = cell.tierRank === null ? '#22313f' : tierRankColor(cell.tierRank);
        var attrs = {
          x: cx + 1, y: cy + 1, width: cw - 2, height: ch - 2,
          fill: fill, 'fill-opacity': cell.tierRank === null ? '0.7' : '0.85',
          tabindex: '0', focusable: 'true'
        };
        if (cell.branchKey === 'steadman') {
          attrs.stroke = '#e9f0f6';
          attrs['stroke-dasharray'] = '3 3';
          attrs['stroke-opacity'] = '0.5';
        }
        var title = 'Air ' + cell.t + ' F, humidity ' + cell.rh + '%: heat index '
          + (cell.value === null ? 'not defined' : cell.value + ' F')
          + ', ' + (cell.branch || 'outside the NWS window')
          + ', tier ' + (cell.tierName || 'none')
          + (cell.belowAirTemperature ? ', reads below air temperature' : '');
        var rect = svgEl('rect', attrs, [svgEl('title', { text: title })]);
        rect.setAttribute('aria-label', title);
        rect.addEventListener('focus', function () {
          $('lab-matrix-detail').textContent = title;
        });
        rect.addEventListener('mouseover', function () {
          $('lab-matrix-detail').textContent = title;
        });
        matrix.appendChild(rect);
      });
      /* Exact one degree tier edges as tick marks on the row's top edge. */
      row.tierEdges.forEach(function (edge) {
        if (edge.t === null) { return; }
        var ex = m.l + ((edge.t - envelope.domain.tMin) / (envelope.domain.tMax - envelope.domain.tMin)) * plotW;
        matrix.appendChild(svgEl('line', {
          x1: ex, x2: ex, y1: m.t + ri * ch, y2: m.t + ri * ch + 6,
          stroke: '#e9f0f6', 'stroke-width': '1.4', 'stroke-opacity': '0.85'
        }));
      });
      matrix.appendChild(svgEl('text', {
        x: m.l - 8, y: m.t + ri * ch + ch / 2 + 3, 'text-anchor': 'end',
        text: String(row.rh) + '%'
      }));
    });
    envelope.temps.forEach(function (temp, ci) {
      matrix.appendChild(svgEl('text', {
        x: m.l + ci * cw + cw / 2, y: H - m.b + 18, 'text-anchor': 'middle',
        text: String(temp)
      }));
    });
    $('lab-matrix-desc').textContent = 'Heat index matrix across air temperatures '
      + envelope.domain.tMin + ' to ' + envelope.domain.tMax + ' F and relative humidity '
      + envelope.domain.rMin + ' to ' + envelope.domain.rMax
      + ' percent. Colors mark the five policy tiers and dashed cells mark the Steadman branch.';
  }

  function renderLabBrief(briefResult) {
    var meta = $('lab-brief-meta');
    meta.textContent = '';
    if (!briefResult.ok) {
      $('lab-digest').textContent = 'Unavailable';
      return;
    }
    var brief = briefResult.brief;
    var rows = [
      ['Fixture', brief.fixture.label],
      ['Window', brief.window.hoursRequested + ' h from ' + brief.window.anchorTime + ' (' + brief.window.utcOffset + ')'],
      ['Selected schedule', brief.selectedSchedule],
      ['Forecast diagnostics', brief.diagnostics.passCount + ' / ' + brief.diagnostics.checkCount + ' passed'],
      ['Envelope cells', String(brief.envelopeSummary.heat.cells + brief.envelopeSummary.cold.cells)]
    ];
    rows.forEach(function (pair) {
      meta.appendChild(h('div', null, [
        h('dt', { text: pair[0] }),
        h('dd', { text: pair[1] })
      ]));
    });
    $('lab-digest').textContent = brief.digest;
    var link = shareLink();
    $('lab-share-field').value = link;
  }

  function renderSelfTests() {
    renderCheckList('lab-selftest-list', 'lab-selftest-badge', lab.runSelfTests());
  }

  function renderLab() {
    if (!lab) {
      return;
    }
    var fixture = fixtures[state.fixtureKey];
    var report = lab.compareSchedules(fixture.observations, { hours: state.forecastHours });
    if (!report.ok) {
      $('lab-meta').textContent = 'Lab refused: ' + report.error;
      return;
    }
    renderScheduleTable(report);
    renderLabChart(report);
    renderLabMatrix();
    renderLabBrief(lab.cachedSafetyBrief(fixture, fixture.observations, {
      hours: state.forecastHours,
      schedule: state.labSchedule
    }));
    renderSelfTests();
    $('lab-meta').textContent = fixture.label + ', ' + fixture.observations.length
      + ' observations, ' + report.hours + ' hour window, ' + report.rows.length
      + ' schedules compared.';
  }

  function setVerifyStatus(message, ok) {
    var node = $('lab-verify-status');
    node.textContent = message;
    node.className = 'lab-detail ' + (ok === null ? '' : (ok ? 'ok' : 'fail'));
  }

  function currentBrief() {
    var fixture = fixtures[state.fixtureKey];
    var result = lab.cachedSafetyBrief(fixture, fixture.observations, {
      hours: state.forecastHours,
      schedule: state.labSchedule
    });
    return result.ok ? result.brief : null;
  }

  function copyShareLink() {
    var text = shareLink();
    if (!text) {
      setVerifyStatus('No share link is available.', false);
      return;
    }
    var field = $('lab-share-field');
    field.value = text;
    function done(ok) {
      if (ok) {
        setVerifyStatus('Share link copied to the clipboard.', true);
        announce('Share link copied.');
      } else {
        if (typeof field.focus === 'function') { field.focus(); }
        if (typeof field.select === 'function') { field.select(); }
        setVerifyStatus('Clipboard unavailable; the link is selected in the field instead.', true);
      }
    }
    try {
      var clip = window.navigator && window.navigator.clipboard;
      if (clip && typeof clip.writeText === 'function') {
        var attempt = clip.writeText(text);
        if (attempt && typeof attempt.then === 'function') {
          attempt.then(function () { done(true); }, function () { done(false); });
        } else {
          done(true);
        }
      } else {
        done(false);
      }
    } catch (err) {
      done(false);
    }
  }

  function setupLab() {
    if (!lab) {
      return;
    }
    $('lab-fixture').addEventListener('change', function () {
      state.fixtureKey = $('lab-fixture').value === 'winter' ? 'winter' : 'summer';
      saveState();
      syncWindowControls();
      renderForecast();
      renderLab();
      writeLabHash();
      announce('Lab fixture switched to ' + fixtures[state.fixtureKey].label + '.');
    });
    $('lab-hours').addEventListener('change', function () {
      var value = parseInt($('lab-hours').value, 10);
      state.forecastHours = [6, 12, 24, 48].indexOf(value) !== -1 ? value : 12;
      saveState();
      syncWindowControls();
      renderForecast();
      renderLab();
      writeLabHash();
      announce('Lab horizon set to ' + state.forecastHours + ' hours.');
    });
    $('lab-run').addEventListener('click', function () {
      renderForecast();
      renderLab();
      writeLabHash();
      announce('Lab recomputed for ' + fixtures[state.fixtureKey].label + '.');
    });
    $('lab-export-json').addEventListener('click', function () {
      var brief = currentBrief();
      if (brief) {
        downloadFile('stemergent-safety-brief.json', lab.exportBriefJson(brief), 'application/json');
        announce('Safety brief JSON downloaded.');
      }
    });
    $('lab-export-csv').addEventListener('click', function () {
      var brief = currentBrief();
      if (brief) {
        downloadFile('stemergent-safety-brief.csv', lab.exportBriefCsv(brief), 'text/csv');
        announce('Safety brief CSV downloaded.');
      }
    });
    $('lab-export-md').addEventListener('click', function () {
      var brief = currentBrief();
      if (brief) {
        downloadFile('stemergent-safety-brief.md', lab.exportBriefMarkdown(brief), 'text/markdown');
        announce('Safety brief Markdown downloaded.');
      }
    });
    $('lab-copy-link').addEventListener('click', copyShareLink);
    $('lab-verify').addEventListener('click', function () {
      var brief = currentBrief();
      if (!brief) {
        setVerifyStatus('No brief is available to verify.', false);
        return;
      }
      var result = lab.verifySafetyBrief(brief);
      setVerifyStatus(result.ok
        ? 'Digest verified: the payload is intact (' + result.computedDigest.slice(0, 16) + '...).'
        : 'Verification failed: ' + result.reason + '.', result.ok);
      announce(result.ok ? 'Digest verified.' : 'Digest verification failed.');
    });
    $('lab-tamper').addEventListener('click', function () {
      var brief = currentBrief();
      if (!brief) {
        setVerifyStatus('No brief is available to tamper with.', false);
        return;
      }
      var tampered = lab.tamperSafetyBrief(brief);
      var result = lab.verifySafetyBrief(tampered);
      setVerifyStatus(result.ok
        ? 'Tamper demo failed: the altered copy still verified.'
        : 'Tamper check caught the altered payload: ' + result.reason + '.', !result.ok);
      announce('Tamper demo complete.');
    });
    $('lab-selftest-run').addEventListener('click', function () {
      renderSelfTests();
      var badge = $('lab-selftest-badge');
      announce('Self-tests finished: ' + badge.textContent + '.');
    });
    syncWindowControls();
    renderLab();
  }

  /* ---------------------------------------------------------------------
     Init
     --------------------------------------------------------------------- */

  loadState();
  var hashApplied = applyHashFromLocation();
  setupTabs();
  setupForecast();
  refreshDepartmentSelects();
  setupPolicy();
  setupDepartments();
  if (lab) {
    setupLab();
  } else {
    var labTab = $('tab-lab');
    if (labTab) {
      labTab.hidden = true;
      labTab.setAttribute('aria-hidden', 'true');
      labTab.tabIndex = -1;
    }
    var labPanel = $('panel-lab');
    if (labPanel) {
      labPanel.hidden = true;
    }
  }
  activateTab(hashApplied ? state.activeTab : 'forecast');
  $('decision-date').value = todayLocal();

  /* A read only inspection hook used by the DOM wiring tests. */
  window.StemergentApp = {
    getState: function () { return state; },
    runForecast: runForecast,
    activateTab: activateTab,
    renderPolicyStats: renderPolicyStats,
    applyHash: applyHash,
    labHash: labHash,
    renderLab: renderLab
  };
})();
