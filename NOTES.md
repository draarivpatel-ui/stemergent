# Build Notes

Local engineering revision of STEMergent. Nothing here has been pushed anywhere. This document
records the build, the reproduced verification results, and the limits of the tool.

## What Was Built

A zero dependency, single page app in plain HTML, CSS, and JavaScript with four tabs:

1. **Forecast Engine.** Ingests one of two labeled synthetic hourly fixtures (summer heat wave and
   winter cold snap, 30 observations each with temperature, dew point, wind, and cloud cover) and
   produces a selectable 6, 12, 24, or 48 hour outlook. Includes the National Weather Service heat
   index algorithm (simple form, Rothfusz regression, low and high humidity adjustments), the NWS
   wind chill formula with its validity window, relative humidity from the Magnus form, a color
   temperature ribbon, an hourly table, a forecast discussion generated from fixed templates, and
   a 13 check analytical verification panel. Fully deterministic and fully offline.
2. **Heat Policy Tracker.** Five policy tiers modeled on NWS heat risk categories, a decision log
   with compliance validation (full outdoor activity is flagged at Extreme Caution and above,
   modified activity at Extreme Danger), escalation history when conditions climb a tier between
   decisions, season summary counts, a 6 check season file verification panel, and CSV and JSON
   export via browser downloads. Decisions persist to localStorage.
3. **Departments.** An isolated module managing departments, roles with permissions, and season
   calendars with blackout dates and overlap rejection. Boundary document in DEPARTMENT.md; its own
   test file group proves the isolation textually and behaviorally.
4. **Safety Envelope Lab.** A five schedule policy comparator over the same forecast window
   (early morning, mid morning, peak afternoon, late evening, and a tier gated adaptive shift),
   reporting scheduled hours, peak and lowest apparent temperature, worst tier, compliant hours,
   escalation jumps, and safe windows. An SVG chart plots apparent temperature against the five
   tier bands, an SVG matrix maps the heat index across 70 to 115 F and 10 to 100 percent humidity
   with branch and tier edge markings, and a canonical payload stamped with a pure JavaScript
   SHA-256 digest exports as JSON, CSV, or Markdown with interactive verify and tamper checks.
   State round trips through a strict `#se=` URL hash codec, and an in page runner reports 18
   deterministic self tests.

Design: a dark instrument panel with a fixed measurement grid, monospaced technical labels and
numerals, tabular numerals in every table and statistic, and teal and amber status accents.
Responsive to phone widths, keyboard navigable tabs with arrow, Home, and End key support, visible
focus states, ARIA live announcements, an accessible text alternative for the ribbon, and reduced
motion respected. No em dashes, no en dashes, no small caps, no decorative uppercase transforms,
no emoji icons, and no hype vocabulary in the interface (verified by scan).

## Correctness Fixes In This Revision

- `shiftIsoHour` preserves the fixture UTC offset, minutes, and seconds. Winter keeps `-06:00`.
- `parseFloat` no longer receives a radix argument.
- Non finite and out of domain readings are refused by `validateObservations` before rendering.
- Date validation rejects years below 1000 instead of mapping them into the 1900s.
- `tierFor` returns null for non finite readings instead of falling back to a tier.
- CSV export neutralizes formula injection with a visible apostrophe prefix.
- Season blackout dates must sit inside the season range and are deduplicated and sorted.
- Registry `restore` reserves incoming ids before allocating replacements and maps validated
  original references, preserving member departments, roles, and permissions.
- Strict timestamp validation is shared by observation validation and shifting, and observation
  ordering compares UTC instants. Unsupported dates, clock fields, offsets, and formats are refused.
- Computed temperatures stay from -100 to 150 F, humidity is required for admissible inputs,
  and verification compares expected nullness explicitly.
- The simple heat index branch returns the same average used in branch selection. At 80 F and
  30 percent humidity its raw value is 79.555 F, rounded to 80 F and the Caution tier.
- Tracker verification fails corrupt tier ranks cleanly and derives the summary peak tier from
  validated readings.
