# Metrics, thresholds and limits

Every number in a report comes from one of the events below. If something was not recorded, the report says *Not measured*; it never fills in a value.

## Events

| Event | Source | Fields |
|---|---|---|
| `navigation` | the ref given to `<Seismo>`, or `setActiveScreen` | screen, from (`recording`/`clear` = session marker) |
| `ready` | `useScreenReady` | sinceFocusMs, warm |
| `tree` | every React commit | durationMs, origins[] (component, hooks), nodes[] (name, parent, reason, count, ms, changed[]), inspectMs |
| `input` | React Native Event Timing (0.83+) | name, target, delayMs, handlerMs, durationMs |
| `cpu` | Hermes sampling, matched to one pause | durationMs, sampledMs, renderMs, devMs, functions[], path[] |
| `trial` | one automatic re-open | experiment, arm, request, delayMs, index |
| `startup` | `performance.rnStartupTiming` | bundleMs, totalMs |
| `commit` | React `<Profiler onRender>` | id, phase, actualDuration, baseDuration, startTime |
| `render-cause` | `useWhyRender` | component, reason, changed[] |
| `js-gap` | `requestAnimationFrame` gaps of 50 ms or more | gapMs |
| `frames` | Choreographer / CADisplayLink | windowMs, frames, dropped, slow, worstMs, refreshHz |
| `memory` | Hermes `getInstrumentedStats` (js-heap), PSS or phys_footprint (process) | scope, bytes |
| `request` | XMLHttpRequest send to loadend. A global `fetch` not built on it, such as Expo's, is timed until the response starts | method, path, durationMs, status, plain |
| `dispatch` | `instrumentReducer` | type, durationMs |
| `span` | `trace` / `traceAsync` | name, durationMs |
| `touch`, `interaction` | responder capture, `markInteraction` | |
| `native` | `registerProbe` | probeId, name, unit, value |

## What a fix gives back

Every entry under *What to fix* carries two numbers: the time per visit, and how much of that falls inside the load. The kind of evidence is always shown.

| Evidence | Where the number comes from | What it assumes |
|---|---|---|
| **replayed** | The recorded commits, added up again without the renders the fix would stop. Overlapping fixes are not counted twice. | The component gives the same output for equal inputs, and comparing its props costs nothing. Times are from a development build, which inflates them. |
| **sampled** | Time Hermes was seen inside a function (including what it called) during pauses. Sampling is roughly every 12 ms, so short functions are uncertain. | All of the function's time can leave the critical moment. Often only part of it can. |
| **modelled** | A request that began right after another one ended, moved to the start of the visit. Only for requests with no query, id or body, because others may need the earlier answer. | Nothing in the code reads the earlier response first. The server is not slower when both arrive together. |

A second kind of **modelled** entry is a request the load waited for that was sent only when the pause that opened the screen was over, with nothing else answered before it. It is moved to the tap. The wait then ends at the latest of: the end of the pause, because the screen still has to render; the answer; and any other request the load was waiting for. Loads without the pattern count as a saving of 0. It assumes the request can really leave before the render starts: several awaits in front of it can push it back behind the pause.

*confirmed by experiment* is added to a modelled entry when holding that request back made the screen ready later.

Renders count as **wasted** when a component rendered although its state, contexts and prop values were the same. A function prop with a new identity counts as the same value. A closure can capture something different, so check that before memoizing.

## Experiments

One request is held back on half of the visits, in random order within pairs. It is sent later by the chosen time, and the wait counts as part of that request, as a slow server would. Delayed visits are left out of the fix list, the averages and every comparison.

- **Shift**: difference between the medians of delayed and normal load times, with a bootstrap interval.
- *blocks*, *partly*, *free*: the shift compared with the delay. *unclear*: the interval is too wide.
- A request that starts later in delayed visits is listed as waiting for the one held back.
- A visit counts only if the recording shows the request, and on delayed visits only if it took at least as long as the delay. When most visits fail that check the result is *not tested*.
- Fewer than 3 visits on a side gives no verdict.

## Response time

