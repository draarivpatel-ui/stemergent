/*
 * STEMergent thermal safety envelope lab.
 *
 * A pure, deterministic policy laboratory built on the forecast engine and
 * the policy tracker. It compares five candidate practice schedules over a
 * forecast window, maps the psychrometric apparent temperature envelope,
 * exports an audited safety brief stamped with a pure JavaScript FIPS 180-4
 * SHA-256 digest, and encodes the lab view into a strict share hash.
 *
 * This module reads the engine and policy APIs only. It never references the
 * Department module, the DOM, the network, or storage. Every function that
 * can reject input does so with null or an ok:false result rather than
 * throwing or clamping silently.
 */
(function (root, factory) {
  'use strict';
  var api;
  if (typeof module === 'object' && module.exports) {
    api = factory(
      require('./forecast-engine.js'),
      require('./policy-tracker.js'),
      require('../data/fixtures.js')
    );
    module.exports = api;
  } else {
    api = factory(root.StemergentForecast, root.StemergentPolicy, root.StemergentFixtures);
    root.StemergentThermalLab = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (engine, policy, fixtures) {
  'use strict';

  /* -----------------------------------------------------------------------
     Schedules compared by the laboratory. Fixed schedules practice inside a
     two hour block at the named local start hour every day in the window.
     The adaptive schedule shifts its two hour block to the least hazardous
     window each local date, gated on the tier engine.
     ----------------------------------------------------------------------- */
  var PRACTICE_BLOCK_HOURS = 2;
  var SCHEDULES = [
    {
      key: 'early-morning',
      label: 'Early-Morning 06:00',
      startHour: 6,
      adaptive: false,
      summary: 'Fixed 06:00 to 08:00 block on every local date in the window.'
    },
    {
      key: 'mid-morning',
      label: 'Mid-Morning 09:00',
      startHour: 9,
      adaptive: false,
      summary: 'Fixed 09:00 to 11:00 block on every local date in the window.'
    },
    {
      key: 'peak-afternoon',
      label: 'Peak-Afternoon 14:00',
      startHour: 14,
      adaptive: false,
      summary: 'Fixed 14:00 to 16:00 block on every local date in the window.'
    },
    {
      key: 'late-evening',
      label: 'Late-Evening 19:00',
      startHour: 19,
      adaptive: false,
      summary: 'Fixed 19:00 to 21:00 block on every local date in the window.'
    },
    {
      key: 'adaptive',
      label: 'Adaptive Tier-Gated Shift',
      startHour: null,
      adaptive: true,
      summary: 'Shifts the two hour block to the lowest tier window available on each local date.'
    }
  ];

  /* Below this air temperature the heat index formula is undefined, so a
     block without a defined heat index is evaluated in cold mode instead. */
  var HEAT_DOMAIN_MIN_F = 80;

  var HASH_PREFIX = '#se=';
  var HASH_KEYS = ['f', 'h', 's', 't'];
  var DEFAULT_ALLOWED = {
    fixtures: ['summer', 'winter'],
    hours: [6, 12, 24, 48],
    schedules: SCHEDULES.map(function (s) { return s.key; }),
    tabs: ['forecast', 'policy', 'departments', 'lab']
  };

  var BRIEF_CACHE_MAX = 12;
  var briefCache = {};
  var briefCacheOrder = [];

  function isFiniteNumber(value) {
    return typeof value === 'number' && Number.isFinite(value);
  }

  /* Stepped grid coordinates bounded by max. The small epsilon absorbs
     binary floating point noise only; it never admits a coordinate beyond max. */
  function steppedRange(min, max, step) {
    var intervals = Math.floor((max - min) / step + 1e-9);
    var values = [];
    for (var i = 0; i <= intervals; i++) {
      var value = Math.round((min + i * step) * 1e6) / 1e6;
      if (value <= max) {
        values.push(value);
      }
    }
    return values;
  }

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  function scheduleByKey(key) {
    for (var i = 0; i < SCHEDULES.length; i++) {
      if (SCHEDULES[i].key === key) {
        return SCHEDULES[i];
      }
    }
    return null;
  }

  /* -----------------------------------------------------------------------
     UTF-8, base64url, and canonical serialization helpers. All handwritten
     so the module stays dependency free and behaves identically in Node and
     in the browser.
     ----------------------------------------------------------------------- */

  function utf8Encode(text) {
    var bytes = [];
    for (var i = 0; i < text.length; i++) {
      var code = text.charCodeAt(i);
      if (code < 0x80) {
        bytes.push(code);
      } else if (code < 0x800) {
        bytes.push(0xc0 | (code >> 6), 0x80 | (code & 63));
      } else if (code >= 0xd800 && code <= 0xdbff) {
        if (i + 1 < text.length) {
          var low = text.charCodeAt(i + 1);
          if (low >= 0xdc00 && low <= 0xdfff) {
            var cp = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00);
            bytes.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63),
              0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
            i++;
            continue;
          }
        }
        bytes.push(0xef, 0xbf, 0xbd);
      } else if (code >= 0xdc00 && code <= 0xdfff) {
        bytes.push(0xef, 0xbf, 0xbd);
      } else {
        bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
      }
    }
    return bytes;
  }

  /* Strict UTF-8 decode: malformed sequences return null, never repaired. */
  function utf8Decode(bytes) {
    var out = [];
    for (var i = 0; i < bytes.length; i++) {
      var b = bytes[i];
      var code;
      if (b < 0x80) {
        code = b;
      } else if (b >= 0xc2 && b <= 0xdf) {
        if (i + 1 >= bytes.length || (bytes[i + 1] & 0xc0) !== 0x80) { return null; }
        code = ((b & 0x1f) << 6) | (bytes[++i] & 0x3f);
      } else if (b >= 0xe0 && b <= 0xef) {
        if (i + 2 >= bytes.length
          || (bytes[i + 1] & 0xc0) !== 0x80 || (bytes[i + 2] & 0xc0) !== 0x80) { return null; }
        var c1 = bytes[i + 1], c2 = bytes[i + 2];
        if (b === 0xe0 && c1 < 0xa0) { return null; }
        if (b === 0xed && c1 >= 0xa0) { return null; }
        code = ((b & 0x0f) << 12) | ((c1 & 0x3f) << 6) | (c2 & 0x3f);
        i += 2;
      } else if (b >= 0xf0 && b <= 0xf4) {
        if (i + 3 >= bytes.length
          || (bytes[i + 1] & 0xc0) !== 0x80 || (bytes[i + 2] & 0xc0) !== 0x80
          || (bytes[i + 3] & 0xc0) !== 0x80) { return null; }
        var d1 = bytes[i + 1];
        if (b === 0xf0 && d1 < 0x90) { return null; }
        if (b === 0xf4 && d1 >= 0x90) { return null; }
        var cp = ((b & 0x07) << 18) | ((d1 & 0x3f) << 12)
          | ((bytes[i + 2] & 0x3f) << 6) | (bytes[i + 3] & 0x3f);
        code = cp;
        i += 3;
      } else {
        return null;
      }
      if (code > 0xffff) {
        var v = code - 0x10000;
        out.push(String.fromCharCode(0xd800 + (v >> 10), 0xdc00 + (v & 0x3ff)));
      } else {
        out.push(String.fromCharCode(code));
      }
    }
    return out.join('');
  }

  var B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  var B64_REVERSE = (function () {
    var map = {};
    for (var i = 0; i < B64_ALPHABET.length; i++) {
      map[B64_ALPHABET.charAt(i)] = i;
    }
    return map;
  })();

  function base64UrlEncode(text) {
    var bytes = utf8Encode(text);
    var out = '';
    for (var i = 0; i < bytes.length; i += 3) {
      var b0 = bytes[i];
      var b1 = i + 1 < bytes.length ? bytes[i + 1] : null;
      var b2 = i + 2 < bytes.length ? bytes[i + 2] : null;
      out += B64_ALPHABET.charAt(b0 >> 2);
      out += B64_ALPHABET.charAt(((b0 & 3) << 4) | (b1 === null ? 0 : b1 >> 4));
      out += b1 === null ? '' : B64_ALPHABET.charAt(((b1 & 15) << 2) | (b2 === null ? 0 : b2 >> 6));
      out += b2 === null ? '' : B64_ALPHABET.charAt(b2 & 63);
    }
    return out;
  }

  /* Strict base64url: only the 64 alphabet characters, no padding, and the
     length must be legal for an unpadded stream. Anything else returns null. */
  function base64UrlDecode(text) {
    if (typeof text !== 'string' || text.length === 0 || text.length % 4 === 1) {
      return null;
    }
    var bytes = [];
    var i;
    for (i = 0; i + 4 <= text.length; i += 4) {
      var n = 0;
      for (var j = 0; j < 4; j++) {
        var v = B64_REVERSE[text.charAt(i + j)];
        if (v === undefined) { return null; }
        n = (n << 6) | v;
      }
      bytes.push((n >> 16) & 255, (n >> 8) & 255, n & 255);
    }
    var rem = text.length - i;
    if (rem === 2) {
      var a = B64_REVERSE[text.charAt(i)], b = B64_REVERSE[text.charAt(i + 1)];
      if (a === undefined || b === undefined || (b & 15) !== 0) { return null; }
      bytes.push(((a << 6) | b) >> 4);
    } else if (rem === 3) {
      var x = B64_REVERSE[text.charAt(i)], y = B64_REVERSE[text.charAt(i + 1)],
        z = B64_REVERSE[text.charAt(i + 2)];
      if (x === undefined || y === undefined || z === undefined || (z & 3) !== 0) { return null; }
      var m = (x << 12) | (y << 6) | z;
      bytes.push((m >> 10) & 255, (m >> 2) & 255);
    }
    return bytes;
  }

  /* Deterministic JSON: object keys sorted, arrays in order, no functions. */
  function canonicalize(value) {
    if (value === null || typeof value === 'boolean' || typeof value === 'string') {
      return JSON.stringify(value);
    }
    if (typeof value === 'number') {
      return Number.isFinite(value) ? String(value) : 'null';
    }
    if (Array.isArray(value)) {
      return '[' + value.map(canonicalize).join(',') + ']';
    }
    if (typeof value === 'object') {
      var keys = Object.keys(value).sort();
      var parts = [];
      for (var i = 0; i < keys.length; i++) {
        parts.push(JSON.stringify(keys[i]) + ':' + canonicalize(value[keys[i]]));
      }
      return '{' + parts.join(',') + '}';
    }
    return 'null';
  }

  /* -----------------------------------------------------------------------
     FIPS 180-4 SHA-256. Pure JavaScript over a UTF-8 byte view of the
     message. Used to stamp the safety brief and to prove tamper detection.
     ----------------------------------------------------------------------- */
  var SHA256_K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];

  function rotr32(x, n) {
    return (x >>> n) | (x << (32 - n));
  }

  function sha256Hex(message) {
    var bytes = utf8Encode(String(message));
    var lengthBits = bytes.length * 8;
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) {
      bytes.push(0);
    }
    var highBits = Math.floor(lengthBits / 4294967296);
    var lowBits = lengthBits - highBits * 4294967296;
    for (var p = 3; p >= 0; p--) {
      bytes.push((highBits >>> (p * 8)) & 255);
    }
    for (var q = 3; q >= 0; q--) {
      bytes.push((lowBits >>> (q * 8)) & 255);
    }

    var h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
      0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var w = new Array(64);
    for (var off = 0; off < bytes.length; off += 64) {
      var t;
      for (t = 0; t < 16; t++) {
        w[t] = ((bytes[off + t * 4] << 24) | (bytes[off + t * 4 + 1] << 16)
          | (bytes[off + t * 4 + 2] << 8) | bytes[off + t * 4 + 3]) >>> 0;
      }
      for (t = 16; t < 64; t++) {
        var s0 = rotr32(w[t - 15], 7) ^ rotr32(w[t - 15], 18) ^ (w[t - 15] >>> 3);
        var s1 = rotr32(w[t - 2], 17) ^ rotr32(w[t - 2], 19) ^ (w[t - 2] >>> 10);
        w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
      }
      var a = h[0], b = h[1], c = h[2], d = h[3],
        e = h[4], f = h[5], g = h[6], hv = h[7];
      for (t = 0; t < 64; t++) {
        var s1b = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
        var ch = (e & f) ^ (~e & g);
        var t1 = (hv + s1b + ch + SHA256_K[t] + w[t]) >>> 0;
        var s0b = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var t2 = (s0b + maj) >>> 0;
        hv = g; g = f; f = e; e = (d + t1) >>> 0;
        d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0;
      h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0;
      h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0;
      h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hv) >>> 0;
    }
    var hex = '';
    for (var i = 0; i < 8; i++) {
      var word = h[i];
      for (var s = 28; s >= 0; s -= 4) {
        hex += (word >>> s & 15).toString(16);
      }
    }
    return hex;
  }

  /* -----------------------------------------------------------------------
     Apparent temperature per forecast hour: the heat index when the formula
     is defined, else the wind chill, else the air temperature. The kind tag
     says which published source produced the number so nothing is hidden.
     ----------------------------------------------------------------------- */
  function apparentForHour(hour) {
    if (!hour || typeof hour !== 'object' || Array.isArray(hour)) {
      return null;
    }
    if (isFiniteNumber(hour.heatIndexF)) { return hour.heatIndexF; }
    if (isFiniteNumber(hour.windChillF)) { return hour.windChillF; }
    if (isFiniteNumber(hour.temperatureF)) { return hour.temperatureF; }
    return null;
  }

  function apparentKindForHour(hour) {
    if (!hour || typeof hour !== 'object' || Array.isArray(hour)) {
      return null;
    }
    if (isFiniteNumber(hour.heatIndexF)) { return 'Heat index'; }
    if (isFiniteNumber(hour.windChillF)) { return 'Wind chill'; }
    if (isFiniteNumber(hour.temperatureF)) { return 'Air temperature'; }
    return null;
  }

  function tierRankFor(apparentF) {
    var tier = policy.tierFor(apparentF);
    return tier ? tier.rank : null;
  }

  /* -----------------------------------------------------------------------
     Schedule evaluation. Each fixed schedule practices during its two hour
     clock block; the adaptive schedule picks the least hazardous two hour
     block per local date. Metrics come only from the selected practice
     hours, never from the whole window.
     ----------------------------------------------------------------------- */
  function groupIntoBlocks(indices) {
    var blocks = [];
    for (var i = 0; i < indices.length; i++) {
      if (blocks.length && indices[i] === blocks[blocks.length - 1].end + 1) {
        blocks[blocks.length - 1].end = indices[i];
      } else {
        blocks.push({ start: indices[i], end: indices[i] });
      }
    }
    return blocks;
  }

  function fixedScheduleIndices(hours, schedule) {
    var picked = [];
    for (var i = 0; i < hours.length; i++) {
      var h = engine.hourOf(hours[i] && hours[i].time);
      if (h !== null && h >= schedule.startHour && h < schedule.startHour + PRACTICE_BLOCK_HOURS) {
        picked.push(i);
      }
    }
    return picked;
  }

  /*
   * Block risk for the adaptive pick: any apparent temperature at or above
   * the heat index floor switches the block into heat mode, where the peak
   * value is minimized; in cold mode the lowest apparent value is maximized
   * so the warmest block of a cold snap wins. The result is the schedule's
   * tier gated pick, then earliest start on ties.
   */
  function blockRisk(hours, block) {
    var worstRank = 0;
    var maxApparent = -Infinity;
    var minApparent = Infinity;
    var heatMode = false;
    for (var i = 0; i < block.length; i++) {
      var apparent = apparentForHour(hours[block[i]]);
      var rank = tierRankFor(apparent);
      if (rank !== null && rank > worstRank) { worstRank = rank; }
      if (apparent !== null) {
        if (apparent >= HEAT_DOMAIN_MIN_F) { heatMode = true; }
        if (apparent > maxApparent) { maxApparent = apparent; }
        if (apparent < minApparent) { minApparent = apparent; }
      }
    }
    return {
      worstRank: worstRank,
      risk: heatMode ? maxApparent : -minApparent,
      heatMode: heatMode
    };
  }

  function adaptiveScheduleBlocks(hours) {
    var byDate = {};
    var dates = [];
    for (var i = 0; i < hours.length; i++) {
      var time = hours[i] && typeof hours[i].time === 'string' ? hours[i].time : '';
      if (!time) { continue; }
      var date = time.slice(0, 10);
      if (!hasOwn(byDate, date)) {
        byDate[date] = [];
        dates.push(date);
      }
      byDate[date].push(i);
    }
    dates.sort();
    var blocks = [];
    dates.forEach(function (date) {
      var indices = byDate[date];
      if (indices.length <= PRACTICE_BLOCK_HOURS) {
        blocks.push({ start: indices[0], end: indices[indices.length - 1], gated: false });
        return;
      }
      var best = null;
      for (var off = 0; off + PRACTICE_BLOCK_HOURS <= indices.length; off++) {
        var candidate = indices.slice(off, off + PRACTICE_BLOCK_HOURS);
        var risk = blockRisk(hours, candidate);
        var score = [risk.worstRank, risk.risk, off];
        if (best === null
          || score[0] < best.score[0]
          || (score[0] === best.score[0] && score[1] < best.score[1])) {
          best = { indices: candidate, score: score, gated: risk.worstRank <= 3 };
        }
      }
      if (best) {
        blocks.push({ start: best.indices[0], end: best.indices[best.indices.length - 1], gated: best.gated });
      }
    });
    return blocks;
  }

  function practiceWindowList(hours, blocks) {
    return blocks.map(function (block) {
      return {
        startTime: hours[block.start].time,
        endTime: hours[block.end].time,
        hours: block.end - block.start + 1
      };
    });
  }

  function evaluateSchedule(hours, schedule) {
    if (!Array.isArray(hours) || !schedule || typeof schedule !== 'object'
      || !hours.every(function (hour) { return hour && typeof hour === 'object'; })) {
      return null;
    }
    var blocks;
    if (schedule.adaptive) {
      blocks = adaptiveScheduleBlocks(hours);
    } else {
      blocks = groupIntoBlocks(fixedScheduleIndices(hours, schedule));
    }
    var practice = [];
    blocks.forEach(function (block) {
      for (var i = block.start; i <= block.end; i++) {
        practice.push(i);
      }
    });

    var scheduled = practice.length;
    var compliant = 0;
    var fullActivity = 0;
    var heatIndexHours = 0;
    var windChillHours = 0;
    var peak = null;
    var peakTime = null;
    var lowest = null;
    var lowestTime = null;
    var worstTier = null;
    var previousRank = null;
    var jumps = 0;
    var safeRuns = [];
    var runStart = null;
    var previousPracticeIndex = null;

    function closeRun(endIndex) {
      if (runStart !== null) {
        safeRuns.push({ start: runStart, end: endIndex });
        runStart = null;
      }
    }

    for (var p = 0; p < practice.length; p++) {
      var index = practice[p];
      if (previousPracticeIndex !== null && index !== previousPracticeIndex + 1) {
        closeRun(previousPracticeIndex);
      }
      var hour = hours[index];
      var apparent = apparentForHour(hour);
      var rank = tierRankFor(apparent);
      if (isFiniteNumber(hour.heatIndexF)) { heatIndexHours++; }
      if (isFiniteNumber(hour.windChillF)) { windChillHours++; }
      if (apparent !== null) {
        if (peak === null || apparent > peak) { peak = apparent; peakTime = hour.time; }
        if (lowest === null || apparent < lowest) { lowest = apparent; lowestTime = hour.time; }
      }
      if (rank !== null) {
        if (worstTier === null || rank > worstTier.rank) {
          var tier = policy.tierFor(apparent);
          worstTier = { name: tier.name, rank: tier.rank, colorKey: tier.colorKey };
        }
        if (rank <= 3) { compliant++; }
        if (rank <= 1) {
          fullActivity++;
          if (runStart === null) { runStart = index; }
        } else {
          closeRun(practice[p - 1] !== undefined ? practice[p - 1] : index - 1);
        }
        if (previousRank !== null && rank > previousRank) { jumps++; }
        previousRank = rank;
      } else {
        closeRun(practice[p - 1] !== undefined ? practice[p - 1] : index - 1);
      }
      previousPracticeIndex = index;
    }
    closeRun(practice.length ? practice[practice.length - 1] : null);

    var safeWindows = safeRuns
      .filter(function (run) { return run.end !== null && run.end >= run.start; })
      .map(function (run) {
        return {
          startTime: hours[run.start].time,
          endTime: hours[run.end].time,
          hours: run.end - run.start + 1
        };
      });

    return {
      key: schedule.key,
      label: schedule.label,
      adaptive: !!schedule.adaptive,
      scheduledHours: scheduled,
      compliantHours: compliant,
      fullActivityHours: fullActivity,
      heatIndexHours: heatIndexHours,
      windChillHours: windChillHours,
      peakApparentF: peak,
      peakTime: peakTime,
      lowestApparentF: lowest,
      lowestTime: lowestTime,
      worstTier: worstTier,
      escalationJumps: jumps,
      safeWindows: safeWindows,
      blocks: practiceWindowList(hours, blocks),
      gatedBlocks: schedule.adaptive ? blocks.filter(function (b) { return b.gated; }).length : null,
      summary: schedule.summary
    };
  }

  /*
   * Runs every schedule against the same validated forecast window. Refusal
   * reasons come straight from the engine's request explainer so a bad
   * series fails with the same message everywhere in the app.
   */
  function compareSchedules(observations, options) {
    options = options || {};
    var request = engine.explainForecastRequest(observations, options);
    if (!request.ok) {
      return { ok: false, error: request.error, index: request.index, forecastHour: request.forecastHour };
    }
    var forecast = engine.buildHourlyForecast(observations, options);
    if (!forecast) {
      return { ok: false, error: 'The forecast could not be built from this series.' };
    }
    return {
      ok: true,
      hours: request.hours,
      anchorTime: forecast.anchor.time,
      utcOffset: forecast.diagnostics.anchorUtcOffset,
      diagnostics: {
        checkCount: forecast.diagnostics.checkCount,
        passCount: forecast.diagnostics.passCount,
        allPassed: forecast.diagnostics.allPassed
      },
      forecast: forecast,
      rows: SCHEDULES.map(function (schedule) {
        return evaluateSchedule(forecast.hours, schedule);
      })
    };
  }

  /* -----------------------------------------------------------------------
     Psychrometric envelope surfaces. Grids are exact: every cell calls the
     published helpers, branch names come from heatIndexDetail, and the tier
     edges rescan at one degree resolution so a contour never interpolates.
     ----------------------------------------------------------------------- */
  function heatBranchKey(branch) {
    if (typeof branch !== 'string') { return 'undefined'; }
    if (branch.indexOf('Steadman') === 0) { return 'steadman'; }
    if (branch.indexOf('low humidity') !== -1) { return 'rothfusz-low'; }
    if (branch.indexOf('high humidity') !== -1) { return 'rothfusz-high'; }
    return 'rothfusz';
  }

  function heatEnvelope(options) {
    options = options || {};
    var tMin = options.tMin === undefined ? 70 : options.tMin;
    var tMax = options.tMax === undefined ? 115 : options.tMax;
    var tStep = options.tStep === undefined ? 5 : options.tStep;
    var rMin = options.rMin === undefined ? 10 : options.rMin;
    var rMax = options.rMax === undefined ? 100 : options.rMax;
    var rStep = options.rStep === undefined ? 10 : options.rStep;
    if (![tMin, tMax, tStep, rMin, rMax, rStep].every(isFiniteNumber)
      || tStep <= 0 || rStep <= 0 || tMin > tMax || rMin > rMax
      || (tMax - tMin) / tStep > 500 || (rMax - rMin) / rStep > 500) {
      return null;
    }
    var temps = steppedRange(tMin, tMax, tStep);
    var rhs = steppedRange(rMin, rMax, rStep);
    var rows = rhs.map(function (rh) {
      return {
        rh: rh,
        cells: temps.map(function (temp) {
          var detail = engine.heatIndexDetail(temp, rh);
          var tier = detail ? policy.tierFor(detail.value) : null;
          return {
            t: temp,
            rh: rh,
            value: detail ? detail.value : null,
            raw: detail ? detail.raw : null,
            branch: detail ? detail.branch : null,
            branchKey: detail ? heatBranchKey(detail.branch) : 'undefined',
            belowAirTemperature: detail ? detail.belowAirTemperature : false,
            tierRank: tier ? tier.rank : null,
            tierName: tier ? tier.name : null
          };
        }),
        /* Exact tier edges at one degree resolution along the row. */
        tierEdges: [1, 2, 3, 4].map(function (rank) {
          var edge = null;
          for (var tt = Math.ceil(Math.min(tMin, tMax)); tt <= Math.max(tMin, tMax); tt++) {
            var value = engine.heatIndex(tt, rh);
            var tier = value === null ? null : policy.tierFor(value);
            if (tier && tier.rank >= rank) { edge = tt; break; }
          }
          return { rank: rank, t: edge };
        })
      };
    });
    return {
      temps: temps,
      rhs: rhs,
      rows: rows,
      domain: { tMin: tMin, tMax: tMax, tStep: tStep, rMin: rMin, rMax: rMax, rStep: rStep }
    };
  }

  function coldEnvelope(options) {
    options = options || {};
    var tMin = options.tMin === undefined ? -20 : options.tMin;
    var tMax = options.tMax === undefined ? 50 : options.tMax;
    var tStep = options.tStep === undefined ? 5 : options.tStep;
    var wMin = options.wMin === undefined ? 3 : options.wMin;
    var wMax = options.wMax === undefined ? 45 : options.wMax;
    var wStep = options.wStep === undefined ? 6 : options.wStep;
    if (![tMin, tMax, tStep, wMin, wMax, wStep].every(isFiniteNumber)
      || tStep <= 0 || wStep <= 0 || tMin > tMax || wMin > wMax
      || (tMax - tMin) / tStep > 500 || (wMax - wMin) / wStep > 500) {
      return null;
    }
    var temps = steppedRange(tMin, tMax, tStep);
    var winds = steppedRange(wMin, wMax, wStep);
    return {
      temps: temps,
      winds: winds,
      rows: winds.map(function (wind) {
        return {
          wind: wind,
          cells: temps.map(function (temp) {
            return { t: temp, wind: wind, value: engine.windChill(temp, wind) };
          })
        };
      }),
      domain: { tMin: tMin, tMax: tMax, tStep: tStep, wMin: wMin, wMax: wMax, wStep: wStep }
    };
  }

  /* -----------------------------------------------------------------------
     Audited safety brief. One canonical payload per state key is stamped
     with the SHA-256 of its own canonical serialization, cached, and reused
     for the on page fingerprint and every export format, so all artifacts
     always carry the same digest. The digest is unkeyed tamper detection,
     not a signature.
     ----------------------------------------------------------------------- */
  function digestInputOf(payload) {
    var keys = Object.keys(payload).filter(function (k) { return k !== 'digest'; }).sort();
    var parts = [];
    for (var i = 0; i < keys.length; i++) {
      parts.push(JSON.stringify(keys[i]) + ':' + canonicalize(payload[keys[i]]));
    }
    return '{' + parts.join(',') + '}';
  }

  function cacheScalar(value) {
    if (typeof value === 'string') { return 'string:' + JSON.stringify(value); }
    if (typeof value === 'number') { return 'number:' + String(value); }
    if (typeof value === 'boolean') { return 'boolean:' + String(value); }
    if (value === null) { return 'null'; }
    if (value === undefined) { return 'undefined'; }
    return typeof value;
  }

  /* Fingerprints only the observation fields the forecast consumes. Scalar
     tagging avoids recursive object walks, so hostile extra properties cannot
     turn cache lookup itself into a failure. */
  function observationsFingerprint(observations) {
    if (!Array.isArray(observations)) { return 'not-array'; }
    var rows = [];
    for (var i = 0; i < observations.length; i++) {
      var obs = observations[i];
      if (!obs || typeof obs !== 'object' || Array.isArray(obs)) {
        rows.push('invalid-observation');
        continue;
      }
      rows.push([
        obs.time,
        obs.temperatureF,
        obs.dewPointF,
        obs.windSpeedMph,
        obs.windDirection,
        obs.cloudCoverPercent
      ].map(cacheScalar).join(','));
    }
    return sha256Hex(rows.join('\n'));
  }

  function briefCacheKey(fixtureKey, fixtureLabel, hours, scheduleKey, observations) {
    return sha256Hex([
      cacheScalar(fixtureKey),
      cacheScalar(fixtureLabel),
      cacheScalar(hours),
      cacheScalar(scheduleKey),
      observationsFingerprint(observations)
    ].join('|'));
  }

  /* Cached briefs are shared by the fingerprint and every export. Deep
     freezing keeps one caller's accidental edit from poisoning later uses. */
  function deepFreeze(value, seen) {
    if (!value || typeof value !== 'object') { return value; }
    seen = seen || [];
    if (seen.indexOf(value) !== -1) { return value; }
    seen.push(value);
    Object.keys(value).forEach(function (key) {
      deepFreeze(value[key], seen);
    });
    return Object.freeze(value);
  }

  function cacheBrief(key, brief) {
    if (!hasOwn(briefCache, key)) {
      briefCacheOrder.push(key);
      while (briefCacheOrder.length > BRIEF_CACHE_MAX) {
        var drop = briefCacheOrder.shift();
        delete briefCache[drop];
      }
    }
    briefCache[key] = deepFreeze(brief);
    return briefCache[key];
  }

  function buildSafetyBrief(fixture, observations, options) {
    options = options || {};
    var hours = options.hours === undefined ? 12 : options.hours;
    var scheduleKey = typeof options.schedule === 'string' ? options.schedule : 'adaptive';
    var schedule = scheduleByKey(scheduleKey);
    if (!schedule) {
      return { ok: false, error: 'Unknown schedule key.' };
    }
    if (!fixture || typeof fixture !== 'object' || typeof fixture.key !== 'string'
      || typeof fixture.label !== 'string') {
      return { ok: false, error: 'A fixture with a key and label is required.' };
    }
    var report = compareSchedules(observations, { hours: hours });
    if (!report.ok) {
      return { ok: false, error: report.error };
    }
    var heat = heatEnvelope();
    var cold = coldEnvelope();
    var heatCells = 0;
    var steadman = 0;
    var rothfusz = 0;
    var adjusted = 0;
    var undefinedCells = 0;
    var tierCounts = {};
    heat.rows.forEach(function (row) {
      row.cells.forEach(function (cell) {
        heatCells++;
        if (cell.branchKey === 'steadman') { steadman++; }
        else if (cell.branchKey === 'rothfusz') { rothfusz++; }
        else if (cell.branchKey === 'rothfusz-low' || cell.branchKey === 'rothfusz-high') { adjusted++; }
        else { undefinedCells++; }
        var rankKey = cell.tierRank === null ? 'undefined' : String(cell.tierRank);
        tierCounts[rankKey] = (tierCounts[rankKey] || 0) + 1;
      });
    });
    var coldCells = 0;
    var coldDefined = 0;
    cold.rows.forEach(function (row) {
      row.cells.forEach(function (cell) {
        coldCells++;
        if (cell.value !== null) { coldDefined++; }
      });
    });

    var payload = {
      format: 'stemergent-safety-brief',
      version: 1,
      note: 'Computed offline from a labeled synthetic fixture. Planning aid modeled on National Weather Service categories, not official rule text.',
      fixture: {
        key: fixture.key,
        label: fixture.label,
        synthetic: true,
        observationCount: Array.isArray(observations) ? observations.length : 0
      },
      window: {
        hoursRequested: report.hours,
        anchorTime: report.anchorTime,
        utcOffset: report.utcOffset
      },
      selectedSchedule: schedule.key,
      diagnostics: report.diagnostics,
      schedules: report.rows.map(function (row) {
        return {
          key: row.key,
          label: row.label,
          adaptive: row.adaptive,
          scheduledHours: row.scheduledHours,
          compliantHours: row.compliantHours,
          fullActivityHours: row.fullActivityHours,
          heatIndexHours: row.heatIndexHours,
          windChillHours: row.windChillHours,
          peakApparentF: row.peakApparentF,
          peakTime: row.peakTime,
          lowestApparentF: row.lowestApparentF,
          lowestTime: row.lowestTime,
          worstTier: row.worstTier,
          escalationJumps: row.escalationJumps,
          safeWindows: row.safeWindows,
          blocks: row.blocks
        };
      }),
      envelopeSummary: {
        heat: {
          cells: heatCells,
          steadmanBranchCells: steadman,
          rothfuszBranchCells: rothfusz,
          adjustedBranchCells: adjusted,
          undefinedCells: undefinedCells,
          tierCounts: tierCounts,
          domain: heat.domain
        },
        cold: {
          cells: coldCells,
          definedCells: coldDefined,
          domain: cold.domain
        }
      }
    };
    payload.digest = sha256Hex(digestInputOf(payload));
    return { ok: true, brief: payload };
  }

  /*
   * The cache is what keeps the digest identical across the fingerprint,
   * the JSON file, the CSV header, and the Markdown footer: the payload is
   * computed once per state key and the same object feeds every artifact.
   */
  function cachedSafetyBrief(fixture, observations, options) {
    options = options || {};
    var hours = options.hours === undefined ? 12 : options.hours;
    var scheduleKey = typeof options.schedule === 'string' ? options.schedule : 'adaptive';
    var fixtureKey = fixture && typeof fixture.key === 'string' ? fixture.key : undefined;
    var fixtureLabel = fixture && typeof fixture.label === 'string' ? fixture.label : undefined;
    var key = briefCacheKey(fixtureKey, fixtureLabel, hours, scheduleKey, observations);
    if (hasOwn(briefCache, key)) {
      return briefCache[key];
    }
    var result = buildSafetyBrief(fixture, observations, options);
    if (!result.ok) {
      return result;
    }
    return cacheBrief(key, result);
  }

  function verifySafetyBrief(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return { ok: false, reason: 'not an object', claimedDigest: null, computedDigest: null };
    }
    var claimed = payload.digest;
    if (typeof claimed !== 'string' || !/^[0-9a-f]{64}$/.test(claimed)) {
      return { ok: false, reason: 'missing or malformed digest', claimedDigest: typeof claimed === 'string' ? claimed : null, computedDigest: null };
    }
    var computed = sha256Hex(digestInputOf(payload));
    return {
      ok: computed === claimed,
      reason: computed === claimed ? 'digest matches' : 'payload altered after stamping',
      claimedDigest: claimed,
      computedDigest: computed
    };
  }

  /* Deterministic corruption for the tamper demo: returns a mutated copy. */
  function tamperSafetyBrief(payload) {
    if (!payload || typeof payload !== 'object') {
      return null;
    }
    var copy = JSON.parse(JSON.stringify(payload));
    if (Array.isArray(copy.schedules) && copy.schedules.length
      && isFiniteNumber(copy.schedules[0].peakApparentF)) {
      copy.schedules[0].peakApparentF += 1;
    } else {
      copy.tampered = true;
    }
    return copy;
  }

  function exportBriefJson(payload) {
    if (!payload || typeof payload !== 'object') { return null; }
    return JSON.stringify(payload, null, 2);
  }

  /* Export comments and Markdown are single-line contexts. Control characters
     cannot be allowed to create new spreadsheet rows or Markdown blocks. */
  function singleLineExportText(value) {
    if (value === null || value === undefined) { return ''; }
    return String(value)
      .replace(/[\r\n\u2028\u2029]+/g, ' ')
      .replace(/[\p{Cc}\p{Cf}]/gu, '');
  }

  /* Escape the Markdown constructs that can turn data into a table break,
     a link, raw HTML, or an image while leaving ordinary text readable. */
  function markdownEscape(value) {
    return singleLineExportText(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/\\/g, '\\\\')
      .replace(/`/g, '\\`')
      .replace(/\[/g, '\\[')
      .replace(/\]/g, '\\]')
      .replace(/\|/g, '\\|');
  }

  function exportBriefCsv(payload) {
    if (!payload || typeof payload !== 'object' || !Array.isArray(payload.schedules)) {
      return null;
    }
    var esc = policy.csvEscape;
    var lines = [
      '# STEMergent safety envelope brief',
      '# sha256 ' + singleLineExportText(payload.digest || ''),
      '# fixture ' + singleLineExportText(payload.fixture && payload.fixture.key)
        + ' | window ' + singleLineExportText(payload.window && payload.window.hoursRequested)
        + ' h from ' + singleLineExportText(payload.window && payload.window.anchorTime)
        + ' | selected ' + singleLineExportText(payload.selectedSchedule),
      '# synthetic fixture values only; unkeyed tamper detection digest, not a signature',
      '',
      [
        'Schedule', 'Practice Hours', 'Compliant Hours', 'Full Activity Hours',
        'Peak Apparent F', 'Peak Time', 'Lowest Apparent F', 'Lowest Time',
        'Worst Tier', 'Escalation Jumps', 'Safe Windows'
      ].map(esc).join(',')
    ];
    payload.schedules.forEach(function (row) {
      lines.push([
        row.label,
        row.scheduledHours,
        row.compliantHours,
        row.fullActivityHours,
        row.peakApparentF === null ? 'Not defined' : row.peakApparentF,
        row.peakTime === null ? 'None' : row.peakTime,
        row.lowestApparentF === null ? 'Not defined' : row.lowestApparentF,
        row.lowestTime === null ? 'None' : row.lowestTime,
        row.worstTier ? row.worstTier.name : 'None',
        row.escalationJumps,
        row.safeWindows.length
      ].map(esc).join(','));
    });
    return lines.join('\n') + '\n';
  }

  function exportBriefMarkdown(payload) {
    if (!payload || typeof payload !== 'object' || !Array.isArray(payload.schedules)) {
      return null;
    }
    var window_ = payload.window || {};
    var lines = [
      '# STEMergent Safety Envelope Brief',
      '',
      '- Fixture: ' + markdownEscape(payload.fixture && payload.fixture.label)
        + ' (' + markdownEscape(payload.fixture && payload.fixture.key) + '), labeled synthetic.',
      '- Window: ' + markdownEscape(window_.hoursRequested) + ' hours from anchor '
        + markdownEscape(window_.anchorTime) + ' (UTC offset ' + markdownEscape(window_.utcOffset) + ').',
      '- Selected schedule: ' + markdownEscape(payload.selectedSchedule) + '.',
      '- Forecast diagnostics: ' + markdownEscape(payload.diagnostics && payload.diagnostics.passCount)
        + ' of ' + markdownEscape(payload.diagnostics && payload.diagnostics.checkCount) + ' passed.',
      '- ' + markdownEscape(payload.note || ''),
      '',
      '| Schedule | Practice Hours | Compliant | Full Activity | Peak Apparent F | Lowest Apparent F | Worst Tier | Escalation Jumps | Safe Windows |',
      '| --- | --- | --- | --- | --- | --- | --- | --- | --- |'
    ];
    payload.schedules.forEach(function (row) {
      lines.push('| ' + markdownEscape(row.label)
        + ' | ' + markdownEscape(row.scheduledHours)
        + ' | ' + markdownEscape(row.compliantHours)
        + ' | ' + markdownEscape(row.fullActivityHours)
        + ' | ' + (row.peakApparentF === null ? 'Not defined' : markdownEscape(row.peakApparentF))
        + ' | ' + (row.lowestApparentF === null ? 'Not defined' : markdownEscape(row.lowestApparentF))
        + ' | ' + markdownEscape(row.worstTier ? row.worstTier.name : 'None')
        + ' | ' + markdownEscape(row.escalationJumps)
        + ' | ' + markdownEscape(row.safeWindows && row.safeWindows.length)
        + ' |');
    });
    lines.push('');
    lines.push('Digest (SHA-256, FIPS 180-4): `' + markdownEscape(payload.digest || '') + '`');
    lines.push('');
    return lines.join('\n');
  }

  /* -----------------------------------------------------------------------
     Strict share hash codec. The payload is canonical JSON inside base64url.
     Decoding is fail closed: wrong alphabet, bad length, broken UTF-8,
     non JSON text, non object roots, unknown keys, missing keys, hostile
     prototype keys, or out of range values all return null.
     ----------------------------------------------------------------------- */
  function normalizeLabState(raw, allowed) {
    allowed = allowed || DEFAULT_ALLOWED;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return null;
    }
    for (var b = 0; b < HASH_KEYS.length; b++) {
      if (!hasOwn(raw, HASH_KEYS[b])) { return null; }
    }
    var keys = Object.keys(raw);
    for (var i = 0; i < keys.length; i++) {
      if (HASH_KEYS.indexOf(keys[i]) === -1) { return null; }
    }
    if (hasOwn(raw, '__proto__') || hasOwn(raw, 'constructor') || hasOwn(raw, 'prototype')) {
      return null;
    }
    if (typeof raw.f !== 'string' || allowed.fixtures.indexOf(raw.f) === -1) { return null; }
    if (typeof raw.h !== 'number' || !Number.isInteger(raw.h) || allowed.hours.indexOf(raw.h) === -1) {
      return null;
    }
    if (typeof raw.s !== 'string' || allowed.schedules.indexOf(raw.s) === -1) { return null; }
    if (typeof raw.t !== 'string' || allowed.tabs.indexOf(raw.t) === -1) { return null; }
    return { f: raw.f, h: raw.h, s: raw.s, t: raw.t };
  }

  function encodeLabHash(state, allowed) {
    var normalized = normalizeLabState(state, allowed);
    if (!normalized) { return null; }
    return HASH_PREFIX + base64UrlEncode(JSON.stringify(normalized));
  }

  function decodeLabHash(hash, allowed) {
    if (typeof hash !== 'string' || hash.length === 0 || hash.length > 4096) {
      return null;
    }
    if (hash.indexOf(HASH_PREFIX) !== 0) { return null; }
    var body = hash.slice(HASH_PREFIX.length);
    var bytes = base64UrlDecode(body);
    if (!bytes) { return null; }
    var text = utf8Decode(bytes);
    if (text === null) { return null; }
    var parsed;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      return null;
    }
    return normalizeLabState(parsed, allowed);
  }

  /* -----------------------------------------------------------------------
     In page deterministic self tests. Every check recomputes a published or
     internal guarantee through the real code paths; the runner reports the
     same shape as the other verification panels so it can reuse the UI.
     ----------------------------------------------------------------------- */
  function runSelfTests() {
    var checks = [];
    function check(name, passed, detail) {
      checks.push({ name: name, passed: !!passed, detail: String(detail) });
    }

    check('SHA-256 empty message known answer',
      sha256Hex('') === 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      'FIPS 180-4 example vector one');

    check('SHA-256 abc known answer',
      sha256Hex('abc') === 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      'FIPS 180-4 example vector two');

    check('SHA-256 448 bit known answer',
      sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')
        === '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
      'two block message exercises the padding boundary');

    var hiSimple = engine.heatIndexDetail(80, 20);
    check('Heat index Steadman branch at 80 F and 20 percent',
      engine.heatIndex(80, 20) === 79 && hiSimple && hiSimple.branch === 'Steadman simple form',
      'averaged simple form stays under 80 and rounds to 79');

    check('Heat index Rothfusz worked example at 96 F and 65 percent',
      engine.heatIndex(96, 65) === 121,
      'published NWS worked example recomputes to 121');

    var hiLow = engine.heatIndexDetail(100, 10);
    check('Heat index low humidity adjustment branch reported',
      hiLow && hiLow.branch.indexOf('low humidity') !== -1 && engine.heatIndex(100, 10) === 94,
      'dry adjustment applies below 13 percent');

    var hiHigh = engine.heatIndexDetail(86, 88);
    check('Heat index high humidity adjustment branch reported',
      hiHigh && hiHigh.branch.indexOf('high humidity') !== -1 && engine.heatIndex(86, 88) === 104,
      'humid adjustment applies above 85 percent near 87 F');

    check('Heat index undefined below 80 F',
      engine.heatIndex(79.9, 60) === null && engine.heatIndex(79, 100) === null,
      'the NWS validity window refuses sub 80 readings');

    check('Wind chill validity window and published chart case',
      engine.windChill(20, 20) === 4.2
        && engine.windChill(50.1, 10) === null
        && engine.windChill(20, 2.9) === null
        && engine.windChill(20, -1) === null,
      '50 F and 3 mph bounds plus negative wind rejection');

    var rhClamp = engine.relativeHumidityDetail(70, 75);
    check('Magnus saturation clamp is reported, never silent',
      rhClamp && rhClamp.clamped === true && rhClamp.saturated === true && rhClamp.value === 100,
      'dew point above air temperature saturates at 100 percent');

    var diag = engine.buildHourlyForecast(fixtures.summer.observations, { hours: 24 }).diagnostics;
    check('Forecast 13 check diagnostics parity on the summer fixture',
      diag.checkCount === 13 && diag.passCount === 13 && diag.allPassed === true,
      'the lab consumes the same verified forecast as the engine tab');

    var escaped = policy.csvEscape('  =CMD()');
    check('CSV formula escaping triggers on the first non whitespace character',
      escaped.charAt(0) === "'",
      'leading whitespace cannot smuggle a spreadsheet formula');

    var briefProbe = buildSafetyBrief(fixtures.summer, fixtures.summer.observations, { hours: 12, schedule: 'adaptive' });
    var tampered = briefProbe.ok ? tamperSafetyBrief(briefProbe.brief) : null;
    check('Tamper detection flags an altered safety brief',
      briefProbe.ok && verifySafetyBrief(briefProbe.brief).ok === true
        && tampered && verifySafetyBrief(tampered).ok === false,
      'a one degree change flips the digest verification');

    var parityJson = briefProbe.ok ? JSON.parse(exportBriefJson(briefProbe.brief)) : null;
    var parityCsv = briefProbe.ok ? exportBriefCsv(briefProbe.brief) : '';
    var parityMd = briefProbe.ok ? exportBriefMarkdown(briefProbe.brief) : '';
    check('One digest across fingerprint, JSON, CSV header, and Markdown footer',
      briefProbe.ok
        && parityJson.digest === briefProbe.brief.digest
        && parityCsv.indexOf('# sha256 ' + briefProbe.brief.digest) !== -1
        && parityMd.indexOf(briefProbe.brief.digest) !== -1,
      'the cached payload stamps every artifact identically');

    var roundTrip = decodeLabHash(encodeLabHash({ f: 'winter', h: 24, s: 'adaptive', t: 'lab' }));
    check('Share hash round trips fixture, horizon, schedule, and tab',
      roundTrip !== null
        && roundTrip.f === 'winter' && roundTrip.h === 24
        && roundTrip.s === 'adaptive' && roundTrip.t === 'lab',
      'encode then decode restores every bookmarked field');

    check('Share hash fails closed on hostile and malformed input',
      decodeLabHash('#se=' + base64UrlEncode('{"f":"summer","h":12,"s":"adaptive","t":"lab","__proto__":{}}')) === null
        && decodeLabHash('#se=!!!') === null
        && decodeLabHash('#se=AAAAA') === null
        && decodeLabHash('') === null
        && decodeLabHash('#se=' + base64UrlEncode('[1,2]')) === null,
      'prototype keys, bad alphabet, bad length, and wrong roots all refuse');

    var compareProbe = compareSchedules(fixtures.summer.observations, { hours: 24 });
    check('Comparator produces all five schedule rows deterministically',
      compareProbe.ok && compareProbe.rows.length === 5
        && JSON.stringify(compareSchedules(fixtures.summer.observations, { hours: 24 }).rows)
          === JSON.stringify(compareProbe.rows),
      'identical input produces byte identical schedule rows');

    var envelopeProbe = heatEnvelope();
    var sawSteadman = envelopeProbe && envelopeProbe.rows.some(function (row) {
      return row.cells.some(function (cell) { return cell.branchKey === 'steadman'; });
    });
    var sawRothfusz = envelopeProbe && envelopeProbe.rows.some(function (row) {
      return row.cells.some(function (cell) { return cell.branchKey.indexOf('rothfusz') === 0; });
    });
    check('Envelope maps both heat index formula branches',
      !!(envelopeProbe && sawSteadman && sawRothfusz),
      'the surface shows where the simple form hands off to the regression');

    return {
      checks: checks,
      checkCount: checks.length,
      passCount: checks.filter(function (c) { return c.passed; }).length,
      allPassed: checks.every(function (c) { return c.passed; })
    };
  }

  return {
    PRACTICE_BLOCK_HOURS: PRACTICE_BLOCK_HOURS,
    SCHEDULES: SCHEDULES.map(function (s) {
      return {
        key: s.key, label: s.label, startHour: s.startHour,
        adaptive: s.adaptive, summary: s.summary
      };
    }),
    HASH_PREFIX: HASH_PREFIX,
    DEFAULT_ALLOWED: DEFAULT_ALLOWED,
    sha256Hex: sha256Hex,
    canonicalize: canonicalize,
    utf8Encode: utf8Encode,
    utf8Decode: utf8Decode,
    base64UrlEncode: base64UrlEncode,
    base64UrlDecode: base64UrlDecode,
    apparentForHour: apparentForHour,
    apparentKindForHour: apparentKindForHour,
    scheduleByKey: scheduleByKey,
    evaluateSchedule: evaluateSchedule,
    compareSchedules: compareSchedules,
    heatBranchKey: heatBranchKey,
    heatEnvelope: heatEnvelope,
    coldEnvelope: coldEnvelope,
    buildSafetyBrief: buildSafetyBrief,
    cachedSafetyBrief: cachedSafetyBrief,
    digestInputOf: digestInputOf,
    verifySafetyBrief: verifySafetyBrief,
    tamperSafetyBrief: tamperSafetyBrief,
    exportBriefJson: exportBriefJson,
    exportBriefCsv: exportBriefCsv,
    exportBriefMarkdown: exportBriefMarkdown,
    normalizeLabState: normalizeLabState,
    encodeLabHash: encodeLabHash,
    decodeLabHash: decodeLabHash,
    runSelfTests: runSelfTests
  };
});
