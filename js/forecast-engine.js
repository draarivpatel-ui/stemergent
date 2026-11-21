/*
 * STEMergent forecast engine.
 *
 * Pure, deterministic meteorology helpers plus a persistence based hourly
 * forecast builder. Everything runs offline on a labeled synthetic fixture.
 * No network calls of any kind happen in this file.
 *
 * Formulas implemented:
 * - Relative humidity from temperature and dew point (Magnus form).
 * - Heat index (National Weather Service algorithm: simple formula, then the
 *   Rothfusz regression with the dry and humid adjustments).
 * - Wind chill (National Weather Service formula, valid at or below 50 F and
 *   wind speeds of 3 mph or more).
 *
 * Validity contract: every helper rejects non finite or out of domain input
 * with null rather than clamping it into a plausible looking number. Values
 * that are clamped by the published algorithms themselves are reported
 * through the *Detail helpers, never hidden. The forecast builder validates
 * the whole observation series up front and attaches a diagnostics object
 * that independently recomputes every derived field.
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.StemergentForecast = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /*
   * Temperature offsets by hour of day, in degrees Fahrenheit, relative to a
   * neutral point. The forecast applies the difference between the target
   * hour and the anchor hour, damped so the model does not overreach.
   */
  var DIURNAL_OFFSETS_F = [-4, -5, -6, -7, -7, -6, -3, 0, 3, 6, 8, 10, 11, 12, 12, 11, 9, 7, 4, 1, -1, -2, -3, -3];
  var DIURNAL_DAMPING = 0.85;

  /* Wind decays toward this floor across the forecast window. */
  var WIND_FLOOR_MPH = 6;
  var WIND_DECAY = 0.92;
  var MAX_FORECAST_HOURS = 72;

  var FORECAST_METHOD = 'Persistence with a fixed diurnal adjustment';
  var HEAT_INDEX_MIN_TEMP_F = 80;
  var WIND_CHILL_MAX_TEMP_F = 50;
  var WIND_CHILL_MIN_WIND_MPH = 3;
  var MIN_TEMP_F = -100;
  var MAX_TEMP_F = 150;
  var MIN_DEW_POINT_F = -150;
  var MAX_DEW_POINT_F = 150;
  var MAX_WIND_MPH = 200;
  var MIN_YEAR = 1000;
  var MAX_YEAR = 9999;
  var ISO_TIME_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(Z|[+-]\d{2}:\d{2})$/;

  function isFiniteNumber(value) {
    return typeof value === 'number' && Number.isFinite(value);
  }

  function isInRange(value, minimum, maximum) {
    return isFiniteNumber(value) && value >= minimum && value <= maximum;
  }

  function isTemperature(value) {
    return isInRange(value, MIN_TEMP_F, MAX_TEMP_F);
  }

  function toCelsius(fahrenheit) {
    return (fahrenheit - 32) * 5 / 9;
  }

  /* Magnus form saturation vapor pressure in hectopascals. */
  function saturationVaporPressure(celsius) {
    return 6.112 * Math.exp((17.67 * celsius) / (celsius + 243.5));
  }

  /*
   * Relative humidity in percent from air temperature and dew point, both in
   * degrees Fahrenheit. Returns null for non numeric, non finite, or
   * physically implausible input. The published Magnus ratio is clamped to
   * 0 through 100 (a dew point above the air temperature saturates at 100),
   * and relativeHumidityDetail reports that clamp instead of hiding it.
   */
  function relativeHumidityDetail(tempF, dewPointF) {
    if (!isTemperature(tempF) || !isInRange(dewPointF, MIN_DEW_POINT_F, MAX_DEW_POINT_F)) {
      return null;
    }
    var ratio = saturationVaporPressure(toCelsius(dewPointF))
      / saturationVaporPressure(toCelsius(tempF));
    if (!Number.isFinite(ratio)) {
      return null;
    }
    var raw = 100 * ratio;
    var value = Math.max(0, Math.min(100, raw));
    return {
      value: value,
      raw: raw,
      clamped: value !== raw,
      saturated: dewPointF >= tempF
    };
  }

  function relativeHumidity(tempF, dewPointF) {
    var detail = relativeHumidityDetail(tempF, dewPointF);
    return detail === null ? null : detail.value;
  }

  /*
   * Heat index in whole degrees Fahrenheit following the National Weather
   * Service algorithm. Returns null below 80 F, where the index is not
   * defined, and null for humidity outside 0 through 100. The simple
   * Steadman form runs first; when its average with the air temperature
   * reaches 80, the full Rothfusz regression takes over, with the published
   * low humidity and high humidity adjustments.
   *
   * The published algorithm can read below the air temperature in very dry
   * air. That is a known property of the formula, not an error, so the value
   * is returned unchanged and flagged through belowAirTemperature rather
   * than being silently clamped to the air temperature.
   */
  function heatIndexDetail(tempF, rhPercent) {
    if (!isTemperature(tempF) || !isFiniteNumber(rhPercent)) {
      return null;
    }
    if (tempF < HEAT_INDEX_MIN_TEMP_F || rhPercent < 0 || rhPercent > 100) {
      return null;
    }
    var simple = 0.5 * (tempF + 61.0 + ((tempF - 68.0) * 1.2) + (rhPercent * 0.094));
    var averaged = (tempF + simple) / 2;
    var value;
    var branch;
    if (averaged < 80) {
      value = averaged;
      branch = 'Steadman simple form';
    } else {
      var t2 = tempF * tempF;
      var r2 = rhPercent * rhPercent;
      value = -42.379
        + 2.04901523 * tempF
        + 10.14333127 * rhPercent
        - 0.22475541 * tempF * rhPercent
        - 0.00683783 * t2
        - 0.05481717 * r2
        + 0.00122874 * t2 * rhPercent
        + 0.00085282 * tempF * r2
        - 0.00000199 * t2 * r2;
      branch = 'Rothfusz regression';
      var adjustments = [];
      if (rhPercent < 13 && tempF >= 80 && tempF <= 112) {
        value -= ((13 - rhPercent) / 4) * Math.sqrt((17 - Math.abs(tempF - 95)) / 17);
        adjustments.push('low humidity');
      }
      if (rhPercent > 85 && tempF >= 80 && tempF <= 87) {
        value += ((rhPercent - 85) / 10) * ((87 - tempF) / 5);
        adjustments.push('high humidity');
      }
      if (adjustments.length) {
        branch += ' with ' + adjustments.join(' and ') + ' adjustment';
      }
    }
    if (!Number.isFinite(value)) {
      return null;
    }
    return {
      value: Math.round(value),
      raw: value,
      branch: branch,
      belowAirTemperature: value < tempF,
      defined: true
    };
  }

  function heatIndex(tempF, rhPercent) {
    var detail = heatIndexDetail(tempF, rhPercent);
    return detail === null ? null : detail.value;
  }

  /*
   * Wind chill in degrees Fahrenheit to one decimal, National Weather Service
   * formula. Returns null outside the validity window: air temperature above
   * 50 F, wind below 3 mph, or any non finite value. Negative wind is
   * physically impossible and is rejected rather than producing a number.
   */
  function windChill(tempF, windMph) {
    if (!isTemperature(tempF) || !isInRange(windMph, 0, MAX_WIND_MPH)) {
      return null;
    }
    if (tempF > WIND_CHILL_MAX_TEMP_F || windMph < WIND_CHILL_MIN_WIND_MPH) {
      return null;
    }
    var v = Math.pow(windMph, 0.16);
    var wc = 35.74 + (0.6215 * tempF) - (35.75 * v) + (0.4275 * tempF * v);
    if (!Number.isFinite(wc)) {
      return null;
    }
    return Math.round(wc * 10) / 10;
  }

  /* Sky cover categories, in percent cloud cover. Out of range is Unknown. */
  function cloudCategory(percent) {
    if (!isFiniteNumber(percent) || percent < 0 || percent > 100) {
      return 'Unknown';
    }
    if (percent <= 10) { return 'Clear'; }
    if (percent <= 30) { return 'Mostly Clear'; }
    if (percent <= 60) { return 'Partly Cloudy'; }
    if (percent <= 90) { return 'Mostly Cloudy'; }
    return 'Cloudy';
  }

  /* Wind categories by sustained speed in miles per hour. */
  function windCategory(mph) {
    if (!isFiniteNumber(mph) || mph < 0) {
      return 'Unknown';
    }
    if (mph < 4) { return 'Calm'; }
    if (mph < 10) { return 'Light Wind'; }
    if (mph < 18) { return 'Breezy'; }
    if (mph < 28) { return 'Windy'; }
    return 'Very Windy';
  }

  /*
   * The shared timestamp gate. Only complete, offset bearing timestamps in
   * calendar years 1000 through 9999 are supported. A calendar round trip
   * rejects normalized dates, and no input is coerced into a string.
   */
  function parseIsoTime(isoTime) {
    if (typeof isoTime !== 'string') { return null; }
    var match = ISO_TIME_PATTERN.exec(isoTime);
    if (!match || match[0] !== isoTime) {
      return null;
    }
    var year = Number(match[1]);
    var month = Number(match[2]);
    var day = Number(match[3]);
    var hour = Number(match[4]);
    var minute = Number(match[5]);
    var second = Number(match[6]);
    var offset = match[7];
    var offsetHours = offset === 'Z' ? 0 : Number(offset.slice(1, 3));
    var offsetMinutes = offset === 'Z' ? 0 : Number(offset.slice(4, 6));
    if (year < MIN_YEAR || year > MAX_YEAR || month < 1 || month > 12
      || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59
      || offsetHours > 23 || offsetMinutes > 59) {
      return null;
    }
    var calendar = new Date(0);
    calendar.setUTCFullYear(year, month - 1, day);
    calendar.setUTCHours(hour, minute, second, 0);
    if (calendar.getUTCFullYear() !== year || calendar.getUTCMonth() !== month - 1
      || calendar.getUTCDate() !== day) {
      return null;
    }
    var signedOffset = (offsetHours * 60 + offsetMinutes) * (offset.charAt(0) === '-' ? -1 : 1);
    return {
      hour: hour, minute: minute, second: second,
      date: isoTime.slice(0, 10), offset: offset,
      wallTimeMs: calendar.getTime(),
      epochMs: calendar.getTime() - signedOffset * 60000
    };
  }

  /* Hour of day, 0 to 23, from a strictly validated local timestamp. */
  function hourOf(isoTime) {
    var parsed = parseIsoTime(isoTime);
    return parsed ? parsed.hour : null;
  }

  function pad2(number) {
    return (number < 10 ? '0' : '') + number;
  }

  /* Human label like "2 PM" or "12 AM" from an ISO style local time string. */
  function hourLabel(isoTime) {
    var h = hourOf(isoTime);
    if (h === null) {
      return 'Unknown';
    }
    var isAm = h < 12;
    var h12 = h % 12 === 0 ? 12 : h % 12;
    return h12 + ' ' + (isAm ? 'AM' : 'PM');
  }

  /* Local clock label, with a date when the forecast crosses midnight. */
  function timeLabel(isoTime, includeDate) {
    var parsed = parseIsoTime(isoTime);
    if (!parsed) { return 'Unknown'; }
    var clock = String(parsed.hour % 12 || 12);
    if (parsed.minute || parsed.second) { clock += ':' + pad2(parsed.minute); }
    if (parsed.second) { clock += ':' + pad2(parsed.second); }
    clock += parsed.hour < 12 ? ' AM' : ' PM';
    return (includeDate ? parsed.date + ' ' : '') + clock;
  }

  /*
   * Shifts an ISO style local time string forward by whole hours. The
   * original UTC offset, minutes, and seconds are preserved instead of being
   * rewritten to a hardcoded value. UTC fields are used as pure calendar
   * arithmetic on the wall clock fields, so results never depend on the
   * machine time zone. Returns the original input unchanged for unsupported
   * timestamps, non integer shifts, or calendar overflow.
   */
  function shiftIsoHour(isoTime, addHours) {
    var parsed = parseIsoTime(isoTime);
    if (!parsed || !isFiniteNumber(addHours) || !Number.isInteger(addHours)) {
      return isoTime;
    }
    var shifted = new Date(parsed.wallTimeMs + addHours * 3600000);
    if (Number.isNaN(shifted.getTime()) || shifted.getUTCFullYear() < MIN_YEAR
      || shifted.getUTCFullYear() > MAX_YEAR) {
      return isoTime;
    }
    return shifted.getUTCFullYear() + '-' + pad2(shifted.getUTCMonth() + 1)
      + '-' + pad2(shifted.getUTCDate()) + 'T' + pad2(shifted.getUTCHours())
      + ':' + pad2(shifted.getUTCMinutes()) + ':' + pad2(shifted.getUTCSeconds())
      + parsed.offset;
  }

  /*
   * Validates one observation. Returns an error string or null. This is the
   * single gate that keeps NaN, Infinity, and out of domain readings out of
   * the forecast, the ribbon colors, and the discussion text.
   */
  function observationError(obs, index) {
    var where = 'Observation ' + index;
    if (!obs || typeof obs !== 'object' || Array.isArray(obs)) {
      return where + ' must be an object.';
    }
    if (!parseIsoTime(obs.time)) {
      return where + ' has an invalid local time string.';
    }
    if (!isTemperature(obs.temperatureF)) {
      return where + ' temperature must be a finite number from -100 to 150 F.';
    }
    if (!isInRange(obs.dewPointF, MIN_DEW_POINT_F, MAX_DEW_POINT_F)) {
      return where + ' dew point must be a finite number from -150 to 150 F.';
    }
    if (!isInRange(obs.windSpeedMph, 0, MAX_WIND_MPH)) {
      return where + ' wind speed must be a finite number from 0 to 200 mph.';
    }
    if (!isInRange(obs.cloudCoverPercent, 0, 100)) {
      return where + ' sky cover must be a finite number from 0 to 100 percent.';
    }
    return null;
  }

  function validateObservations(observations) {
    if (!Array.isArray(observations) || observations.length === 0) {
      return { ok: false, error: 'The observation series must be a non empty array.' };
    }
    var previousEpoch = null;
    for (var i = 0; i < observations.length; i++) {
      var error = observationError(observations[i], i);
      if (error) {
        return { ok: false, error: error, index: i };
      }
      var epoch = parseIsoTime(observations[i].time).epochMs;
      if (i > 0 && epoch <= previousEpoch) {
        return { ok: false, error: 'Observation ' + i + ' must come after its predecessor in time.', index: i };
      }
      previousEpoch = epoch;
    }
    return { ok: true, observationCount: observations.length };
  }

  function forecastTemperature(anchor, hourAhead) {
    var anchorHour = hourOf(anchor.time);
    var targetHour = (anchorHour + hourAhead) % 24;
    return Math.round((anchor.temperatureF
      + (DIURNAL_OFFSETS_F[targetHour] - DIURNAL_OFFSETS_F[anchorHour]) * DIURNAL_DAMPING) * 10) / 10;
  }

  /*
   * Builds a deterministic hourly forecast from an observation series. The
   * last observation anchors the forecast: temperature follows the fixed
   * diurnal offset table, dew point persists, wind eases toward a floor, and
   * sky cover persists. Same input in, same forecast out, every time.
   * Returns null for any invalid request; explainForecastRequest is the
   * variant that reports exactly why.
   */
  function buildHourlyForecast(observations, options) {
    var request = explainForecastRequest(observations, options);
    if (!request.ok) { return null; }
    var hours = request.hours;
    var anchor = observations[observations.length - 1];
    var startDew = anchor.dewPointF;
    var startWind = anchor.windSpeedMph;
    var cloud = anchor.cloudCoverPercent;
    var direction = typeof anchor.windDirection === 'string' ? anchor.windDirection : '';

    var out = [];
    for (var i = 1; i <= hours; i++) {
      var temp = forecastTemperature(anchor, i);
      var wind = WIND_FLOOR_MPH + (startWind - WIND_FLOOR_MPH) * Math.pow(WIND_DECAY, i);
      wind = Math.round(wind * 10) / 10;
      var rhDetail = relativeHumidityDetail(temp, startDew);
      if (rhDetail === null) { return null; }
      var rh = Math.round(rhDetail.value * 10) / 10;
      var hiDetail = heatIndexDetail(temp, rh);
      out.push({
        time: shiftIsoHour(anchor.time, i),
        temperatureF: temp,
        dewPointF: startDew,
        windSpeedMph: wind,
        windDirection: direction,
        cloudCoverPercent: cloud,
        relativeHumidity: rh,
        humidityClamped: rhDetail ? rhDetail.clamped : false,
        heatIndexF: hiDetail === null ? null : hiDetail.value,
        heatIndexBranch: hiDetail ? hiDetail.branch : null,
        heatIndexBelowAirTemperature: hiDetail ? hiDetail.belowAirTemperature : false,
        windChillF: windChill(temp, wind),
        cloudCategory: cloudCategory(cloud),
        windCategory: windCategory(wind)
      });
    }

    return {
      method: FORECAST_METHOD,
      source: 'Labeled synthetic fixture',
      anchor: anchor,
      hours: out,
      diagnostics: buildDiagnostics(out, anchor, request.observationCount, hours)
    };
  }

  /*
   * Analytical verification of a finished forecast. Every check is derived
   * from the returned hours, not from the inputs, so it catches a broken
   * pipeline rather than restating it. Checks are pure and deterministic.
   */
  function buildDiagnostics(hours, anchor, observationCount, requestedHours) {
    var checks = [];
    function check(name, passed, detail) {
      checks.push({ name: name, passed: !!passed, detail: String(detail) });
    }

    check('Hour count matches request', hours.length === requestedHours,
      hours.length + ' of ' + requestedHours + ' hours produced');

    var supportedNumbers = hours.every(function (h) {
      return isTemperature(h.temperatureF)
        && isInRange(h.dewPointF, MIN_DEW_POINT_F, MAX_DEW_POINT_F)
        && isInRange(h.windSpeedMph, 0, MAX_WIND_MPH)
        && isInRange(h.cloudCoverPercent, 0, 100)
        && isInRange(h.relativeHumidity, 0, 100)
        && [h.heatIndexF, h.windChillF].every(function (value) {
          return value === null || isFiniteNumber(value);
        });
    });
    check('Numeric fields stay within supported domains', supportedNumbers,
      supportedNumbers ? 'all required fields finite and in range' : 'a missing or out of domain value reached the output');

    var parsedAnchor = parseIsoTime(anchor.time);
    var parsedTimes = hours.map(function (h) { return parseIsoTime(h.time); });
    var timesMatchSchedule = hours.every(function (h, i) {
      return parsedAnchor && parsedTimes[i]
        && parsedTimes[i].epochMs === parsedAnchor.epochMs + (i + 1) * 3600000;
    });
    check('Forecast times match the hourly schedule', timesMatchSchedule,
      timesMatchSchedule ? 'every UTC instant is its scheduled hour after the anchor' : 'a timestamp differs from its scheduled hour');

    var offsetsPreserved = parsedTimes.every(function (parsed) {
      return parsed && parsedAnchor && parsed.offset === parsedAnchor.offset;
    });
    check('Anchor UTC offset preserved', offsetsPreserved,
      offsetsPreserved ? 'offset carried through every hour' : 'offset changed during shifting');

    var expectedStep = hours.length ? Math.round(
      (anchor.temperatureF
        + (DIURNAL_OFFSETS_F[hourOf(hours[0].time)] - DIURNAL_OFFSETS_F[hourOf(anchor.time)])
        * DIURNAL_DAMPING) * 10
    ) / 10 : 0;
    var firstStepMatches = hours.length === 0 || hours[0].temperatureF === expectedStep;
    check('First diurnal step matches offset table', firstStepMatches,
      'observed ' + (hours.length ? hours[0].temperatureF : 'no hours') + ' F, table ' + expectedStep + ' F');

    function matchesExpected(actual, expected, tolerance) {
      if (expected === null) { return actual === null; }
      return isFiniteNumber(actual) && Math.abs(actual - expected) <= tolerance;
    }

    var rhIndependent = hours.every(function (h) {
      var expected = relativeHumidity(h.temperatureF, h.dewPointF);
      return expected === null
        ? h.relativeHumidity === null
        : h.relativeHumidity === Math.round(expected * 10) / 10;
    });
    check('Humidity recomputes from published fields', rhIndependent,
      rhIndependent ? 'every hour matches an independent Magnus recompute' : 'humidity drifted');

    var hiIndependent = hours.every(function (h) {
      return matchesExpected(h.heatIndexF, heatIndex(h.temperatureF, h.relativeHumidity), 0);
    });
    check('Heat index recomputes from published fields', hiIndependent,
      hiIndependent ? 'every hour matches an independent heat index recompute' : 'heat index drifted');

    var wcIndependent = hours.every(function (h) {
      return matchesExpected(h.windChillF, windChill(h.temperatureF, h.windSpeedMph), 0);
    });
    check('Wind chill recomputes from published fields', wcIndependent,
      wcIndependent ? 'every hour matches an independent wind chill recompute' : 'wind chill drifted');

    var windIndependent = hours.every(function (h, i) {
      var expected = Math.round((WIND_FLOOR_MPH
        + (anchor.windSpeedMph - WIND_FLOOR_MPH) * Math.pow(WIND_DECAY, i + 1)) * 10) / 10;
      return h.windSpeedMph === expected;
    });
    check('Wind matches the published decay formula', windIndependent,
      windIndependent ? 'every rounded wind value matches the anchor, floor, and decay' : 'wind differs from the rounded decay formula');

    var skyPersists = hours.every(function (h) {
      return h.cloudCoverPercent === anchor.cloudCoverPercent;
    });
    check('Sky cover persists from anchor', skyPersists,
      skyPersists ? 'all hours equal anchor sky cover' : 'sky cover drifted');

    var persistedFields = hours.every(function (h) {
      return h.dewPointF === anchor.dewPointF
        && h.windDirection === (typeof anchor.windDirection === 'string' ? anchor.windDirection : '');
    });
    check('Dew point and wind direction persist from anchor', persistedFields,
      persistedFields ? 'every hour carries the anchor dew point and wind direction' : 'a persisted anchor field drifted');

    var categoryLabels = hours.every(function (h) {
      return h.cloudCategory === cloudCategory(h.cloudCoverPercent)
        && h.windCategory === windCategory(h.windSpeedMph);
    });
    check('Category labels recompute from published fields', categoryLabels,
      categoryLabels ? 'cloud and wind categories match an independent recompute' : 'a category label does not match its source value');

    var derivedFlags = hours.every(function (h) {
      var rhDetail = relativeHumidityDetail(h.temperatureF, h.dewPointF);
      var hiDetail = heatIndexDetail(h.temperatureF, h.relativeHumidity);
      return h.humidityClamped === (rhDetail ? rhDetail.clamped : false)
        && h.heatIndexBelowAirTemperature === (hiDetail ? hiDetail.belowAirTemperature : false)
        && h.heatIndexBranch === (hiDetail ? hiDetail.branch : null);
    });
    check('Derived flags recompute from published fields', derivedFlags,
      derivedFlags ? 'clamp, branch, and below air flags match an independent recompute' : 'a derived flag does not match its recompute');

    var clamps = hours.filter(function (h) { return h.humidityClamped; }).length;
    var belowAir = hours.filter(function (h) { return h.heatIndexBelowAirTemperature; }).length;
    return {
      observationCount: observationCount,
      hoursRequested: requestedHours,
      hoursProduced: hours.length,
      checks: checks,
      checkCount: checks.length,
      passCount: checks.filter(function (c) { return c.passed; }).length,
      allPassed: checks.every(function (c) { return c.passed; }),
      humidityClampCount: clamps,
      heatIndexBelowAirTemperatureCount: belowAir,
      anchorTime: anchor.time,
      anchorTemperatureF: anchor.temperatureF,
      anchorWindMph: anchor.windSpeedMph,
      anchorUtcOffset: parsedAnchor ? parsedAnchor.offset : 'unknown'
    };
  }

  /* Phrase describing where a heat index value sits on the risk scale. */
  function heatPhrase(hi) {
    if (hi >= 125) { return 'deep in the extreme danger range.'; }
    if (hi >= 103) { return 'which crosses the danger threshold for outdoor exertion.'; }
    if (hi >= 90) { return 'inside the extreme caution band.'; }
    if (hi >= 80) { return 'in the caution band.'; }
    return 'which stays in the normal range.';
  }

  /*
   * Writes a forecast discussion from computed values using fixed templates.
   * Every sentence is deterministic: the same forecast always produces the
   * same discussion text. Headlines name the actual period instead of
   * asserting an afternoon that may not be in the window.
   */
  function buildDiscussion(forecast) {
    if (!forecast || !Array.isArray(forecast.hours) || forecast.hours.length === 0) {
      return null;
    }
    var hours = forecast.hours;
    var first = hours[0];
    var last = hours[hours.length - 1];
    var anchor = forecast.anchor && typeof forecast.anchor.time === 'string'
      ? forecast.anchor : first;
    var peak = hours.reduce(function (a, b) {
      var bt = isFiniteNumber(b.temperatureF) ? b.temperatureF : -Infinity;
      var at = isFiniteNumber(a.temperatureF) ? a.temperatureF : -Infinity;
      return bt > at ? b : a;
    }, first);

    var withHi = hours.filter(function (h) { return isFiniteNumber(h.heatIndexF); });
    var peakHi = withHi.length
      ? withHi.reduce(function (a, b) { return b.heatIndexF > a.heatIndexF ? b : a; })
      : null;

    var withWc = hours.filter(function (h) { return isFiniteNumber(h.windChillF); });
    var minWc = withWc.length
      ? withWc.reduce(function (a, b) { return b.windChillF < a.windChillF ? b : a; })
      : null;

    var anchorTime = typeof anchor.time === 'string' ? anchor.time : '';
    var includeDates = hours.some(function (h) {
      return typeof h.time === 'string' && h.time.slice(0, 10) !== anchorTime.slice(0, 10);
    });
    function label(time) { return timeLabel(time, includeDates); }
    var direction = anchor.windDirection || '';
    var directionPhrase = direction ? ' out of the ' + direction : '';
    var windowLabel = label(first.time) + ' to ' + label(last.time);

    var headline;
    if (peakHi && peakHi.heatIndexF >= 103) {
      headline = 'Dangerous heat builds across the ' + windowLabel + ' window.';
    } else if (peakHi && peakHi.heatIndexF >= 90) {
      headline = 'Heat builds with caution level indexes from ' + windowLabel + '.';
    } else if (minWc && minWc.windChillF <= 0) {
      headline = 'Bitter cold settles in with biting winds from ' + windowLabel + '.';
    } else if (minWc) {
      headline = 'Cold holds on with noticeable wind chills from ' + windowLabel + '.';
    } else {
      headline = 'Quiet weather holds from ' + windowLabel + '.';
    }

    var sentences = [];
    if (isFiniteNumber(peak.temperatureF)) {
      sentences.push('Peak temperature lands near ' + Math.round(peak.temperatureF)
        + ' degrees around ' + label(peak.time) + '.');
    }

    if (peakHi) {
      sentences.push('The heat index peaks near ' + peakHi.heatIndexF
        + ' at ' + label(peakHi.time) + ', ' + heatPhrase(peakHi.heatIndexF));
    }
    if (minWc) {
      sentences.push('Wind chill bottoms out near ' + Math.round(minWc.windChillF)
        + ' degrees at ' + label(minWc.time) + ', so plan layers for anyone standing outside.');
    }

    if (isFiniteNumber(first.windSpeedMph) && isFiniteNumber(last.windSpeedMph)) {
      var windTrend;
      if (last.windSpeedMph < first.windSpeedMph - 0.05) {
        windTrend = 'easing toward';
      } else if (last.windSpeedMph > first.windSpeedMph + 0.05) {
        windTrend = 'building toward';
      } else {
        windTrend = 'holding near';
      }
      sentences.push('Winds run' + directionPhrase + ' near ' + Math.round(first.windSpeedMph)
        + ' mph early, ' + windTrend + ' ' + Math.round(last.windSpeedMph) + ' mph by '
        + label(last.time) + '.');
    }

    if (isFiniteNumber(anchor.cloudCoverPercent)) {
      sentences.push('Sky cover holds near ' + anchor.cloudCoverPercent + ' percent through the period, '
        + cloudCategory(anchor.cloudCoverPercent).toLowerCase() + '.');
    }

    if (peakHi && peakHi.heatIndexF >= 103) {
      sentences.push('Shift outdoor exertion to early morning and move the rest indoors during the warmest hours.');
    } else if (peakHi && peakHi.heatIndexF >= 90) {
      sentences.push('Build in water breaks and shade through the warmest hours.');
    } else if (peakHi) {
      sentences.push('Comfortable heat levels allow a normal outdoor schedule.');
    } else if (minWc && minWc.windChillF <= 0) {
      sentences.push('Cover exposed skin and keep outdoor stands short during the coldest hours.');
    } else if (minWc) {
      sentences.push('Cold is noticeable but manageable with standard winter gear.');
    } else {
      sentences.push('Mild conditions support a normal schedule.');
    }

    return {
      headline: headline,
      sentences: sentences,
      text: headline + ' ' + sentences.join(' '),
      windowLabel: windowLabel
    };
  }

  /*
   * Explains why a forecast request was rejected. This is the diagnostic
   * counterpart to buildHourlyForecast returning null, so the UI never has
   * to guess at a silent clamp or a silent failure.
   */
  function explainForecastRequest(observations, options) {
    options = options || {};
    var hours = options.hours === undefined ? 12 : options.hours;
    if (!isFiniteNumber(hours) || !Number.isInteger(hours) || hours < 1 || hours > MAX_FORECAST_HOURS) {
      return { ok: false, error: 'Forecast length must be a whole number of hours from 1 to ' + MAX_FORECAST_HOURS + '.' };
    }
    var validation = validateObservations(observations);
    if (!validation.ok) {
      return { ok: false, error: validation.error, index: validation.index };
    }
    var anchor = observations[observations.length - 1];
    var anchorEpoch = parseIsoTime(anchor.time).epochMs;
    for (var i = 1; i <= hours; i++) {
      if (!isTemperature(forecastTemperature(anchor, i))) {
        return { ok: false, error: 'Forecast hour ' + i + ' temperature must stay from '
          + MIN_TEMP_F + ' to ' + MAX_TEMP_F + ' F.', forecastHour: i };
      }
      var shifted = parseIsoTime(shiftIsoHour(anchor.time, i));
      if (!shifted || shifted.epochMs !== anchorEpoch + i * 3600000) {
        return { ok: false, error: 'Forecast hour ' + i + ' falls outside calendar years '
          + MIN_YEAR + ' to ' + MAX_YEAR + '.', forecastHour: i };
      }
    }
    return { ok: true, observationCount: validation.observationCount, hours: hours };
  }

  return {
    relativeHumidity: relativeHumidity,
    relativeHumidityDetail: relativeHumidityDetail,
    heatIndex: heatIndex,
    heatIndexDetail: heatIndexDetail,
    windChill: windChill,
    cloudCategory: cloudCategory,
    windCategory: windCategory,
    hourOf: hourOf,
    hourLabel: hourLabel,
    timeLabel: timeLabel,
    shiftIsoHour: shiftIsoHour,
    validateObservations: validateObservations,
    explainForecastRequest: explainForecastRequest,
    buildHourlyForecast: buildHourlyForecast,
    buildDiagnostics: buildDiagnostics,
    buildDiscussion: buildDiscussion,
    DIURNAL_OFFSETS_F: DIURNAL_OFFSETS_F,
    DIURNAL_DAMPING: DIURNAL_DAMPING,
    WIND_FLOOR_MPH: WIND_FLOOR_MPH,
    WIND_DECAY: WIND_DECAY,
    MAX_FORECAST_HOURS: MAX_FORECAST_HOURS,
    FORECAST_METHOD: FORECAST_METHOD
  };
});