- Supplied non array season blackouts are rejected by forms and restored calendars.
- Forecast table, peak, ribbon descriptions, and discussion labels include local dates across midnight.
- Cells read "Not defined" when a formula is outside its validity window, not "None".
- Forecast and tracker verification panels expose independent recomputation checks.
- Strict base64url decoding rejects non canonical trailing bits instead of accepting multiple
  encodings for one bookmark payload.
- Custom heat and cold envelope grids stay inside their declared maxima when steps do not divide
  the range evenly.
- The safety brief cache keys include consumed observation values and fixture metadata, so changed
  input cannot reuse a stale digest payload.
- Tracker verification summarizes supplied record sets independently and fails malformed rows
  without throwing.

## Test Results (Reproduced Counts)

`npm test` runs `node --test tests/*.test.js` on Node v26.8.1, zero dependencies, zero network:

| File | Tests |
| --- | --- |
| tests/heat-index.test.js | 10 |
| tests/wind-chill.test.js | 12 |
| tests/forecast.test.js | 21 |
| tests/policy.test.js | 17 |
| tests/department.test.js | 18 |
| tests/department-isolation.test.js | 4 |
| tests/engine.test.js | 6 |
| tests/dom-smoke.test.js | 31 |
| tests/regressions.test.js | 41 |
| tests/diagnostics.test.js | 29 |
| tests/hygiene.test.js | 17 |
| tests/hardening.test.js | 35 |
| tests/thermal-lab.test.js | 155 |
| tests/batch5-security.test.js | 1 |
| tests/static-integrity.test.js | 5 |
| **Total** | **402 tests, 402 pass, 0 fail, 0 skipped** |

The hygiene suite scans all source, tests, support files, documentation, media metadata, and
rendered demo samples when those tools are present. The application has no dependencies; media
checks use locally installed FFmpeg, ffprobe, and Tesseract when present, and the two media
integration checks skip explicitly when they are absent. `npm run check` runs `node --check` on
all 23 JavaScript files; `npm run verify` runs the checks and then the suite. Heat index and
wind chill
expected values were derived from the published formulas, including the NWS worked example
(96 F at 65 percent gives 121) and the NWS chart case (20 F at 20 mph gives 4.2). The forecast
diagnostics pass 13 of 13 at every window from 1 to 72 hours on both fixtures, and the tracker
verification passes 6 of 6 on a clean season file.

## Honest Caveats

- No live weather data. Both fixtures are labeled synthetic inside the data file, and the UI
  states it next to the results. The README documents exactly where api.weather.gov would plug in.
- The forecast is persistence with a fixed diurnal table. It does not model fronts,
  precipitation, or advection, and the UI says so.
- The policy tiers are modeled on NWS heat risk categories as an educational planning aid. They
  are not official UIL rule text, and nothing in the repo claims affiliation with any athletics
  body.
- Persistence is localStorage only, per browser, with no backend. The code degrades gracefully if
  storage is unavailable (private browsing), it just does not remember.
- Heat index and wind chill return no value outside their NWS validity windows, so some table
  cells legitimately read "Not defined" rather than a number.
- Verification checks prove internal consistency of the pipeline and stored records. They do not
  prove agreement with an external observation network.

## Project Summary Points

- A National Weather Service style forecast engine that runs entirely offline: published heat
  index and wind chill math, a selectable hour outlook, and a written forecast discussion, all
  deterministic from labeled synthetic fixtures.
- A heat policy tracker that grades every practice decision against five heat risk tiers, records
  every escalation across the season, verifies the season file, and exports it as CSV or JSON.
- An isolated Department module with its own boundary document and test group: departments,
  roles, and season calendars in a sealed, dependency free file.
- A test suite of 402 passing tests covering published NWS worked examples, tier boundaries,
  escalation ordering, interactive DOM rendering, named regressions for every audited defect,
  tamper detection on both verification systems, SHA-256 vectors, the bookmark codec, and the
  lab comparator and exporters.
- Static host ready as-is: one page, zero dependencies, zero network calls, honest labels on
  every synthetic number, and a README that shows exactly where a live hourly feed would plug in.
