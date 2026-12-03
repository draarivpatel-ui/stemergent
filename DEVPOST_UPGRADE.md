# STEMergent Upgrade Writeup

## Inspiration

A coach or event organizer deciding whether to hold an outdoor practice rarely has time to read a
long forecast discussion. They need a number, the rule that number triggers, and a record of the
decision. Most weather tools show a forecast without showing the reasoning behind the numbers or
the formula limits that make a number meaningless in some conditions.

STEMergent was built around that gap. The goal is a small, offline instrument that treats every
value as something to be computed, checked, and explained. Rather than presenting a result as
authority, the page shows the validity window, the anchor observation, and a
set of independent recomputation checks next to the result. The same discipline applies to the
policy side: a decision log is only useful if the tier, the verdict, and the escalation history
can all be rederived from the stored records.

The engine API exposes the heat index formula branch through `heatIndexDetail` and each
forecast hour's `heatIndexBranch` field.

The project also takes the constraint of an offline environment seriously. Two labeled synthetic
fixtures carry every hour of input, so the entire pipeline runs with no network, no keys, and no
build step. The README documents the exact observation shape a live National Weather Service
hourly feed would need, without claiming the tool has that connection today.

## What it does

**Forecast Engine.** The user picks a synthetic summer heat wave or winter cold snap, each with 30
invented hourly observations, and a window of 6, 12, 24, or 48 hours. The engine computes an
hourly outlook with temperature, dew point, wind, sky cover, relative humidity, heat index, and
wind chill. A color ribbon summarizes the temperature curve, a table gives the exact values, and a
written discussion is assembled from fixed templates and computed numbers. A 13 check analytical
verification panel sits beside the results and recomputes every derived field independently.

**Heat Policy Tracker.** The user logs practice and event decisions against five heat safety tiers.
Full outdoor activity is flagged at Extreme Caution and above; modified outdoor activity is flagged
at Extreme Danger; moving indoors, postponing, and canceling are always compliant. Escalations are
recorded when conditions climb a tier between decisions, ordered by date. The season file exports
as CSV or JSON, and a 6 check verification panel recomputes tiers, verdicts, dates, ids, and
escalation jumps from the stored records before export.

**Departments.** A registry of departments, roles with permissions, and season calendars with
blackout dates and overlap rejection. The module is isolated behind a documented boundary with its
own test group.

**Safety Envelope Lab.** A fourth tab that turns the forecast and policy engines into a planning
lab. Five practice schedules, four fixed clock blocks and a tier gated adaptive shift, are
evaluated over the same forecast window and compared on scheduled hours, peak and lowest apparent
temperature, worst tier, compliant hours, escalation jumps, and safe practice windows. An inline
SVG chart plots apparent temperature across the window against the five tier bands, and an SVG
heat index matrix covers 70 to 115 F at 10 to 100 percent relative humidity, marking the exact
Steadman and Rothfusz branch boundaries and the four tier edges recomputed at one degree
resolution. A canonical payload is stamped with a pure JavaScript SHA-256 digest and reused for
the on page fingerprint, the JSON export, the CSV provenance header, and the Markdown footer, so
every artifact carries the same unkeyed tamper detection digest. Interactive verify and tamper
buttons demonstrate the check, a strict `#se=` hash codec round trips the fixture, window,
schedule, and tab through a shareable bookmark, and an in page self test runner reports 18
deterministic checks.

**Interaction and accessibility.** Tabs support arrow keys, Home, and End with correct focus and
ARIA state. Every form control has an associated label, help text is linked with
`aria-describedby`, the ribbon has a text alternative, live regions announce forecast and decision
outcomes, and motion is reduced when the user prefers it. The visual system uses a monospaced
technical face, tabular numerals, a fixed measurement grid, and a dark instrument panel surface.
There are no small caps labels, no decorative lettering, and no hype vocabulary in the interface.

## How we built it

The codebase is plain HTML, CSS, and JavaScript with zero dependencies. Each module is a Universal
Module Definition style wrapper so the exact same file loads in the browser through a script tag
and in Node through `require`, which lets the test suite exercise production code rather than a
copy.

- `js/forecast-engine.js` holds pure meteorology helpers. Relative humidity uses the Magnus
  saturation vapor pressure form. Heat index follows the National Weather Service algorithm: the
  Steadman simple form first, then the Rothfusz regression with the published low humidity and
  high humidity adjustments. Wind chill uses the published NWS formula with its 50 F and 3 mph
  window. A persistence forecast applies a fixed 24 entry diurnal offset table damped by 0.85 and
  decays wind toward a 6 mph floor.
