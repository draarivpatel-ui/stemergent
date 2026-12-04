# STEMergent

An offline forecast engine and heat safety policy tracker for planning practices and events
around dangerous heat and cold. It is a static page that runs entirely in the browser, computes
every value locally from fixed formulas, and ships with labeled synthetic fixtures. No network
access, no keys, no dependencies, no build step.

- **Live demo:** [https://aariv.xyz/stemergent/](https://aariv.xyz/stemergent/)
- **Demo video:** [video/demo.mp4](video/demo.mp4)
- **Devpost copy:** [DEVPOST_SUBMISSION.md](DEVPOST_SUBMISSION.md)

## What it does

The page has four modules, switched by keyboard navigable tabs.

**Forecast Engine.** Select one of two labeled synthetic fixtures (a summer heat wave or a winter
cold snap, 30 invented hourly observations each) and choose a 6, 12, 24, or 48 hour window. The
engine produces an hourly outlook with a color temperature ribbon, an hourly table, a written
forecast discussion assembled from fixed templates, and an analytical verification panel. Each of
the thirteen verification checks recomputes a derived field independently from the published hour
values. Identical input produces byte identical output, every time.

**Heat Policy Tracker.** Log practice and event decisions against five heat safety tiers modeled
on National Weather Service heat risk categories. Each decision is checked for compliance, the
tracker records escalations when conditions climb a tier between decisions, and the season file
exports as CSV or JSON from the browser. A second verification panel recomputes every tier,
verdict, date, and escalation jump from the stored records before export. Decisions persist to
local storage in the browser; nothing is transmitted anywhere.

**Departments.** A registry of departments, roles with permissions, and season calendars with
blackout dates. The module behind this panel is isolated, with its own test file group and a
boundary document in DEPARTMENT.md.

**Safety Envelope Lab.** A planning lab built on the same forecast and policy engines. Five
practice schedules (four fixed clock blocks plus a tier gated adaptive shift) are compared over
the selected fixture and window, with peak and lowest apparent temperature, worst tier, compliant
hours, escalation jumps, and safe windows per schedule. An inline SVG chart plots apparent
temperature against the five tier bands, and an SVG heat index matrix covers 70 to 115 F at 10 to
100 percent humidity with exact formula branch and tier edge markings. A canonical payload is
stamped with a pure JavaScript SHA-256 (FIPS 180-4) digest and exported as JSON, formula safe CSV,
or Markdown, with interactive verify and tamper checks. State round trips through a strict `#se=`
URL hash codec, and an in page self test runner reports 18 deterministic checks.

## Weather math implemented

- **Heat index.** The National Weather Service algorithm: the simple Steadman form first, then the
  Rothfusz regression with the published low humidity and high humidity adjustments. It returns no
  value below 80 F, matching NWS practice, and rejects humidity outside 0 to 100 percent. The
  reported branch is available through `heatIndexDetail`. In very dry air the published formula
  can read below the air temperature; that behavior is preserved and flagged rather than clamped.
  When the simple branch is selected, the published result is its average with air temperature.
- **Wind chill.** The National Weather Service formula, valid at or below 50 F and winds of 3 mph
  or more. It returns no value outside that window and rejects negative wind speeds.
- **Relative humidity.** Temperature and dew point through the Magnus saturation vapor pressure
  form. A dew point above the air temperature saturates at 100 percent; the clamp is reported
  through `relativeHumidityDetail` so it is never silent.
- **Forecast method.** Persistence with a fixed diurnal adjustment. The last observation anchors
  the outlook; temperature follows a fixed hour of day offset table, wind eases toward a floor,
  dew point and sky cover persist. This is an educational model, not numerical weather prediction.

## Validity and diagnostics

Every numeric helper rejects non finite or out of domain input with `null` rather than clamping it
into a plausible looking number. `validateObservations` gates the whole series up front, checking
complete timestamps, real calendar dates in years 1000 through 9999, clock fields, UTC offsets,
temperatures, dew points, wind speeds, sky cover, and strictly ascending UTC instants.
`explainForecastRequest` reports the exact reason and index when a request is refused, so a failure
is never silent.

Computed temperatures must also stay from -100 to 150 F throughout the requested window. A request
that leaves that domain is refused with an explanation. Humidity must be present whenever its
inputs are admissible; a missing derived value cannot pass verification by being null.

`buildHourlyForecast` attaches a diagnostics object with thirteen checks: hour count, numeric
domains, ascending times, preserved UTC offset, first diurnal step, independent
recomputation of humidity, heat index, wind chill, wind decay direction, and sky persistence,
dew point and wind direction persistence, category labels, and derived flags. A
`verify()` method on the tracker performs the analogous six checks on the season file, passing
6 of 6 on a clean season. Both are pure, deterministic, and derived from the returned records
rather than from the inputs.

## Correctness fixes in this revision

- `shiftIsoHour` now preserves the fixture's UTC offset, minutes, and seconds. The winter fixture
  keeps `-06:00` instead of being rewritten to `-05:00`, and a 48 or 72 hour run crosses dates
  without duplicate or descending timestamps.
- `parseFloat` no longer receives a bogus radix argument. Non numeric anchor fields, `NaN`,
  `Infinity`, string numbers, and out of range readings are refused before they can reach ribbon
  colors or table cells.
- Date validation uses `setUTCFullYear` alongside explicit year bounds, so years 0 to 99 are rejected instead of being mapped into the 1900s by `Date.UTC`.
- `tierFor` returns `null` for non finite readings instead of silently falling back to a tier.
- CSV export neutralizes formula injection by prefixing fields that begin with `=`, `+`, `-`,
  `@`, tab, or carriage return with a visible apostrophe.
- Season blackout dates must fall inside the season range, and are deduplicated and sorted.
  Supplied non array values are rejected, including in restored seasons.
- The registry's `restore` reserves incoming ids before allocating replacements and maps member
  and season references through validated original ids, preserving roles and permissions.
- Headlines name the actual forecast window. Table times, peaks, and discussion windows include
  local dates when a forecast crosses midnight.
- Tracker verification rejects corrupt tier ranks cleanly; summaries derive their highest tier
  from validated readings.
- Table cells read "Not defined" rather than "None" when a formula is outside its validity window.
- Forecast diagnostics now cover persisted fields, category labels, and derived flags, and use
  exact recomputation where the pipeline emits rounded values.
- Tracker and registry APIs return copies of stored records, so callers cannot mutate validated
  internal state. `verify()` also accepts a supplied record set, recomputes each verdict's reason
  and message, and input fields are length and domain bounded at the module boundary.
- The discussion builder tolerates sparse or anchor free forecasts instead of throwing.
- CSV formula injection checks the first non whitespace character, not just position zero.
- Strict base64url decoding rejects non canonical trailing bits in final partial quanta.
- Custom envelope grids never emit coordinates beyond their declared maxima when a step does not
  divide the range evenly.
- Safety brief cache keys include the fixture label and every consumed observation field, so
  changed input cannot reuse a stale digest payload.
- Tracker verification summarizes supplied record sets independently of stored tracker state and
  fails malformed rows without throwing.

## Honest limits

- No live weather data is fetched, ever. Both fixtures are labeled synthetic inside the data
  itself, and the UI says so next to the results.
- The forecast is persistence based. It does not model fronts, precipitation, or advection.
- The policy tiers are a planning aid modeled on NWS heat risk categories. They are not official
  UIL rule text, and this tool is not affiliated with any athletics body.
- All data lives in the browser's local storage. Clearing site data or using private browsing
  skips persistence. There is no backend, account, or sync.
- No geolocation and no unit switching; fixtures and readings are Fahrenheit and mph.
- Verification checks recompute values from published fields. They prove internal consistency,
  not agreement with an external observation network.

## Assistance disclosure

A coding and writing assistant based on a language model helped draft the software, tests, documentation,
and demo materials. The entrant reviewed and verified the result. The application itself uses
no model and no network service at runtime: every forecast, tier decision, digest, and export
is deterministic local JavaScript.

## Where a live feed would plug in

The engine consumes a plain array of hourly observations shaped like this (see
`data/fixtures.js`):

```json
{ "time": "2026-06-01T14:00:00-05:00", "temperatureF": 103, "dewPointF": 76,
  "windSpeedMph": 11, "windDirection": "S", "cloudCoverPercent": 10 }
```

To go live, replace the fixture loader in `js/app.js` with a fetch of the National Weather
Service hourly forecast endpoint for a gridpoint, for example
`https://api.weather.gov/gridpoints/{office}/{x},{y}/forecast/hourly`, map each period's
temperature, dewpoint, windSpeed, and skyCover values into the shape above, and pass the array to
the same `buildHourlyForecast` call. The api.weather.gov API needs no key, but it does ask for a
descriptive User-Agent header identifying the app. Nothing else in the pipeline changes: the
math, tiers, discussion templates, diagnostics, and tracker all consume the computed values.
`validateObservations` will reject any malformed or out of domain period from the live feed rather
than letting it reach the UI.

## Running and testing

Deploy the folder as-is to any static host (GitHub Pages included); there is no build step.
Open `index.html` locally and it works offline too.

Tests use the Node.js built in test runner (Node 18 or newer), with zero dependencies and zero
network access for application logic. Media metadata and rendered-frame hygiene checks use
locally installed FFmpeg, ffprobe, and Tesseract tools when present. Without those tools, the
two media integration checks are reported as skipped and every other test still runs:

```
npm test            # node --test tests/*.test.js
npm run check       # node --check on every shipped and test JavaScript file
npm run verify      # syntax checks followed by the full test suite
node --test tests/*.test.js  # same suite without npm
```

The suite contains **402 tests**. In a complete media toolchain the expected result is
**402 tests, 402 pass, 0 fail, 0 skipped**. On a minimal runner without FFmpeg, ffprobe, and
Tesseract, the same 402 tests produce 400 pass, 0 fail, and 2 skipped. The hygiene suite
always scans source, tests, documentation, and support files. When the media tools are present,
it also scans media metadata and rendered demo samples. Syntax checks cover all 23 JavaScript files.

| Test file | Tests | Focus |
| --- | --- | --- |
| `tests/heat-index.test.js` | 10 | Published heat index vectors, branches, validity window |
| `tests/wind-chill.test.js` | 12 | Published wind chill vectors, validity window, monotonicity |
| `tests/forecast.test.js` | 21 | Humidity, fixture integrity, forecast determinism, discussion |
| `tests/policy.test.js` | 17 | Tier boundaries, decisions, escalations, exports |
| `tests/department.test.js` | 18 | Departments, roles, calendars, snapshot round trip |
| `tests/department-isolation.test.js` | 4 | The isolated module boundary |
| `tests/engine.test.js` | 6 | Cross module pipeline, diagnostics, refusal reasons |
| `tests/dom-smoke.test.js` | 31 | Static markup, accessibility wiring, interactive runtime |
| `tests/regressions.test.js` | 41 | Named regressions for every audited defect |
| `tests/diagnostics.test.js` | 29 | Formula vectors and tamper detection on both verification systems |
| `tests/hygiene.test.js` | 17 | Dashes, hype vocabulary, PII, docs accuracy, syntax checks |
| `tests/hardening.test.js` | 35 | CSP contract, no inline styles, wind verbs, formula injection, storage resilience, adversarial regressions |
| `tests/thermal-lab.test.js` | 155 | SHA-256 vectors, hash codec, comparator, envelopes, brief exports, lab DOM wiring |
| `tests/batch5-security.test.js` | 1 | Batch 5 invisible-prefix CSV formula hardening |
| `tests/static-integrity.test.js` | 5 | Static ids, ARIA targets, local assets, offline dependencies, print and focus rules |

Exact reproduced values used as assertions: `heatIndex(96, 65) = 121`, `windChill(20, 20) = 4.2`,
`windChill(20, 3) = 15.7`, `heatIndex(80, 20) = 79`, `relativeHumidity(100, 75) = 45.1782`,
`relativeHumidity(80, 60) = 50.5062`. The summer fixture produces a peak temperature of 100.4 F
and a peak heat index of 114 F; the winter fixture produces a lowest wind chill of 16.9 F over
the default 12 hour window. Both fixtures pass 13 of 13 forecast diagnostics at every window from 1
to 72 hours. The summer anchor offset is `-05:00` and the winter anchor offset is `-06:00`.

## Project layout

```
index.html                  Single page app
css/styles.css              Instrument panel styling, no framework
js/forecast-engine.js       Humidity, heat index, wind chill, forecast, diagnostics, discussion
js/policy-tracker.js        Tiers, decisions, escalations, verification, exports
js/department.js            Isolated departments, roles, season calendars module
js/thermal-lab.js           Schedule comparator, envelopes, SHA-256 brief, hash codec, self tests
js/app.js                   UI wiring; the only place modules meet
data/fixtures.js            Labeled synthetic fixtures
tests/support/fake-dom.js   Small DOM double for interactive wiring tests
tests/                      node:test suite, 15 test files
DEVPOST_UPGRADE.md          Project writeup with reproduced verification values
DEVPOST_SUBMISSION.md       Devpost-ready copy and 60 second judge script
DEPARTMENT.md               Department module boundary document
NOTES.md                    Build notes and honest caveats
```

## License

MIT. See LICENSE. Fixture data is synthetic and free of any real observations.
