# Screen performance report: Example app, iOS simulator

Device: iPhone 18 Pro · ios 27.0 · emulator · debug build · 950 events · 79.0 s recorded · refresh 60 Hz

**Screens:** 0 poor · 1 need attention · 1 good · 0 not measured  
**Findings:** 0 critical · 1 high · 4 medium · 0 low

> ⚠️ Recorded on an emulator or simulator: absolute numbers are not representative of devices.

## What to fix on OrderDetail

| Fix | Saves per visit | Of which load | Basis | Where |
| --- | --- | --- | --- | --- |
| Start GET /suggestions sooner | up to 424 ms | 424 ms | modelled |  |
| Stop defeating memo on ItemRow | up to 173 ms | 56.2 ms | replayed | App.tsx:107 |
| Break up or defer reconcileInventory | up to 90.2 ms | 90.2 ms | sampled | App.tsx:28 |
| Memoize OrderSummary | up to 28.1 ms | 9.14 ms | replayed | App.tsx:72 |

**Start GET /suggestions sooner** Send it when the screen opens instead of after GET /customer/:id. Check first that the code does not decide something from that response. It starts only once GET /customer/:id is done, yet it sends no id, query or body. Holding it back by 300 ms made the screen 317 ms later, so the load does wait for it.

**Stop defeating memo on ItemRow** Where ItemRow is rendered, keep onToggle stable with useCallback. The values are equal every time, only their identity changes. 2400 renders in 40 commits produced what was already on screen (onToggle: new function, same value).

**Break up or defer reconcileInventory** Split it across frames, move it out of the load path, or make it cheaper. It blocks everything for 109 ms at a time. Hermes was inside it for 90.2 ms in 13 pauses: (anonymous) > reconcileInventory > burn.

**Memoize OrderSummary** Wrap OrderSummary in React.memo. Nothing it receives changed, so it can skip these renders. 40 renders in 40 commits produced what was already on screen.

## Experiments

| Request held back | By | Screen became later by | 95% interval | Result | Requests that waited for it |
| --- | --- | --- | --- | --- | --- |
| GET /suggestions | 300 ms | 317 ms | 315 ms to 321 ms | the load waits for it |  |
| GET /banner | 300 ms | −1.88 ms | −11.3 ms to 7.10 ms | the load does not wait for it |  |

## Prioritized findings

### 1. 199 ms of render time per visit on OrderDetail changed nothing
🟠 high · confidence high · rendering · 25 of 25

**Evidence (measured)**
- Replaying 151 recorded commits without the avoidable renders removes 67% of render time.
- Stop defeating memo on ItemRow: 173 ms per visit. 2400 renders in 40 commits produced what was already on screen (onToggle: new function, same value).
- Memoize OrderSummary: 28.1 ms per visit. 40 renders in 40 commits produced what was already on screen.

**Probable cause (measured)** Components rendered although their own state and context were unchanged and every prop had an equal value.

**Recommendations**
- Where ItemRow is rendered, keep onToggle stable with useCallback. The values are equal every time, only their identity changes.
- Wrap OrderSummary in React.memo. Nothing it receives changed, so it can skip these renders.

**Validate the fix** Record the same flow at least 5 times before and after, then compare them. Expect the wasted render time on OrderDetail to approach zero.

### 2. OrderDetail has renders up to 89.1 ms (budget 16.7 ms)
🟡 medium · confidence high · rendering · 25 of 25

**Evidence (measured)**
- 101 renders longer than one frame (16.7 ms) across 25 visits; slowest per visit p50 82.2 ms, worst 89.1 ms.
- Worst was a re-render; React's baseDuration (full re-render estimate) was 90.8 ms.
- Per visit, most render time goes to ItemRow x245 225 ms, OrderSummary x4 37.4 ms, Price x245 19.3 ms (own render time).

**Probable cause (inferred)** An update re-rendered more of the tree than it needed to, or one component does heavy work while rendering.

**Recommendations**
- Stop defeating memo on ItemRow. Where ItemRow is rendered, keep onToggle stable with useCallback. The values are equal every time, only their identity changes.
- Memoize OrderSummary. Wrap OrderSummary in React.memo. Nothing it receives changed, so it can skip these renders.
- Check selectors that return new objects or arrays on every store change.
- Keep state close to what it changes, so an update has less below it.

**Validate the fix** Record the same flow at least 5 times before and after, then compare them. Expect the slowest render per visit on OrderDetail to fall below 33.3 ms.

### 3. OrderDetail takes 1.12 s to load
🟡 medium · confidence high · load · 13 of 13

**Evidence (measured)**
- Measured cold load p50 1.12 s over 13 visits, p95 1.13 s.
- Across those visits: React rendering 294 ms (26%), other blocked JavaScript 153 ms (14%), waiting for the network 653 ms (58%), time with no measured work 17.1 ms (2%) on average.

