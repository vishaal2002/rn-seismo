# Architecture

```
 app (React Native)                       your machine
┌─────────────────────────────┐  events  ┌──────────────────────┐ live ┌──────────────────┐
│ src/                        │─────────▶│ server/              │─────▶│ dashboard/       │
│  fibers      every commit   │          │  buffers, validates  │      │  runs core/ in   │
│  inputTiming taps, typing   │ commands │  metro: bundle       │◀─────│  the page        │
│  network     every request  │◀─────────│   position to file   │ start│                  │
│  pilot       re-opens the   │  start   │  cpu: samples Hermes │ test │                  │
│              screen, holds  │  test    │   over Metro's       │      │                  │
│              a request back │          │   debugger port      │      │                  │
└─────────────────────────────┘          └──────────────────────┘      └──────────────────┘
                                                    │ session.json
                                                    ▼
                                      cli/ seismo analyze | compare  (CI)
```

`src/` **collects**, `core/` **analyzes**, and the server, dashboard and CLI **present**. They only share the session format, so any of them can be replaced.

## Data contract: the session file

`{format: "rnspa-session", version: 1, device, build, clock, events: [...]}`. Events are flat, timestamped records (see [METRICS.md](METRICS.md)).

- `core/schema.js` is the single gatekeeper. Anything from a device or a file passes through `normalizeSession` or `normalizeEvents`, which:
  - drop malformed events and count them;
  - clamp strings;
  - sort by time;
  - upgrade the predecessor in-repo tool's export format.
- The analysis code can therefore trust field types.
- New data source: add an event kind (SDK `types.ts`, `schema.js` validator), a metric in `metrics.js`, and optionally a rule in `findings.js`.
- The format keeps the name `rnspa-session` from before the tool was called Seismo, so older recordings still open.

## Decisions

### Read React's commits instead of asking for annotations

React calls `__REACT_DEVTOOLS_GLOBAL_HOOK__.onCommitFiberRoot` after every commit. `src/fibers.ts` wraps that call (it still forwards to React DevTools) and walks only the parts of the tree that rendered. For each component it records the time, and the reason: its own state, a context, props with new values, props with the same values under a new identity, or nothing but its parent.

- `memoizedUpdaters` on the root names the component whose update started the commit. The changed hook is found by comparing the hook lists.
- The walk happens after React has finished, so it does not inflate render times. Its own cost is recorded and shown.
- Components are grouped by name, parent and reason, so a list of 60 rows is one entry with a count.
- Everything here is React internals. A React version that renames them makes component detail disappear, not lie: the coverage list says so.

### The fix list is a replay, not a rule of thumb

Because a commit is stored as a tree with times and reasons, "what if this component had been memoized" has an exact answer *for the recorded commit*: remove the renders that would not have happened, and the ones below them that depended on them, and add up what is left. `core/cascade.js` does that. Two fixes that overlap are therefore not counted twice.

Each entry says where its number comes from: **replayed** (above), **sampled** (Hermes was caught inside the function), or **modelled** (request times laid out again with one request moved). [METRICS.md](METRICS.md) lists what each one assumes.

### Experiments, because timing cannot show cause

Two requests that overlap a load look the same on a timeline whether the screen waits for them or not. `src/pilot.ts` re-opens the screen repeatedly and, on a random half of the visits, sends one request late. If the screen is ready later by as much, the load waits for it. This is the idea behind causal profilers such as Coz, applied to requests, where the delay can be real instead of virtual.

- Visits come in pairs with random order, so warming up or slowing down over time hits both sides.
- Delayed visits are marked and never count towards the screen's load time.
- The result is an interval, not a yes or no. When the interval is too wide the answer is "too varied to tell".

### CPU sampling from outside the app

Hermes can sample its own call stacks, and Metro exposes a debugger connection to it. `server/cpu.mjs` uses that, so function names need no SDK code and no setup. Reading a profile pauses the app, so it is only read when the app is quiet. Samples share the clock of `performance.now()`, so they can be matched with pauses exactly.

If React Native DevTools or another tool holds the connection, sampling is reported as off and everything else continues.

