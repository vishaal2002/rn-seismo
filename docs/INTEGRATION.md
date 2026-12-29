# Integration guide

One component is required. Everything after it is optional and adds one kind of evidence.

| Step | Adds | Effort |
|---|---|---|
| `<Seismo navigation={ref}>` | Every component's render time and render reason, requests, taps and typing, pauses, memory, native frames, screens, automatic re-opening | Required, once |
| `useScreenReady` | Measured load time instead of an estimate | 1 line per screen |
| `instrumentReducer` | Reducer time per action | 1 line |
| `trace()` / `traceAsync()` | Names for your own work when no CPU sampling is available | Per function |
| `<Profiled id>`, `useWhyRender` | Render time and changed inputs under a name you choose. Rarely needed now that every commit is read | Per component |

**Recording quality** in the dashboard shows what a recording could and could not see.

## Install

```sh
npm install rn-seismo
```

Then `pod install` and rebuild. The native part is small and optional: without it, native frames and process memory read *Not measured* and everything else works.

It has to be a normal dependency, not a dev dependency: your app imports it. In release builds it renders your app untouched unless you pass `enabled: true`.

## React Navigation

```tsx
import {NavigationContainer, createNavigationContainerRef} from '@react-navigation/native';
import {Seismo} from 'rn-seismo';

const navigationRef = createNavigationContainerRef();

export default function App() {
  return (
    <Seismo navigation={navigationRef}>
      <NavigationContainer ref={navigationRef}>
        <RootStack />
      </NavigationContainer>
    </Seismo>
  );
}
```

The ref names screens by route and lets the dashboard leave and re-open the current screen. You do not need `onReady` or `onStateChange`.

## Expo Router

```tsx
// app/_layout.tsx
import {Stack, useNavigationContainerRef} from 'expo-router';
import {Seismo} from 'rn-seismo';

export default function Layout() {
  const navigationRef = useNavigationContainerRef();
  return (
    <Seismo navigation={navigationRef}>
      <Stack />
    </Seismo>
  );
}
```

Expo Go cannot load the native part, so frames and process memory are missing there. A development build has everything.

Requests made with the global `fetch` are recorded, both React Native's and the one Expo installs. A `fetch` imported from `expo/fetch` is not. Neither is one the app copied to a variable before `<Seismo>` mounted, unless `rn-seismo/early` was imported first (see [Release and profiling builds](#release-and-profiling-builds)).

## Another navigator

Call `setActiveScreen(name)` whenever the visible screen changes. Load times and all other evidence work. Repeats and experiments need a React Navigation ref, because Seismo has to know how to leave a screen and come back.

## Load time: `useScreenReady(screen, ready)`

```tsx
useScreenReady('OrderDetail', order != null && customer != null);
```

- Pass the route name and the condition under which a user can do what they came for, not when the spinner shows.
- Only the first ready of a visit counts, so a refetch is not a load.
- Coming back to a screen that stayed mounted is a **warm** load and is kept apart.
- A load starts at the tap or navigation, not at app launch. For launch, see App start in the dashboard (React Native 0.83+).
- Without it, load is estimated as the end of the first burst of renders and requests followed by a quiet second. Estimates have low confidence, and experiments need the real mark.

## Naming functions

With Metro running and Hermes, the dev server samples the CPU while you record and names the functions behind every pause. Nothing to set up. Where that is not possible, name suspects yourself:

```ts
const rows = trace('parseOrders', () => parse(json));
const user = await traceAsync('loadUser', () => api.user());
```

`traceAsync` is wall-clock time, waiting included.

## Reducers

```ts
configureStore({reducer: instrumentReducer(rootReducer)});
```

Times the reducer only. Selectors, subscribers and the render that follows are measured elsewhere.

## Options

```tsx
<Seismo navigation={ref} config={{app: {name: 'Shop', version: '1.4.0'}}}>
```

| Option | Default | Meaning |
|---|---|---|
| `enabled` | `__DEV__` | When false, children are rendered untouched: no view, no profiler, no patches. Read once on mount. |
| `dashboard` | Metro's host, port 8790 | `{host, port}` of `seismo serve`, or `false` to stay on the device. |
| `autoStart` | `false` | Record from launch, to see the first screen. |
| `bufferSize` | `4000` | Events kept on the device until they are sent. Overwritten ones are counted as *lost*. |
| `sampleIntervalMs` | `2000` | Interval for memory and native frames. |
| `jsGapThresholdMs` | `50` | Shortest pause of the JavaScript thread that is recorded. |
| `redactUrl` | drops query, fragment and credentials, and replaces ids in the path | `(url) => string`, applied before a URL is stored. The default keeps the host and cannot recognise plain-word usernames, such as `/users/alice`. Set this if either identifies someone. |
| `app`, `build` | none | Shown on reports. |

