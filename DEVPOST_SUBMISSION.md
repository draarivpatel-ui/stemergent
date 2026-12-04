# STEMergent Devpost Submission

## Links

- Live demo: <https://aariv.xyz/stemergent/>
- Source code: <https://github.com/draarivpatel-ui/stemergent>
- Demo video: `video/demo.mp4` in the repository
- Long evidence writeup: `DEVPOST_UPGRADE.md`

## 60-second Judge Demo Script

**Fast path: click `Run 30s Judge Demo` above the forecast controls.** The button selects the Synthetic Summer Heat Wave, recomputes the real 12 hour forecast, verifies the published NWS heat index worked example, builds the audited safety brief, verifies its SHA-256 digest, and proves that an altered copy is caught. The live proof card above the fold shows the summer peak, the 13 of 13 forecast checks, the tamper result, and the digest prefix before the walkthrough begins.

**0:00 to 0:08 - Open the live demo.** The Forecast Engine opens on the Synthetic Summer Heat Wave fixture with a 12 hour window. Point to the provenance plate: data source is a synthetic fixture and network calls are zero.

**0:08 to 0:20 - Show the verified forecast.** The summer outlook is already computed. Point out peak temperature 100.4 F, peak heat index 114 F, the temperature ribbon, the hourly table, and the written discussion. Scroll to Analytical Verification and call out 13 of 13 passing checks.

**0:20 to 0:33 - Log one heat decision.** Open Heat Policy Tracker. Enter date `2026-06-02`, activity `Outdoor practice`, check "Use the forecast peak instead", leave the decision on Full Outdoor Activity, and submit. The 114 F reading lands in the Danger tier and the decision is flagged for review. Point to the Season File Verification panel and its 6 of 6 checks.

**0:33 to 0:47 - Compare practice schedules.** Open Safety Envelope Lab. The same forecast drives five candidate schedules, including the tier gated adaptive shift. Scan the compliant-hours column, the apparent-temperature chart, and the heat-index matrix. Select a row or hour marker to show exact values.

**0:47 to 1:00 - Prove the export.** In Audited Safety Brief, click Verify Digest and show the passing digest check. Click Tamper Demo and show the caught mismatch. Close on the core promise: a static offline page computes, explains, verifies, and exports every number without pretending synthetic fixture data is live weather.

## Inspiration

A coach or event organizer deciding whether to hold outdoor practice rarely has time to read a long forecast discussion. They need the number, the rule that number triggers, and a record of the decision. Most weather tools show a forecast without exposing the formula limits or the reasoning behind the result.

STEMergent treats every value as something to compute, check, and explain. The forecast panel shows validity windows and independent recomputation checks. The policy tracker shows whether a decision fits the tier and preserves an auditable season file.

## What it does

The static page contains four modules:

1. **Forecast Engine** - computes hourly temperature, dew point, wind, sky cover, relative humidity, heat index, and wind chill from two labeled synthetic fixtures. It renders a temperature ribbon, hourly table, forecast discussion, and 13 verification checks.
2. **Heat Policy Tracker** - logs decisions against five heat safety tiers, records escalations, verifies the season file with 6 checks, and exports CSV or JSON locally.
3. **Departments** - manages departments, roles, members, season calendars, and blackout dates through an isolated module.
4. **Safety Envelope Lab** - compares five practice schedules over the same forecast, plots apparent temperature against tier bands, maps the heat-index envelope, and exports a canonical safety brief with a SHA-256 tamper-detection digest.

Everything runs in the browser. There is no backend, account, dependency, build step, key, or network call.

## How we built it

The project is plain HTML, CSS, and JavaScript. Each logic module also loads in Node, so the test suite exercises the shipped code rather than a copy. Heat index follows the National Weather Service Steadman and Rothfusz procedure with the published adjustments. Wind chill uses the published NWS formula inside its validity window. Relative humidity uses the Magnus form. The forecast method is persistence with a fixed diurnal adjustment, clearly labeled as educational rather than numerical weather prediction.

The lab uses a pure JavaScript FIPS 180-4 SHA-256 implementation over a canonical payload. The same digest appears in the page fingerprint and the JSON, CSV, and Markdown exports. Formula-shaped CSV fields are neutralized before export.

## Challenges

The hardest problem was honesty at the boundaries. Heat index is not defined below 80 F and wind chill is not defined above 50 F or below the wind threshold, so the interface says "Not defined" instead of inventing a number. Verification panels had to be able to fail, so tests corrupt individual fields and require the matching check to catch it. Time handling also needed exact calendar validation and fixture UTC offsets without a time zone dependency.

## Accomplishments

- The repository records 402 tests, 402 pass, 0 fail in a complete media toolchain.
- Both fixtures pass 13 of 13 forecast diagnostics at every window from 1 to 72 hours.
- A clean season file passes 6 of 6 tracker verification checks.
- The lab reports 18 deterministic in-page self-tests and catches digest tampering.
- The summer fixture produces a documented 100.4 F peak temperature and 114 F peak heat index over the default 12 hour window.
- The page is static, offline, keyboard navigable, and explicit about synthetic data and non official policy tiers.

## Assistance disclosure

A coding and writing assistant based on a language model helped draft the software, tests, documentation, and demo materials. The entrant reviewed and verified the result. The application itself uses no model and no network service at runtime: every forecast, tier decision, digest, and export is deterministic local JavaScript.

## What's next

- Add a local CSV or JSON fixture import control with the same validation and refusal reasons.
- Connect the documented api.weather.gov hourly endpoint only behind an explicit user action and a clearly labeled live mode.
- Add unit switching and locale aware time display while keeping the verified formula vectors unchanged.
- Add a printable season summary that carries the verification report beside the decision log.
