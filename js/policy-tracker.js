/*
 * STEMergent heat policy tracker.
 *
 * Pure logic for heat safety policy tiers, decision logging, compliance
 * checks, escalation history, and exportable summaries. Tier bands are
 * modeled on the National Weather Service heat risk categories. They are an
 * educational planning aid, not official UIL rule text.
 *
 * This module imports nothing. It is used by the UI layer only.
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.StemergentPolicy = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var TIERS = [
    {
      name: 'Normal Operations',
      min: -Infinity,
      max: 80,
      rank: 0,
      colorKey: 'moss',
      requiredActions: [
        'Water available at all activity areas'
      ]
    },
    {
      name: 'Caution',
      min: 80,
      max: 90,
      rank: 1,
      colorKey: 'gold',
      requiredActions: [
        'Water available at all activity areas',
        'Rest breaks at least every 30 minutes',
        'Watch participants for early heat stress signs'
      ]
    },
    {
      name: 'Extreme Caution',
      min: 90,
      max: 103,
      rank: 2,
      colorKey: 'amber',
      requiredActions: [
        'Water available at all activity areas',
        'Rest breaks at least every 30 minutes',
        'Shorten continuous outdoor exertion',
        'Shade or a cooling area open and staffed'
      ]
    },
    {
      name: 'Danger',
      min: 103,
      max: 125,
      rank: 3,
      colorKey: 'heat',
      requiredActions: [
        'Limit outdoor activity to 30 minutes or move indoors',
        'Schedule heavy exertion before 10 AM or after 7 PM',
        'Water available at all activity areas',
        'Shade or a cooling area open and staffed',
        'Cooling station ready for any heat distress signs'
      ]
    },
    {
      name: 'Extreme Danger',
      min: 125,
      max: Infinity,
      rank: 4,
      colorKey: 'alert',
      requiredActions: [
        'Cancel outdoor activity or move it indoors',
        'Follow the indoor modification plan',
        'Recheck conditions before any rescheduling'
      ]
    }
  ];

  var DECISIONS = [
    'Full Outdoor Activity',
    'Modified Outdoor Activity',
    'Moved Indoors',
    'Postponed',
    'Canceled'
  ];

  var DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
  var MIN_HEAT_INDEX_F = -80;
  var MAX_HEAT_INDEX_F = 200;

  /* Text field caps mirror the maxlength limits on the decision form. */
  var MAX_ACTIVITY_CHARS = 120;
  var MAX_NOTES_CHARS = 240;
  var MAX_DEPARTMENT_CHARS = 80;

  /* Records are JSON safe; a deep copy keeps callers off internal state. */
  function copyOf(value) {
    return JSON.parse(JSON.stringify(value));
  }

  /*
   * A real calendar day in the four digit year range. The ISO calendar
   * probe uses setUTCFullYear because Date.UTC maps years 0 through 99 into
   * 1900 through 1999, which used to let strings like 0000-01-01 pass as a
   * valid date.
   */
  function isValidDate(dateString) {
    if (typeof dateString !== 'string') {
      return false;
    }
    var match = DATE_PATTERN.exec(dateString);
    if (!match) {
      return false;
    }
    var year = parseInt(match[1], 10);
    var month = parseInt(match[2], 10);
    var day = parseInt(match[3], 10);
    if (year < 1000 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) {
      return false;
    }
    var probe = new Date(0);
    probe.setUTCFullYear(year, month - 1, day);
    probe.setUTCHours(0, 0, 0, 0);
    return probe.getUTCFullYear() === year
      && probe.getUTCMonth() === month - 1
      && probe.getUTCDate() === day;
  }

  function tierFor(heatIndexF) {
    if (typeof heatIndexF !== 'number' || !Number.isFinite(heatIndexF)) {
      return null;
    }
    for (var i = 0; i < TIERS.length; i++) {
      if (heatIndexF >= TIERS[i].min && heatIndexF < TIERS[i].max) {
        return TIERS[i];
      }
    }
    /* Every finite number is inside the open ended first or last band. */
    return null;
  }

  function isValidReading(value) {
    return typeof value === 'number' && Number.isFinite(value)
      && value >= MIN_HEAT_INDEX_F && value <= MAX_HEAT_INDEX_F;
  }

  function tierByName(name) {
    for (var i = 0; i < TIERS.length; i++) {
      if (TIERS[i].name === name) {
        return TIERS[i];
      }
    }
    return null;
  }

  /*
   * Checks a decision against its tier. Full outdoor activity is flagged at
   * Extreme Caution and above; modified outdoor activity is flagged only at
   * Extreme Danger; moving indoors, postponing, and canceling are always
   * compliant. Returns a verdict object with a plain language message.
   */
  function validateDecision(tierName, decision) {
    var tier = tierByName(tierName);
    if (!tier) {
      return { compliant: false, message: 'Unknown tier, so the decision needs review.', reason: 'unknown tier' };
    }
    if (DECISIONS.indexOf(decision) === -1) {
      return { compliant: false, message: 'Unknown decision type, so the entry needs review.', reason: 'unknown decision' };
    }
    if (decision === 'Full Outdoor Activity') {
      if (tier.rank <= 1) {
        return { compliant: true, message: 'Full outdoor activity fits the ' + tier.name + ' tier.', reason: 'within tier' };
      }
      return {
        compliant: false,
        message: 'Full outdoor activity is flagged at ' + tier.name + '. Shorten exposure or move indoors.',
        reason: 'full outdoor above caution'
      };
    }
    if (decision === 'Modified Outdoor Activity') {
      if (tier.rank <= 3) {
        return { compliant: true, message: 'Modified outdoor activity fits the ' + tier.name + ' tier.', reason: 'within tier' };
      }
      return {
        compliant: false,
        message: 'Modified outdoor activity is flagged at ' + tier.name + '. Cancel or move indoors.',
        reason: 'modified outdoor at extreme danger'
      };
    }
    return {
      compliant: true,
      message: decision + ' satisfies the ' + tier.name + ' tier requirements.',
      reason: 'indoor or stopped activity'
    };
  }

  /*
   * CSV quoting that also neutralizes formula injection. A field beginning
   * with =, +, -, @, tab, or carriage return would be evaluated as a formula
   * by spreadsheet software, so it is prefixed with a single quote. The
   * prefix is visible and documented, not a silent data change.
   */
  function csvEscape(field) {
    if (field === null || field === undefined) return '';
    if (typeof field === 'number') return Number.isFinite(field) ? String(field) : '';
    var s = String(field);
    var lead = (s.match(/^[\s\p{Cc}\p{Cf}\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufe00-\ufe0f\ufeff]*/u) || [''])[0];
    var rest = s.slice(lead.length);
    if (lead.length > 0 || /^[=+\-@]/.test(rest)) {
      s = "'" + s;
    }
    if (/[",\n\r]/.test(s)) {
      return '"' + s.replace(/"/g, '""') + '"';
    }
    return s;
  }

  function createTracker() {
    var decisions = [];
    var escalations = [];
    var sequence = 0;

    function recomputeEscalations() {
      escalations = [];
      var ordered = decisions.slice().sort(function (a, b) {
        if (a.date !== b.date) {
          return a.date < b.date ? -1 : 1;
        }
        return a.sequence - b.sequence;
      });
      for (var i = 1; i < ordered.length; i++) {
        var from = tierByName(ordered[i - 1].tier);
        var to = tierByName(ordered[i].tier);
        if (from && to && to.rank > from.rank) {
          escalations.push({
            id: 'e' + escalations.length,
            date: ordered[i].date,
            from: from.name,
            to: to.name,
            fromRank: from.rank,
            toRank: to.rank,
            activity: ordered[i].activity,
            department: ordered[i].department
          });
        }
      }
    }

    function normalizeDecision(input) {
      if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new Error('A decision requires an object with date, activity, heatIndexF, and decision.');
      }
      if (!isValidDate(input.date)) {
        throw new Error('The date must be a real calendar day formatted as YYYY-MM-DD.');
      }
      if (typeof input.activity !== 'string' || input.activity.trim().length === 0) {
        throw new Error('The activity name is required.');
      }
      if (input.activity.trim().length > MAX_ACTIVITY_CHARS) {
        throw new Error('The activity name must be ' + MAX_ACTIVITY_CHARS + ' characters or fewer.');
      }
      if (input.department !== undefined && input.department !== null && typeof input.department !== 'string') {
        throw new Error('The department must be a string.');
      }
      if (typeof input.department === 'string' && input.department.trim().length > MAX_DEPARTMENT_CHARS) {
        throw new Error('The department name must be ' + MAX_DEPARTMENT_CHARS + ' characters or fewer.');
      }
      if (typeof input.notes === 'string' && input.notes.trim().length > MAX_NOTES_CHARS) {
        throw new Error('The notes must be ' + MAX_NOTES_CHARS + ' characters or fewer.');
      }
      if (!isValidReading(input.heatIndexF)) {
        throw new Error('The heat index reading must be a number between '
          + MIN_HEAT_INDEX_F + ' and ' + MAX_HEAT_INDEX_F + ' F.');
      }
      if (DECISIONS.indexOf(input.decision) === -1) {
        throw new Error('Unknown decision type. Choose from the decision list.');
      }
      var tier = tierFor(input.heatIndexF);
      if (!tier) {
        throw new Error('No policy tier covers that heat index reading.');
      }
      var verdict = validateDecision(tier.name, input.decision);
      return {
        id: 'd' + (++sequence),
        sequence: sequence,
        date: input.date,
        department: typeof input.department === 'string' && input.department.trim() ? input.department.trim() : 'Unassigned',
        activity: input.activity.trim(),
        heatIndexF: input.heatIndexF,
        tier: tier.name,
        tierRank: tier.rank,
        decision: input.decision,
        compliance: verdict.compliant ? 'Compliant' : 'Needs Review',
        reason: verdict.reason,
        message: verdict.message,
        notes: typeof input.notes === 'string' ? input.notes.trim() : ''
      };
    }

    function addDecision(input) {
      var record = normalizeDecision(input);
      decisions.push(record);
      recomputeEscalations();
      return copyOf(record);
    }

    function replaceDecisions(list) {
      if (!Array.isArray(list)) {
        return 0;
      }
      decisions = [];
      sequence = 0;
      var skipped = 0;
      var count = 0;
      for (var i = 0; i < list.length; i++) {
        try {
          decisions.push(normalizeDecision(list[i]));
          count++;
        } catch (err) {
          /* Skip malformed persisted rows instead of failing the whole load. */
          skipped++;
        }
      }
      recomputeEscalations();
      replaceDecisions.lastSkipped = skipped;
      return count;
    }

    function field(record, key) {
      return record && typeof record === 'object' ? record[key] : undefined;
    }

    function tierCounts(records) {
      var counts = Object.create(null);
      TIERS.forEach(function (t) { counts[t.name] = 0; });
      records.forEach(function (d) {
        var tier = field(d, 'tier');
        counts[tier] = (counts[tier] || 0) + 1;
      });
      return counts;
    }

    function summarizeRecords(records, escalationCount) {
      var flagged = records.filter(function (d) { return field(d, 'compliance') === 'Needs Review'; }).length;
      var dates = records.map(function (d) { return field(d, 'date'); }).filter(isValidDate).sort();
      var highestRank = records.reduce(function (max, d) {
        var reading = field(d, 'heatIndexF');
        var tier = isValidReading(reading) ? tierFor(reading) : null;
        return tier ? Math.max(max, tier.rank) : max;
      }, 0);
      return {
        decisionCount: records.length,
        tierCounts: tierCounts(records),
        escalationCount: escalationCount,
        flaggedCount: flagged,
        compliantCount: records.length - flagged,
        highestTier: TIERS[highestRank].name,
        firstDate: dates.length ? dates[0] : null,
        lastDate: dates.length ? dates[dates.length - 1] : null
      };
    }

    function getSummary() {
      return summarizeRecords(decisions, escalations.length);
    }

    function exportCsv() {
      var header = 'Date,Department,Activity,Heat Index F,Tier,Decision,Status,Reason,Notes';
      var rows = decisions.map(function (d) {
        return [
          d.date,
          d.department,
          d.activity,
          d.heatIndexF,
          d.tier,
          d.decision,
          d.compliance,
          d.reason,
          d.notes
        ].map(csvEscape).join(',');
      });
      return [header].concat(rows).join('\n');
    }

    function exportJson() {
      return JSON.stringify({
        generatedBy: 'STEMergent heat policy tracker',
        note: 'Tier bands are modeled on National Weather Service heat risk categories. They are a planning aid, not official rule text.',
        limits: {
          heatIndexMinF: MIN_HEAT_INDEX_F,
          heatIndexMaxF: MAX_HEAT_INDEX_F,
          decisions: DECISIONS.slice(),
          tiers: TIERS.map(function (t) { return t.name; })
        },
        summary: getSummary(),
        escalations: escalations,
        decisions: decisions
      }, null, 2);
    }

    /*
     * Independent verification of the stored season file. Recomputes tier,
     * compliance, escalation ordering, and summary counts from the records
     * themselves so a corrupted persisted row cannot hide in the UI.
     * verify() checks the stored file; verify(records, escalationLog)
     * checks a supplied record set, which is how corruption probes run.
     */
    function verify(records, escalationLog) {
      var recs = Array.isArray(records) ? records : decisions;
      var esc = Array.isArray(escalationLog) ? escalationLog : escalations;
      var checks = [];
      function check(name, passed, detail) {
        checks.push({ name: name, passed: !!passed, detail: String(detail) });
      }

      var tiersConsistent = recs.every(function (d) {
        var reading = field(d, 'heatIndexF');
        var tierRank = field(d, 'tierRank');
        var tier = isValidReading(reading) ? tierFor(reading) : null;
        return Number.isInteger(tierRank) && tierRank >= 0 && tierRank < TIERS.length
          && tier && tier.name === field(d, 'tier') && tier.rank === tierRank;
      });
      check('Every record tier matches its reading', tiersConsistent,
        recs.length + ' records checked against tier bands');

      var verdictsConsistent = recs.every(function (d) {
        var decision = field(d, 'decision');
        if (DECISIONS.indexOf(decision) === -1) { return false; }
        var verdict = validateDecision(field(d, 'tier'), decision);
        return (verdict.compliant ? 'Compliant' : 'Needs Review') === field(d, 'compliance')
          && verdict.reason === field(d, 'reason')
          && verdict.message === field(d, 'message');
      });
      check('Every compliance verdict recomputes', verdictsConsistent,
        verdictsConsistent ? 'all verdicts agree with the rules' : 'a verdict disagrees with the rules');

      var idsUnique = new Set(recs.map(function (d) { return field(d, 'id'); })).size === recs.length;
      check('Decision ids are unique', idsUnique, recs.length + ' ids');

      var datesValid = recs.every(function (d) { return isValidDate(field(d, 'date')); });
      check('Every date is a real calendar day', datesValid,
        datesValid ? 'all dates pass the four digit year probe' : 'an invalid date is stored');

      function dateForSort(record) {
        var date = field(record, 'date');
        return typeof date === 'string' ? date : '';
      }
      function sequenceForSort(record) {
        var sequence = field(record, 'sequence');
        return typeof sequence === 'number' && Number.isFinite(sequence) ? sequence : 0;
      }
      var ordered = recs.slice().sort(function (a, b) {
        var aDate = dateForSort(a);
        var bDate = dateForSort(b);
        if (aDate !== bDate) { return aDate < bDate ? -1 : 1; }
        return sequenceForSort(a) - sequenceForSort(b);
      });
      var jumps = [];
      for (var i = 1; i < ordered.length; i++) {
        var from = tierByName(field(ordered[i - 1], 'tier'));
        var to = tierByName(field(ordered[i], 'tier'));
        if (from && to && to.rank > from.rank) {
          jumps.push(field(ordered[i], 'date') + ':' + from.name + '>' + to.name);
        }
      }
      var escalationsConsistent = jumps.length === esc.length
        && jumps.every(function (j, idx) {
          var e = esc[idx];
          return j === field(e, 'date') + ':' + field(e, 'from') + '>' + field(e, 'to');
        });
      check('Escalation history matches date ordered jumps', escalationsConsistent,
        jumps.length + ' jumps found, ' + esc.length + ' recorded');

      var summary = Array.isArray(records) ? summarizeRecords(recs, esc.length) : getSummary();
      var flaggedInList = recs.filter(function (d) { return field(d, 'compliance') === 'Needs Review'; }).length;
      check('Summary counts match records', summary.decisionCount === recs.length
        && summary.flaggedCount === flaggedInList,
        summary.decisionCount + ' decisions, ' + summary.flaggedCount + ' flagged');

      return {
        checks: checks,
        checkCount: checks.length,
        passCount: checks.filter(function (c) { return c.passed; }).length,
        allPassed: checks.every(function (c) { return c.passed; }),
        decisionCount: recs.length,
        escalationCount: esc.length
      };
    }

    return {
      addDecision: addDecision,
      replaceDecisions: replaceDecisions,
      getDecisions: function () { return decisions.map(copyOf); },
      getEscalations: function () { return escalations.map(copyOf); },
      getSummary: getSummary,
      verify: verify,
      exportCsv: exportCsv,
      exportJson: exportJson
    };
  }

  return {
    createTracker: createTracker,
    tierFor: tierFor,
    isValidDate: isValidDate,
    validateDecision: validateDecision,
    csvEscape: csvEscape,
    MIN_HEAT_INDEX_F: MIN_HEAT_INDEX_F,
    MAX_HEAT_INDEX_F: MAX_HEAT_INDEX_F,
    listTiers: function () {
      return TIERS.map(function (t) {
        return {
          name: t.name,
          min: t.min === -Infinity ? null : t.min,
          max: t.max === Infinity ? null : t.max,
          rank: t.rank,
          colorKey: t.colorKey,
          requiredActions: t.requiredActions.slice()
        };
      });
    },
    listDecisions: function () { return DECISIONS.slice(); }
  };
});