## Custom probes

```ts
registerProbe({
  id: 'image-cache',
  label: 'Image cache',
  read: () => ({name: 'Cached images', unit: 'items', value: ImageCache.size()}),
});
```

Read on the same timer as memory. The values are in the recording and in the JSON report.

## Without the dashboard

```ts
setRecording(true);
// later
const json = exportSession('checkout'); // then: seismo analyze file.json
```

Function names and source locations need the dev server, so they are missing from a recording made this way.

## Release and profiling builds

Development builds explain a problem; release builds tell you how big it really is.

| Build | Records |
|---|---|
| Development | Everything |
| Release with `enabled: true` | Requests, taps, pauses, memory, native frames, load marks, `trace()`. The fix list is limited to requests. |
| Release with React's profiling renderer | The same, plus component times and render reasons, close to release speed. No function names or source positions. |

**1. Turn Seismo on for builds made to be recorded**, never for the ones you ship:

```tsx
<Seismo navigation={ref} config={{enabled: __DEV__ || RECORDING_BUILD, autoStart: true}}>
```

**2. Import `rn-seismo/early` first.** React only reports to a hook that exists before its renderer loads, and code that copies `fetch` at launch has to get the instrumented one. In Expo apps it goes after `import 'expo'`, which installs Expo's `fetch`.

```js
// index.js, before the app is imported
if (RECORDING_BUILD) require('rn-seismo/early');
```

**3. For component times, build with the profiling renderer:**

```js
// metro.config.js
const {withSeismoProfiling} = require('rn-seismo/metro');
module.exports = withSeismoProfiling(config);
```

```sh
SEISMO_PROFILE=1 npx react-native run-android --mode release
```

Without that variable the config is returned as it was. Pass `build: 'profile'` in the config, so reports say which kind it was.

**4. Let the app reach your machine.**

- **Android** release builds block plain HTTP. Set `android:usesCleartextTraffic="true"` on `<application>` for the recording build. Phones over USB and emulators then connect by themselves, because `seismo serve` runs `adb reverse`. From Android 17, any other local address, such as your machine's Wi-Fi address, also needs the `ACCESS_LOCAL_NETWORK` permission.
- **iPhones** need the address of your machine, because a release build does not know it: `dashboard: {host: '192.168.1.20'}`.

## Comparing two builds

One recording before and one after a change says little: phones warm up, servers have slow minutes, and the first launch after an install is different. `seismo bench` repeats the same flow and alternates between the builds. It needs an Android phone or emulator, and builds with `enabled: true` and `autoStart: true` (see above).

```sh
npx seismo bench --app com.example.shop \
  --before old.apk --after new.apk \
  --flow ./open-order.sh --runs 10 --out runs/early-request
```

Each round stops the app, installs its build (keeping the app's data), launches it, waits `--wait` seconds (5), runs the flow and saves the recording. The order is before, after, after, before, and so on.

**The flow** is any command, and it fails the round when its exit code is not 0. `adb` works in it without a path and talks to the right device. `SEISMO_BUILD` and `SEISMO_ROUND` say what is running.

```sh
#!/bin/bash
set -e
adb shell input tap 540 800        # open the first order
sleep 3
adb shell input keyevent KEYCODE_BACK
```

With [Maestro](https://maestro.dev): `--flow "maestro test open-order.yaml"`. Without a flow, each round is a cold start.

**What you get** in `--out`: `before/` and `after/` with a recording per round, `report.md` with the comparison, and `bench.json` with every round, why it failed if it did, and the battery and heat at its start. Rounds that failed are not compared.

The comparison counts visits. If the flow opens the screen three times, ten launches give 30, but visits of one launch resemble each other, so the p-value looks a little better than it should. More `--runs` are worth more than more visits per run.

Without `--before` and `--after`, it repeats the flow on the installed app and writes a report. Function names are not sampled during a bench, because reading them pauses the app.

## What it costs the app

- One callback per frame, one sample every 2 seconds and one upload every 500 ms while recording. Nothing is collected while not recording.
- Reading each React commit costs time on the JavaScript thread, after React has finished. **Recording quality** shows the total for your recording. In the bundled sample see *Cost of reading commits*.
- Reading a CPU profile pauses JavaScript for tens of milliseconds. It is only done after the app has been quiet for 2.5 seconds, when recording stops, or after 60 seconds at an idle moment.

## iOS 27 SDK

React Native 0.86's project template has no scene delegate, and apps built against the iOS 27 SDK crash at launch without one. That is unrelated to Seismo, but you will meet it in a fresh test app.
