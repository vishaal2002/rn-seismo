# Changelog

## Unreleased

### Changed

- Ids in request paths (numbers, UUIDs, DIDs, email addresses, long tokens) are stored as labels such as `id-1`, and any `user:password@` is dropped. Before, only the query string and fragment were. Set `redactUrl` to choose for yourself.

### Fixed

- Recordings without component data, such as those from release builds, reported a render time of 0 ms. It is now *not measured*, in comparisons and in the breakdown of a slow load.
- Apps with stricter TypeScript settings failed their type check on `src/inputTiming.ts`.

## 0.2.0

The tool is now called **Seismo** (`rn-seismo`). It no longer asks you to mark what to measure, and it answers a different question: not what was slow, but what each fix would give back.

### Added

- `<Seismo navigation={ref}>` replaces the whole setup. Every React commit is read, so render time, render reasons and changed props are known for every component without wrapping any.
- **What to fix**: per screen, a list of changes with the time each would give back per visit and during load, the kind of evidence, the source line, and a brief to hand to a coding agent.
- **What-if**: switch fixes on and the traces, the update map and the load time redraw as if they were done. Overlapping fixes are not counted twice.
- **Experiments**: hold one request back on random visits and see whether the screen waits for it.
- **Repeat**: leave and re-open the current screen ten times, unattended.
- CPU sampling through Metro. Pauses are explained by function name and source file.
- Response time for taps and typing, from the finger to the mounted result (React Native 0.83+).
- App start time, the cost of the tool itself, and a page on what a recording can and cannot tell.
- `seismo demo` opens a real recording. `example/` is the app it was made with, and `example/fixes.patch` the fixes.

### Changed

- The command is `seismo` instead of `rnspa`.
- The dashboard is new: one page per screen instead of seven tabs. The load time is drawn as a ruler, and switching a fix on takes its lines away.
- Load time of a visit that was slowed down on purpose never counts.
- The sample recordings are real. The generated ones moved to `test/fixtures/`.

### Removed

- `PerformanceProvider` and `trackNavigation`. Use `<Seismo navigation={ref}>`.

### Fixed

- Events that had been uploaded stayed in the device buffer and were later counted as lost.
- An input that changed nothing was timed until the next unrelated update.
- Memory that rises while an app warms up and then levels off was reported as a possible leak.
- One late screen refresh (33 ms) counted as a pause of the JavaScript thread. Pauses now start at 50 ms.
- Requests made with Expo's `fetch`, which does not use XMLHttpRequest, were not recorded.

### Compatibility

Recordings from 0.1.0 still open. They have no component detail, so they have no fix list.

## 0.1.0

First standalone release. It replaces an earlier in-app prototype (the predecessor) whose exports and app payloads are still accepted.

### Added

- Session format v1 with validation and import of the predecessor's export format.
- Per-visit metrics and per-screen aggregation with p50/p95:
  - cold and warm load measured separately;
  - unobserved visits excluded from load statistics.
- 17 diagnostic rules with severity, confidence, measured evidence, probable cause, recommendations and a validation step.
- `useWhyRender`: per-render input diffing that classifies re-renders as no-changes, identity-only or value.
- Before/after comparison with Mann-Whitney U (exact for small samples) and materiality floors. `rnspa compare --fail-on-regression` for CI.
- Dashboard tabs: Overview (health, KPIs, coverage), Findings, Screen drill-down, Components, Network & state, Timeline, Compare.
- Generic network instrumentation through `XMLHttpRequest`, covering fetch and axios, with URL redaction.
- Native probe reports slow-frame counts and device model/emulator constants.
- Synthetic sample sessions, a live replay script and Markdown sample reports.

### Fixed (relative to the predecessor)

- A screen already open when recording started got a load time estimated from the moment Record was pressed.
- Load estimates could end while a request was still in flight.
- FPS was averaged per window instead of weighted by frames, and the native slow-frame count was discarded.
- Memory growth compared single samples and flagged garbage-collection swings.
- The dashboard server answered any machine on the LAN, including export and recording control.