- `js/policy-tracker.js` holds pure tier and decision logic. It returns plain data, throws
  descriptive errors for malformed entries, and exposes `verify()` for independent checking.
- `js/department.js` holds the isolated registry. It imports nothing and exposes exactly one
  factory function.
- `js/thermal-lab.js` holds the lab logic: the five schedule comparator, the heat and cold
  envelope surfaces, a pure JavaScript FIPS 180-4 SHA-256 with a canonical payload digest and a
  bounded cache, the JSON, CSV, and Markdown exporters, the strict `#se=` bookmark codec, and the
  deterministic self test battery.
- `js/app.js` is the only place the modules meet. It handles DOM construction, local storage,
  exports, tab behavior, and the share hash wiring.
- `data/fixtures.js` holds the two labeled synthetic series with their UTC offsets and notices.
- `tests/support/fake-dom.js` is a small DOM double that seeds attributes from the real markup and
  captures live region messages and downloads, letting the test suite drive the actual `app.js`
  wiring in Node.

The audit that drove this revision found concrete defects and each fix has a named regression
test. The time shifting function had hardcoded a `-05:00` offset, so the winter fixture silently
became a different time zone. `parseFloat` was called with a radix argument. `Date.UTC` mapped
years below 100 into the 1900s, letting impossible dates pass validation. `tierFor` fell back to a
tier for non finite readings. CSV notes beginning with a formula character could be evaluated by
spreadsheet software. A NaN anchor temperature could flow into ribbon colors. All of these are
closed, and `validateObservations` now refuses malformed series before any rendering happens.
This hardening round also closed four state and boundary defects: the strict bookmark decoder
accepted non canonical base64url trailing bits, custom envelope grids could emit coordinates
outside their declared maxima, the safety brief cache key omitted the observation content it
depended on, and tracker verification mixed supplied records with stored summary state while
malformed rows could throw.

## Challenges

**Honest validity windows.** Heat index is undefined below 80 F and wind chill above 50 F. Early
versions displayed "None" in those cells, which read like missing data. The page now says "Not
defined" and explains in the section note that the formula is outside its published window. The
published heat index formula can also read below the air temperature in very dry air. We chose not
to clamp it, because a silent clamp would be scientific dishonesty. Instead the value is returned
unchanged, flagged through `heatIndexDetail`, and counted in the diagnostics metadata.

**Diagnostics that can actually fail.** A verification panel that always passes is decoration. The
test suite corrupts individual fields and confirms each of the thirteen forecast checks fails on the
matching corruption: NaN in a numeric field, a repeated timestamp, a changed UTC offset, a shifted
diurnal step, a shifted humidity, a shifted heat index, a shifted wind chill, reversed wind decay,
and changed sky cover. The same idea applies to the tracker's six checks.

**Time without a time zone dependency.** A shared parser validates complete timestamps, real
calendar dates in years 1000 through 9999, clock fields, and UTC offsets. Calendar arithmetic uses
`setUTCFullYear` and elapsed milliseconds while retaining the original offset. Observation ordering
compares UTC instants, and multi day table and discussion labels include the local date.

**Restoring references.** A snapshot round trip originally regenerated ids, which could point a
member at a different department. `restore` now reserves all incoming ids before allocating
replacements and resolves member and season references through the successfully validated original
id mapping. A rejected row cannot lend its id to an unrelated replacement.

**Verification without external truth.** The checks prove internal consistency of the pipeline and
the stored records. They do not prove agreement with a real observation network, and the README
says so plainly. That distinction is part of the design, not a caveat buried at the end.

**Stating the limits.** No live weather data is fetched. Both fixtures are labeled synthetic inside
the data file and next to the results. The forecast is persistence with a fixed diurnal table: it
is not numerical weather prediction and does not model fronts, precipitation, or advection. The
policy tiers are a planning aid modeled on National Weather Service heat risk categories; they are
not official rule text and this tool is not affiliated with any athletics body. Persistence is
local storage only, with no backend, account, or sync.

## Verification

Commands run from the repository root on Node v26.8.1 with zero network access. The application has
zero dependencies. Media hygiene checks use locally installed FFmpeg, ffprobe, and Tesseract
tools when present to inspect metadata and rendered samples without leaving extracted files
behind. Without those tools, the two media integration checks are explicit skips rather than
module-load failures.

