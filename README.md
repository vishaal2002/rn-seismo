<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/vishaal2002/rn-seismo/main/.github/images/banner-dark.png">
    <img alt="Seismo. See what makes a React Native screen slow, and what each fix would give back." src="https://raw.githubusercontent.com/vishaal2002/rn-seismo/main/.github/images/banner-light.png">
  </picture>
</h1>

<p align="center">
  <a href="https://www.npmjs.com/package/rn-seismo"><img alt="rn-seismo on npm" src="https://img.shields.io/npm/v/rn-seismo?style=flat-square&label=npm&labelColor=555&color=c2381b"></a>
  <img alt="React Native 0.72 or newer" src="https://img.shields.io/badge/React_Native-0.72%2B-15191c?style=flat-square">
  <img alt="Node.js 22.12 or newer" src="https://img.shields.io/badge/Node.js-22.12%2B-15191c?style=flat-square">
  <img alt="No runtime dependencies" src="https://img.shields.io/badge/runtime_dependencies-0-15191c?style=flat-square">
  <a href="https://github.com/vishaal2002/rn-seismo/blob/main/LICENSE"><img alt="MIT licence" src="https://img.shields.io/badge/licence-MIT-15191c?style=flat-square"></a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/rn-seismo">npm</a> &nbsp;&nbsp;
  <a href="#try-it-in-a-minute">Try it</a> &nbsp;&nbsp;
  <a href="#set-up">Set up</a> &nbsp;&nbsp;
  <a href="#what-you-can-do-with-it">Features</a> &nbsp;&nbsp;
  <a href="#how-far-to-trust-it">Accuracy</a> &nbsp;&nbsp;
  <a href="https://github.com/vishaal2002/rn-seismo/blob/main/docs/INTEGRATION.md">Docs</a>
</p>

Wrap your app once and open the slow screen a few times. Seismo gives you a short list of fixes, each with the time it would give back. **Switch a fix on and see the screen without the problem, before you write any code.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/vishaal2002/rn-seismo/main/.github/images/fixes-dark.gif">
  <img alt="Switching on four fixes one by one. The load time counts down from 1.12 seconds to 536 milliseconds and the traces shrink." src="https://raw.githubusercontent.com/vishaal2002/rn-seismo/main/.github/images/fixes-light.gif">
</picture>

Every line on the ruler is 10 ms of load time. The red ones can come back.

## Try it in a minute

No app and no install needed. This opens the recording shown above:

```sh
npx rn-seismo demo      # then open the printed address
```

## Did it really get faster?

That is the question Seismo is built around. After making the four changes above, the same screen was recorded again:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/vishaal2002/rn-seismo/main/.github/images/compare-dark.png">
  <img alt="Predicted: 579 milliseconds given back. Measured: 590 milliseconds." src="https://raw.githubusercontent.com/vishaal2002/rn-seismo/main/.github/images/compare-light.png">
</picture>