From the finger or key to the native mount of the result, as timed by React Native. It is split into waiting for the JavaScript thread, running the handler, and everything until the mount.

React Native ends the measurement at the next mount, even when that mount has nothing to do with the input. An input that caused no mount would otherwise be reported as very slow. Such inputs are cut off at the end of their handler.

## Per-visit metrics

A **visit** runs from one navigation to the next.

- Navigators report a new route from an effect, after React has already committed the new screen's mount. Commits that end within `navCommitWindowMs` (100 ms) before a navigation are therefore moved to the screen being opened, and the visit starts where the first of them started. This way a screen's own mount render counts towards its load and is not charged to the previous screen.
- Events that started on a screen, such as a request still in flight when the user leaves, stay with that visit until the same screen is opened again.
- A visit that was already open when recording started is **not observed**: its load time is unknown and is never estimated, even if the screen reports ready later (for example after a refresh).

| Metric | Definition |
|---|---|
| Cold load | From the visit start (including the screen's mount render) to its first non-warm ready. Only the first ready per focus counts, so refetches are not loads. *Measured.* |
| Tap to ready | From the tap up to 1.5 s before the navigation, to ready. |
| Warm load | Ready at focus of an already-mounted screen instance. A newly mounted instance of the same route loads cold. Reported separately. |
| Estimated load | Without `useScreenReady`: end of the first burst of tree commits and requests followed by ≥ 1 s with nothing in flight, before the next tap. *Estimated, low confidence.* |
| Load breakdown | [tap or focus, ready] split into non-overlapping time, by priority: React rendering, blocked JS, waiting for network, nothing measured. The parts add up to the whole. |
| Slowest render | Largest screen-tree `actualDuration`. |
| Render time | Sum of screen-tree `actualDuration`. *Not measured* when the recording has no renders at all, as in a release build. |
| JS blocked time | Σ over frame gaps of 50 ms or more of (gap − one frame budget). Comparable to web Total Blocking Time. |
| Worst freeze | Largest rAF gap. Freezes are gaps ≥ 100 ms. |
| Freeze attribution | Share of each freeze overlapped by tree commits, reducers or traced spans (union, so overlaps are not double counted). |
| Dropped frames | Σ dropped ÷ (Σ drawn + Σ dropped) across native windows, so windows are weighted by frame count. |
| Memory growth | Lowest of the last ≤ 3 samples minus lowest of the first ≤ 3. Needs ≥ 10 s. Comparing floors removes garbage-collection sawtooth. |
| Possible leak | Growth of the per-visit memory floor in the second half of a recording of 6 or more visits. The first half is ignored because apps grow while they warm up, so a slow leak needs a longer recording to show. |

## Aggregation

- **p50/p95**: linear interpolation between closest ranks (numpy default, Excel `PERCENTILE.INC`).
- **p95 needs ≥ 10 samples.** With fewer, it is `null` and the maximum is shown instead.
- **Screen health**: each dimension is graded good / attention / poor. *Overall* is the worst graded dimension.
  - Responsiveness and rendering are graded on the "bad visit" figure: p95, or max when n < 10.
  - Load and memory are graded on p50.

## Thresholds

All values can be overridden: `analyzeSession(session, {thresholds})` or `seismo analyze --config file.json` with `{"thresholds": {…}}`. Unknown keys are rejected.

| Key | Default | Rationale |
|---|---|---|
| `loadGoodMs` / `loadPoorMs` | 1000 / 2500 | RAIL: under 1 s keeps the user's flow; LCP-style "poor" at 2.5 s |
| `freezeMs` / `freezePoorMs` / `freezeCriticalMs` | 100 / 300 / 1000 | 100 ms is the limit for a response to feel instant (RAIL); 300 ms is clearly visible lag |
| frame budget | 1000 / measured refresh rate | 16.7 ms at 60 Hz, 8.3 ms at 120 Hz; assumes 60 Hz with a warning when not measured |
| `renderPoorMs` | 100 | A commit this long is a visible freeze on any display |
| `droppedWarnPct` / `droppedPoorPct` | 5 / 15 | Approximates Android vitals' slow-frame guidance |
| `frozenFrameMs` | 700 | Android vitals "frozen frame" |
| `heapGrowthWarnMB` / `PoorMB` | 8 / 32 | Per visit, after the GC-floor correction |
| `processGrowthWarnMB` / `PoorMB` | 50 / 150 | Process memory includes images and native views, so it is noisier |
| `requestGoodMs` / `PoorMs` / `CriticalMs` | 500 / 1500 / 3000 | Endpoint p50 on device, network included |
| `reducerSlowMs` / `PoorMs` | 8 / 16 | Half a frame / a whole frame at 60 Hz |
| `wastedMinMs` / `wastedPoorMs` / `ledgerMinMs` | 16 / 100 / 16 | One frame per visit is the least worth listing; 100 ms per visit is a visible pause |
| `responseGoodMs` / `responsePoorMs` | 200 / 500 | The web's Interaction to Next Paint limits |
| `causeMinShare` | 0.3 | A function has to cover this much of a pause to be named as a cause |
| `avoidableMinRenders` / `avoidableShare` | 5 / 0.3 | Ignore a stray render; flag a pattern |
| `minSamplesCompare` | 4 | With n = 3 per side, the smallest possible two-sided Mann-Whitney p is 0.1, so significance is impossible |
| `compareMinRelative` | 0.1 | A change must also be ≥ 10% to be called material |
| `compareAlpha` | 0.05 | Two-sided significance level |

## Severity and confidence

**Severity** is user impact from the measured value, for example a 1 s freeze is critical.

**Confidence** is how sure the diagnosis is. It is reduced when:

- the issue was seen in only one of several visits;
- the value was estimated rather than measured;
- the cause rests on overlap in time;
- coverage was too low to attribute it (for example, a freeze with nothing instrumented inside).

Findings are ranked by severity, then confidence, then a per-rule weight. Weights are a tiebreaker only and are not comparable across rules.

## Comparison

For each screen metric and endpoint present in both sessions, the comparison:

1. takes the per-visit (or per-call) samples from each side;
2. computes the change in p50, in absolute and relative terms;
3. runs a two-sided **Mann-Whitney U** test:
   - exact when there are no ties and both sides have n ≤ 20;
   - otherwise the normal approximation with tie and continuity correction.

| Verdict | Rule |
|---|---|
| regressed / improved | Material (≥ the metric's absolute floor **and** ≥ 10%) and p < 0.05 |
| inconclusive | Material but not significant: record more runs |
| insufficient | Material, but fewer than 4 samples on a side |
| unchanged | Not material |

A measured load is also shown in three parts that add up to it: until the last request it waited for was sent, the wait for that answer, and from the answer to ready. They say *where* a load changed. They are not counted in the totals and never fail a comparison, because the load itself already does. Loads during which no request was both sent and answered have no parts.

**Several recordings on one side** are laid end to end with a minute between them, so no measurement spans two of them, and then count as one. They must come from the same device model and build type. A signal counts as recorded only if every recording had it.

The comparison also notes when the two recordings came from different devices or build types.

## Known limits

- Component detail comes from React internals and exists only in development and profiling builds.
- React Native's development build adds cost of its own, mostly recording where elements were created. It is separated from your functions when a pause is sampled.
- `actualDuration` is JS render time. Native layout and drawing show up only in frame timing.
- rAF gaps measure the JS thread. A gap can contain several tasks.
- Native frame windows include idle frames, so dropped-frame shares understate jank during interactions.
- UI-thread stalls up to 10 s count as missed frames. The frame window is discarded when the app moves to or from the background, so time in the background is never counted as jank.
- Requests the app cancels (unmount, AbortController) are not recorded.
- Request time includes the network and payload transfer, not only server time. Query strings are never stored, and ids in the path are stored as labels such as `id-1`, unless you set your own `redactUrl`.
- `instrumentReducer` covers the reducer only; selectors and subscribers are not timed.
- Debug builds and emulators are slower than release builds on real devices. Compare like with like.
- Screen identity is the route name: two instances of the same route are one screen.
