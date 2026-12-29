# Contributing

Thanks for helping. This project values **accuracy over features**: a wrong diagnosis costs users more than a missing one.

## Setup

```sh
node --version   # 22.18 or newer: tests import the SDK's TypeScript directly
npm ci           # React, React Native types and TypeScript, for tests and the type check
npm test
npm run typecheck
npm run demo     # needs no install. Dashboard with a real recording on http://localhost:8790/?sample
```

There are no runtime dependencies.

## Working on…

| Area | Where | How to check |
|---|---|---|
| Analysis rules | `core/findings.js` | Add a case to `test/analysis.test.mjs` with hand-written events (`test/helpers/session.mjs`) |
| Metrics / aggregation | `core/metrics.js`, `core/aggregate.js` | Same; also check `seismo analyze examples/sessions/before.json` |
| Statistics | `core/stats.js` | Compare with a reference implementation (scipy, R) in the test |
| Dashboard | `dashboard/` | `npm run demo`, or `seismo serve` plus `node examples/replay-device.mjs <file>` for live mode. Check light, dark and 390 px width |
| Fix list, what-if | `core/cascade.js`, `core/ledger.js` | `test/cascade.test.mjs`, `test/ledger.test.mjs`. Then apply `example/fixes.patch`, record, and compare with the prediction |
| SDK | `src/` | Pure modules (`recorder.ts`, `renderDiff.ts`, …) have Node tests in `test/sdk.test.mjs`; components need the example app |
| Native probe | `android/`, `ios/` | Build a host app on both platforms; confirm frames and memory rows read *Measured* |

## Rules for findings

1. **Evidence is measured.** Every `evidence` line must be a statement about recorded events with its number.
2. **Causes say how they were reached.** Use `basis: 'inferred'` unless the cause itself was measured.
3. **Confidence is honest.** One visit, estimated values or overlap-only attribution lower it.
4. **Every finding says how to validate the fix.**
5. **Thresholds live in `core/thresholds.js`** with a rationale in `docs/METRICS.md`.
6. **Never present a missing value as zero.** Use `null` and render *Not measured*.

## Adding a data source

1. Add the event shape to `src/types.ts` and a validator to `core/schema.js` (reject non-finite numbers).
2. Record it from the SDK, through `recorder.ts`.
3. Derive metrics in `core/metrics.js`, aggregate in `core/aggregate.js`, add coverage in `coverage()`.
4. Draw it in `dashboard/trace.js` if it belongs on the visit traces. The accent colour is only for time a fix can give back.

## Style

- Plain modern JavaScript in `core/`, `server/`, `dashboard/` and `cli/`. TypeScript in `src/`. No new runtime dependencies.
- Small, direct functions; comments explain *why*, not *what*.
- Dashboard text is set as text nodes only (`el()` in `dashboard/dom.js`).

## Privacy

Recordings contain screen names, component and prop names, request paths and file paths of the app being profiled. Do not commit recordings of a real product. The samples come from `example/`; `examples/make-sample.mjs` removes directory names.

## Releasing

Merging to `main` publishes to npm when `package.json` has a version npm does not have yet. Other merges publish nothing.

1. Change the version in `package.json` (then `npm install --package-lock-only`) and in `core/report.js`, and give it an entry in `CHANGELOG.md`. A test checks that they agree.
2. Merge the pull request. `.github/workflows/publish.yml` runs the tests, publishes, tags the commit and makes a GitHub release from the changelog entry.

A version number can be used only once on npm, so a mistake needs a new version.

There is no npm token. npm trusts that workflow file by name, which the owner of the package sets up once, with npm 11.15 or newer:

```sh
npm trust github rn-seismo --file publish.yml --repo vishaal2002/rn-seismo --allow-publish
```

npm drops the trust if nothing is published within 2 days of setting it up.

## Pull requests

- `npm test` passes.
- Behaviour changes include a test.
- User-visible changes are noted in `CHANGELOG.md`.