**Probable cause (measured)** The largest share of the wait was waiting for the network (58%).

**Recommendations**
- Start GET /suggestions sooner (up to 424 ms). Send it when the screen opens instead of after GET /customer/:id. Check first that the code does not decide something from that response.
- Stop defeating memo on ItemRow (up to 56.2 ms). Where ItemRow is rendered, keep onToggle stable with useCallback. The values are equal every time, only their identity changes.
- Break up or defer reconcileInventory (up to 90.2 ms). Split it across frames, move it out of the load path, or make it cheaper. It blocks everything for 109 ms at a time.
- Start independent requests in parallel instead of one after another.
- Render cached or skeleton content immediately and refresh in the background.
- Hold one request back in an experiment to learn whether the screen really waits for it.

**Validate the fix** Record the same flow at least 5 times before and after, then compare them. Expect the cold-load p50 for OrderDetail under 1.00 s.

### 4. JS thread froze up to 199 ms on OrderDetail
🟡 medium · confidence medium · responsiveness · 25 of 25

**Evidence (measured)**
- 25 JS freezes of 100 ms or more across 25 visits (25 total); worst 199 ms, 4.75 s frozen in all.
- 95% of the frozen time is accounted for: reconcileInventory at App.tsx:28 2.25 s, React render 2.07 s.

**Probable cause (measured)** reconcileInventory at App.tsx:28 was running for 47% of the frozen time, React render for 44%.

**Recommendations**
- Break up or defer reconcileInventory at App.tsx:28: split it across frames, cache its result, or run it after the screen is ready.

**Validate the fix** Record the same flow at least 5 times before and after, then compare them. Expect the worst freeze on OrderDetail under 100 ms and JS blocked time to drop.

### 5. TextInput takes up to 385 ms to respond
🟡 medium · confidence medium · responsiveness · 1 of 1

**Evidence (measured)**
- Worst case: 385 ms before the handler could run, 0.52 ms in the handler, −0.00 ms until the result was mounted. Timed by React Native.

**Probable cause (inferred)** JavaScript was free, yet the event reached it late. That points at the UI thread: a keyboard opening, native layout or a heavy native view.

**Recommendations**
- Look at the UI thread around this moment in Xcode Instruments or Perfetto. The first keyboard after launch is slow on simulators and is not your code.

**Validate the fix** Record the same flow at least 5 times before and after, then compare them. Expect the worst response under 200 ms.

## Screens

| Screen | Health | Visits | Cold load p50 | Cold load p95 | Slowest render p50 | JS blocked p50 | Worst freeze | Dropped frames |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| OrderDetail | 🟡 attention | 25 | 1.12 s (n=13) | 1.13 s | 82.2 ms (n=25) | 369 ms | 199 ms | 1.5% |
| Orders | 🟢 good | 25 | n/a | n/a | 3.89 ms (n=24) | 0.00 ms | 0.00 ms | 1.2% |

## Network

| Endpoint | Calls | p50 | p95 | Max | Failed |
| --- | --- | --- | --- | --- | --- |
| GET /banner | 13 | 458 ms | 465 ms | 466 ms | 0 |
| GET /suggestions | 13 | 424 ms | 424 ms | 424 ms | 0 |
| GET /order/:id | 13 | 266 ms | 268 ms | 268 ms | 0 |
| GET /customer/:id | 13 | 223 ms | 224 ms | 225 ms | 0 |

## Data coverage

| Signal | Coverage | Detail | To improve |
| --- | --- | --- | --- |
| Screen load markers | full | 2 of 2 screens |  |
| Component timings and render reasons | full | Read from every React commit |  |
| Freeze attribution | full | 95% of frozen time accounted for, functions sampled |  |
| Tap and typing response | full | Timed by React Native |  |
| Native frame timing | full | UI-thread frames measured |  |
| Memory | full | JS heap + process |  |
| Network | full | 100 requests |  |

## Limits

- React Profiler actualDuration is JS render time. Native layout and drawing are measured only through UI-thread frame timing.
- Component timings, render reasons and CPU samples exist only in development builds. Development checks inflate them, so read them as shares and rankings.
- Replayed savings assume a fix removes a render completely and changes nothing else. Re-record after the fix; Compare shows what it was really worth.
- JS freezes are gaps between requestAnimationFrame callbacks, timed on the JS thread. A freeze can contain several tasks.
- Overlap in time between a freeze and instrumented work is evidence, not proof, of cause.
- Request time is measured on the device from send to response: server time, payload transfer and network latency combined.
- Native frame windows include idle frames, so dropped-frame shares understate jank during scrolling or animation.
- Development builds, the debugger connection and CPU sampling hold extra memory. Confirm growth in a release build before hunting a leak.
- Debug builds and emulators are slower than release builds on real devices. Compare before/after recordings made the same way rather than reading absolute numbers.