These are real numbers from the app in [`example/`](https://github.com/vishaal2002/rn-seismo/blob/main/example/App.tsx), which has four problems planted in it and nothing marked except when the screen is ready. It has fixed server times and ran on a simulator, so expect a wider gap in a real app. The Compare page shows yours.

## Tried on a real app

Bluesky's Android app, in a release build on a physical phone. Seismo's recordings showed that tapping a post waited for the whole thread screen to render before asking for the replies. Perfetto showed the same order.

| Tap to replies ready | Before | With a prototype fix |
|---|---|---|
| Median | 873 ms (14 runs) | 521 ms (11 runs) |

One phone and one account. Reported as [bluesky-social/social-app#12884](https://github.com/bluesky-social/social-app/issues/12884). The version used at the time did not put this on its fix list; it was found by reading the recordings. It is now the first entry, with a predicted saving of 223 ms. The rule was written knowing the answer, so treat it as a regression test, not as proof for other apps.

## Set up

```sh
npm install rn-seismo
npx pod-install        # iOS
```

Then rebuild the app. `rn-seismo` is on [npm](https://www.npmjs.com/package/rn-seismo) and has no dependencies of its own.

**1. Wrap the app**

```tsx
import {Seismo, useScreenReady} from 'rn-seismo';

<Seismo navigation={navigationRef}>
  <NavigationContainer ref={navigationRef}>…</NavigationContainer>
</Seismo>
```

**2. Say when a screen is ready**, once per screen you care about: when can the user do what they came for?

```tsx
useScreenReady('OrderDetail', order != null);
```

**3. Record**

```sh
npx seismo serve  # http://localhost:8790
```

Start a development build, press **Record**, use the app. Emulators and simulators connect by themselves, Android over USB through `adb reverse`, and phones on Wi-Fi through Metro's address. Release builds render your app untouched.

[docs/INTEGRATION.md](https://github.com/vishaal2002/rn-seismo/blob/main/docs/INTEGRATION.md) covers Expo Router, other navigators, and release and profiling builds.

## What you can do with it

### See what one update set off

Every React commit is recorded: which state changed, in which component, everything that rendered because of it, and which part of that produced what was already on screen.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/vishaal2002/rn-seismo/main/.github/images/update-dark.png">
  <img alt="One state change in OrderDetailScreen rendered 246 components. 241 of them produced what was already there." src="https://raw.githubusercontent.com/vishaal2002/rn-seismo/main/.github/images/update-light.png">
</picture>

### Ask whether a request matters

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/vishaal2002/rn-seismo/main/.github/images/requests-dark.png">
  <img align="right" width="340" alt="Holding back GET /banner changed nothing. Holding back GET /suggestions by 300 milliseconds made the screen 317 milliseconds later." src="https://raw.githubusercontent.com/vishaal2002/rn-seismo/main/.github/images/requests-light.png">
</picture>

A timeline cannot tell you if a screen waits for a request or only happens to overlap with it. So Seismo runs an experiment.

*Test it* re-opens the screen 12 times and holds that request back on a random half of them. If the screen comes later by as much, the load waits for it.

In the example:

- Holding `/suggestions` back by 300 ms made the screen **317 ms later**. The load waits for it.
- Holding `/banner` back **changed nothing**, so making `/banner` faster would not help.

<br clear="both">

### And the rest

| | |
|---|---|
| **Switch a fix on before writing it** | The recorded commits are added up again without the renders that fix would stop, so two fixes for the same problem do not count twice. |
| **Get the function behind a freeze** | While you record, Hermes is sampled through Metro. Pauses that are not rendering are explained by function name and source line. |
| **Hand it over** | *Copy as task* puts the evidence, the code and the check for one fix on your clipboard, for a ticket or a coding agent. |
| **Find out if it worked** | *Compare recordings* puts the prediction next to the result. A change only counts as faster or slower when it is larger than the noise between visits. |
| **Find requests that start too late** | A request sent only after the screen has rendered makes the user wait for both. Seismo says how much sending it from the tap would give back, in release builds too. |
| **Compare two builds properly** | `seismo bench` installs them in turn on an Android device, runs the same flow on each launch and compares the recordings. |
| **Keep it fast** | In CI: `seismo compare before.json after.json --fail-on-regression` |

## How it works

1. `<Seismo>` records React commits, requests, taps and pauses in your app.
2. `seismo serve`, on your machine, receives them and adds function names from Hermes through Metro.
3. The dashboard turns them into fixes, and can tell the app to re-open a screen or hold a request back.
4. The recording is a file that `seismo compare` reads in CI.

Recordings stay on your machine. [docs/ARCHITECTURE.md](https://github.com/vishaal2002/rn-seismo/blob/main/docs/ARCHITECTURE.md) has the details.

## How far to trust it

Every number says where it comes from. What was not measured is reported as not measured.

| Label | What it means |
|---|---|
| **replayed** | The recorded commits were added up again without the avoidable renders |
| **sampled** | Hermes was caught inside this function while the app was stuck |
| **modelled** | Worked out from the recorded request times |
| **confirmed by experiment** | A request was held back on random visits, and the load followed |

- Component times come from development builds, which are slower than release builds. Read them as shares and rankings, and compare recordings made the same way.
- A render counts as wasted when state, contexts and prop values were the same. A function prop with a new identity counts as the same value. Look at what the function captures before you memoize it.
- Reading commits costs time on the JavaScript thread. *Recording quality* shows how much for each recording; in the example it was 3.8% of the render time.
- It relies on React internals for component detail. If a React release changes them, that detail goes missing and is reported missing.

[docs/METRICS.md](https://github.com/vishaal2002/rn-seismo/blob/main/docs/METRICS.md) has every measurement, threshold and assumption.

<details>
<summary><b>Next to other tools</b></summary>

<br>

| | What it is best at | Seismo adds |
|---|---|---|
| React Native DevTools | Looking closely at one recording: flame graph, performance tracks, memory snapshots | Many visits per screen, a ranked list with expected gains, experiments |
| Rozenite | A platform for DevTools plugins | |
| react-scan, why-did-you-render | Pointing at unnecessary renders as they happen | What they cost during load, and what is left after a fix |
| react-render-profile-mcp | Ranking memoization by wasted time, for coding agents | Requests, functions and load time in the same list; what-if; experiments |
| Flashlight | Frame rate, CPU and memory score of a release build on Android | The cause inside your code |
| Reassure | Catching render-time regressions in Jest | Measuring on a device, with real requests |
| Sentry, Firebase Performance | What your users experience | Finding out why, before release |

Use DevTools to look inside a single function or a heap snapshot, and production monitoring to know which screens matter.

</details>

## Commands

```
seismo serve                      dashboard and connection for the app
seismo demo                       dashboard with a real recording
seismo analyze recording.json     report as Markdown or JSON
seismo compare before.json after.json [--fail-on-regression]
seismo compare before/ after/     every recording in two folders
seismo merge run-*.json --out all.json
seismo bench --app com.shop --before old.apk --after new.apk --flow ./flow.sh --out runs/
```

## Requirements

- React Native 0.72 or newer and React 18 or newer. Taps and typing need 0.83. Function names need Hermes and Metro.
- Node.js 22.12 or newer on your machine. No runtime dependencies.

Tested with the app in `example/`, in development builds on simulators:

| | React Native | React | Worked |
| --- | --- | --- | --- |
| React Native CLI, iOS 27 | 0.86.3 | 19.2.3 | All signals, fix list, experiments |
| React Native CLI, Android 17 | 0.86.3 | 19.2.3 | All signals, fix list, experiments |
| Expo SDK 58 development build, iOS 27 | 0.88.2 | 19.3.0 | All signals, fix list, experiments |

All three find the same four fixes. Android added a fifth worth 3 ms. A release build with React's profiling renderer (React Native 0.89.1, React 19.3.0, Android 17 emulator) found three of the four; the fourth is a function name, which needs a development build. Also used in one large app, Bluesky (React Native 0.89.1, Expo 59, React 19.3.0), as a release build on an Android 14 phone, where requests, taps, pauses, frames and memory worked. Not tested yet: physical iPhones, Expo Router, Windows and Linux, and versions other than these.

## More

[Integration](https://github.com/vishaal2002/rn-seismo/blob/main/docs/INTEGRATION.md), [metrics](https://github.com/vishaal2002/rn-seismo/blob/main/docs/METRICS.md), [architecture](https://github.com/vishaal2002/rn-seismo/blob/main/docs/ARCHITECTURE.md), [changelog](https://github.com/vishaal2002/rn-seismo/blob/main/CHANGELOG.md), [contributing](https://github.com/vishaal2002/rn-seismo/blob/main/CONTRIBUTING.md)

The dashboard bundles [Anime.js](https://animejs.com), [Geist](https://vercel.com/font) and [Phosphor Icons](https://phosphoricons.com). Their licences are in `dashboard/vendor/`.

Released under the [MIT licence](https://github.com/vishaal2002/rn-seismo/blob/main/LICENSE).