### One analysis engine, plain JavaScript

`core/` is the only place that interprets events.

It is plain ES modules with JSDoc and an `index.d.ts`, so:

- the same file runs in Node (CLI, CI, tests) and in the browser (served as-is by the dev server);
- there is no build step and no dependency;
- the dashboard, CLI and CI can never disagree.

### Measured vs inferred is part of the data model

`Finding.evidence` holds measured statements only. `Finding.cause.basis` is `measured` or `inferred`. Confidence is a separate axis from severity. This is the main design constraint: the tool must never present a guess as a measurement. Every rule has a test that fixes its wording and confidence for a known input.

### Visits, then screens

Metrics are computed per visit, then aggregated per screen with percentiles. Single-visit tools cannot separate a one-off spike from a pattern, and cannot run statistics. Two corrections matter for accuracy:

- **Cold/warm split.** Revisiting a mounted screen reports ready at focus (`warm: true`). Mixing these with cold mounts makes medians meaningless.
- **Unobserved visits.** When recording starts on an open screen, that screen's load was not seen, so it has none.

### Statistics for comparisons

Debug-build timings are noisy and rarely normal, so comparisons use the non-parametric Mann-Whitney U test. It is exact for small samples, which is the common case of 5 to 10 runs. A change also has to pass absolute and relative materiality floors, so a 0.3 ms shift with p = 0.01 is not reported as a regression.

### Recorder and transport

The device keeps a ring buffer (default 2000 events) and the transport drains it with a cursor every 500 ms while recording.

- Overwritten events are counted and reported as *lost*.
- The JS-thread cost of packaging each upload is measured and shown, so the tool's own overhead is visible.
- Commands (start, stop, clear) ride back on the ingest response, so the device needs no listening socket.

### Server security

The dev server must accept posts from phones on the LAN, but the dashboard exposes recorded URLs and controls recording. So:

- `/ingest` is open;
- every other route answers loopback clients only, and only when the `Host` header is local (blocks DNS rebinding), unless started with `--lan`;
- source code is served only for components and functions the current recording names, never for a path from the page;
- POST bodies must be `application/json`, which a cross-site form cannot send without a CORS preflight that the server never grants;
- the dashboard renders every string as text, never as HTML.

Known limit: with `adb reverse` (set up automatically for USB Android devices), connections from the phone arrive from 127.0.0.1 with `Host: localhost`. Any app on that phone could therefore read the session or send start/stop. This is acceptable for a development tool on a developer's own device. Pass `--no-adb` and use the emulator or Wi-Fi if that matters.

The device sends a sequence number with each batch, so a batch re-sent after a timeout is not ingested twice. When a JS reload or a new recording replaces a run, the server keeps the previous run, and the dashboard offers it for download, for example to save the recording just before a crash.

### Native probe

The probe uses `Choreographer` on Android and `CADisplayLink` on iOS:

- a frame interval ≥ 1.5 refresh periods counts as missed;
- intervals over 1 s are treated as "not drawing" (backgrounded) rather than jank.

It is inert until JS reads it, stops itself 5 s after the last read, and reads Android PSS off the JS thread. It is a legacy-style module so it links on both architectures through the interop layer.

### The dashboard has one colour

Everything is drawn in ink. The one accent means "time you can get back", everywhere: in the traces, the update map, the fix list and the headline. Nothing else may use it.

Time is drawn as lines wherever it can be counted. The ruler under a load time and the runs in the fix list share one scale (`dashboard/ruler.js`), so a fix is as long in the list as the piece it takes off the ruler, when all of it is load time.

It is plain modules without a build step. Anime.js, Geist and the Phosphor icons it uses are vendored in `dashboard/vendor/` with their licences, so it works offline.

## What is deliberately not here

- **No in-app overlay.** It would render, commit and draw inside the thing being measured.
- **No single score.** A number out of 100 hides which part needs work.
- **No automatic code changes.** *Copy as task* writes the evidence, the code and the check for a person or a coding agent. The tool cannot know whether two callbacks that look the same capture the same values.