```
npm run check       # node --check on every shipped and test JavaScript file: all pass
npm test            # node --test tests/*.test.js
node --test tests/*.test.js  # same suite without npm
npm run verify      # syntax checks followed by the full suite
```

**Expected result in a complete media toolchain: 402 tests, 402 pass, 0 fail, 0 skipped,
0 cancelled.** On a minimal runner without the media tools, the same 402 tests produce 400 pass,
0 fail, 2 skipped, and 0 cancelled. The hygiene suite always scans source, tests, support
files, and documentation. When the media tools are present, it also scans media metadata and
rendered demo samples. It also runs `node --check` on all 23 JavaScript files.

Exact per file counts:

| Test file | Tests |
| --- | --- |
| `tests/heat-index.test.js` | 10 |
| `tests/wind-chill.test.js` | 12 |
| `tests/forecast.test.js` | 21 |
| `tests/policy.test.js` | 17 |
| `tests/department.test.js` | 18 |
| `tests/department-isolation.test.js` | 4 |
| `tests/engine.test.js` | 6 |
| `tests/dom-smoke.test.js` | 31 |
| `tests/regressions.test.js` | 41 |
| `tests/diagnostics.test.js` | 29 |
| `tests/hygiene.test.js` | 17 |
| `tests/hardening.test.js` | 35 |
| `tests/thermal-lab.test.js` | 155 |
| `tests/batch5-security.test.js`| 1 |
| `tests/static-integrity.test.js` | 5 |
| **Total** | **402** |

Exact reproduced values asserted by the tests:

| Quantity | Value |
| --- | --- |
| `heatIndex(96, 65)`, published NWS worked example | 121 F |
| `windChill(20, 20)`, published NWS chart case | 4.2 F |
| `windChill(20, 3)`, lower wind validity edge | 15.7 F |
| `heatIndex(80, 20)`, Steadman simple branch | 79 F |
| `heatIndexDetail(80, 30)`, averaged simple branch | raw 79.555 F, rounded 80 F, Caution |
| `relativeHumidity(100, 75)` | 45.1782 percent |
| `relativeHumidity(80, 60)` | 50.5062 percent |
| Summer 12 hour peak temperature | 100.4 F |
| Summer 12 hour peak heat index | 114 F |
| Winter 12 hour lowest wind chill | 16.9 F |
| Summer anchor UTC offset | `-05:00` |
| Winter anchor UTC offset | `-06:00` |
| Summer first and last forecast times | `2026-06-02T11:00:00-05:00` to `2026-06-02T22:00:00-05:00` |
| Winter first and last forecast times | `2026-01-16T11:00:00-06:00` to `2026-01-16T22:00:00-06:00` |
| Forecast diagnostics, both fixtures, windows 1 to 72 hours | 13 of 13 passed |
| Tracker verification checks on a clean season file | 6 of 6 passed |
| Escalations in the five decision integration case | 3 |
| Flagged decisions in that case | 1 |

Additional reproduced checks: both fixtures contain 30 ascending observations and pass
`validateObservations`; a 72 hour run produces 72 unique, strictly ascending timestamps while
keeping the anchor offset; `shiftIsoHour('2026-01-15T10:00:00-06:00', 1)` returns
`2026-01-15T11:00:00-06:00`; `shiftIsoHour('2026-06-01T23:45:30Z', 1)` returns
`2026-06-02T00:45:30Z`. The DOM wiring tests confirm that both fixtures render correctly, that a
48 hour run keeps 48 distinct ribbon cells and table rows, that the winter panel reports the
`-06:00` offset in its caption, that tab keyboard navigation works for all four keys, that exports
produce real CSV and JSON content, and that clearing data requires confirmation.

## What's next

- Add a fixture import control so an organizer can load a local CSV or JSON observation series and
  run the same validated pipeline, with the same refusal reasons for malformed rows.
- Connect the documented api.weather.gov hourly endpoint behind an explicit user action, with a
  clearly labeled live mode that never disguises real observations as synthetic fixtures.
- Add unit switching and a locale aware time display while keeping all internal computation in
  Fahrenheit and mph, so the verified formula vectors stay unchanged.
- Extend the department registry with per role calendar permissions and a conflict report for
  overlapping blackout dates across departments.
- Add a printable season summary that includes the verification report alongside the decision log,
  so the exported file carries proof of its own consistency.
- Keep expanding property based tests over generated observation series to stress the validity
  gates and the diurnal model at the edges of their domains.
