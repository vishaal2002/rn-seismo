// Finger-to-native-mount timing, measured by React Native itself (Event Timing
// API, React Native 0.83+), plus the component each touch landed on.
import {componentName, type Fiber} from './fibers';
import {isRecording, now, recordInput, recordStartup} from './recorder';

type EventEntry = {name: string; startTime: number; duration: number; processingStart: number; processingEnd: number};
type Observer = {observe(options: {type: string; durationThreshold?: number}): void; disconnect(): void};
type ObserverClass = new (callback: (list: {getEntries(): EventEntry[]}) => void) => Observer;
type StartupTiming = {startTime?: number | null; initializeRuntimeStart?: number | null; executeJavaScriptBundleEntryPointStart?: number | null; endTime?: number | null};

// One press arrives as touchstart, pointer and touchend events. Press handlers run on release.
const RELEASE_EVENTS = new Set(['touchend', 'click', 'pointerup']);
const KEY_EVENTS = new Set(['keypress', 'keydown', 'input']);
// Contexts and memo wrappers are fibers too, but nobody would call them the thing they tapped.
const COMPONENT_TAGS = new Set([0, 1, 11, 15]);
const DURATION_THRESHOLD_MS = 16;
// Plumbing between the thing a developer named and the native view that was hit.
const GENERIC = /^(Pressable|Touchable\w*|Text|View|Image|Animated.*|ScrollView|InternalTextInput|ScreenStack\w*|Anonymous|.*NativeComponent)$/;

let lastTarget: {name: string | null; at: number} = {name: null, at: 0};

/** What a touch event says about the view that was hit. `_targetInst` is gone where React Native dispatches natively (0.88). */
type TouchLike = {_targetInst?: Fiber | null; target?: unknown};

/** Remembers the nearest named component under the finger. */
export function noteTouchTarget(event: TouchLike): void {
  const element = event.target as {__internalInstanceHandle?: Fiber} | null | undefined;
  let generic: string | null = null;
  for (let fiber = event._targetInst ?? element?.__internalInstanceHandle ?? null; fiber; fiber = fiber.return) {
    if (!COMPONENT_TAGS.has(fiber.tag)) continue;
    const name = componentName(fiber.type);
    if (!GENERIC.test(name)) {
      lastTarget = {name, at: now()};
      return;
    }
    if (name !== 'Anonymous') generic ??= name;
  }
  lastTarget = {name: generic, at: now()};
}

export function watchInputs(): (() => void) | null {
  const Observers = (globalThis as unknown as {PerformanceObserver?: ObserverClass & {supportedEntryTypes?: readonly string[]}}).PerformanceObserver;
  if (!Observers?.supportedEntryTypes?.includes('event')) return null;
  const observer = new Observers(list => {
    if (!isRecording()) return;
    // Keep one entry per release: the longest, since they share a start and a mount.
    const releases = new Map<number, EventEntry>();
    for (const entry of list.getEntries()) {
      if (!RELEASE_EVENTS.has(entry.name) && !KEY_EVENTS.has(entry.name)) continue;
      const slot = Math.round(entry.startTime / 20);
      const kept = releases.get(slot);
      if (!kept || entry.duration > kept.duration) releases.set(slot, entry);
    }
    for (const entry of releases.values()) {
      const end = entry.startTime + entry.duration;
      recordInput({
        at: end,
        name: entry.name,
        target: RELEASE_EVENTS.has(entry.name) && Math.abs(entry.startTime - lastTarget.at) < 1500 ? lastTarget.name : null,
        delayMs: entry.processingStart - entry.startTime,
        handlerMs: entry.processingEnd - entry.processingStart,
        durationMs: entry.duration,
      });
    }
  });
  observer.observe({type: 'event', durationThreshold: DURATION_THRESHOLD_MS});
  return () => observer.disconnect();
}

/** App start as React Native timed it. Null where the platform does not report it. */
export function reportStartup(): void {
  const timing = (globalThis as {performance?: {rnStartupTiming?: StartupTiming}}).performance?.rnStartupTiming;
  const {startTime, initializeRuntimeStart, executeJavaScriptBundleEntryPointStart: bundleStart, endTime} = timing ?? {};
  const origin = startTime ?? initializeRuntimeStart;
  if (endTime == null || origin == null) return;
  recordStartup({bundleMs: bundleStart == null || bundleStart <= origin ? null : endTime - bundleStart, totalMs: endTime - origin});
}
