// Event ring buffer and screen tracking. No React Native imports, so it can be
// unit tested in Node.
import type {InspectedCommit} from './fibers';
import type {CommitPhase, InputChange, PendingEvent, PerfEvent, RenderReason} from './types';

/** Profiler id for the whole app tree. Must match SCREEN_TREE_ID in core/schema.js. */
export const SCREEN_TREE_ID = 'screen-tree';
const DEFAULT_BUFFER = 4000;
// A screen whose data is cached can report ready before the navigator names it.
const EARLY_READY_WINDOW_MS = 2000;
const MAX_LABEL = 80;

let enabled = false;
let capacity = DEFAULT_BUFFER;
let buffer: Array<PerfEvent | undefined> = new Array(capacity);
let head = 0;
let size = 0;
// Events ever pushed and the count at the last clear, so the transport can drain only new events.
let pushed = 0;
let clearedAt = 0;
let recording = false;
let session = 0;
let screen = 'unknown';
let focusedAt = 0;
let earlyReady: {screen: string; at: number} | null = null;
// Each focus gets one ready mark: a later refetch on the same screen is not a load.
let focusId = 0;
// Commit time of the last <Profiler> report, so the tree React hands over next lines up with it.
let lastCommitAt: number | null = null;
// Last moment anything was rendered or loaded, for telling when a screen has settled.
let lastActivityAt = 0;
let inFlight = 0;
let readyFocusId = -1;
// Mounted screens whose content is ready, so refocusing one is recorded as a warm load...
const readyScreens = new Map<string, number>();
// ...unless a new instance of that screen just mounted (e.g. Profile → Followers → Profile).
const freshMounts = new Map<string, number>();
const listeners = new Set<() => void>();

const perf = (globalThis as {performance?: {now?: () => number}}).performance;
const clockNow = typeof perf?.now === 'function' ? () => perf.now!() : () => Date.now();

export const now = clockNow;
export const clockSource = (): 'performance.now' | 'Date.now' => (typeof perf?.now === 'function' ? 'performance.now' : 'Date.now');

export function setEnabled(next: boolean, bufferSize = DEFAULT_BUFFER): void {
  enabled = next;
  const wanted = Math.max(100, Math.floor(bufferSize));
  if (wanted !== capacity) {
    capacity = wanted;
    buffer = new Array(capacity);
    head = 0;
    size = 0;
    clearedAt = pushed;
  }
}

export const isEnabled = (): boolean => enabled;
export const isRecording = (): boolean => recording;
export const activeScreen = (): string => screen;
export const recordingSession = (): number => session;

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function emit(): void {
  for (const listener of listeners) listener();
}

function clearBuffer(): void {
  buffer.fill(undefined);
  head = 0;
  size = 0;
  clearedAt = pushed;
}

function push(event: PendingEvent): void {
  if (!recording) return;
  const stamped = {...event, screen: event.screen ?? screen} as PerfEvent;
  pushed += 1;
  if (size < capacity) {
    buffer[(head + size) % capacity] = stamped;
    size += 1;
    return;
  }
  buffer[head] = stamped;
  head = (head + 1) % capacity;
}

/** Starts a new session: the open screen is marked so its load is not counted as observed. */
function startSession(from: 'recording' | 'clear'): void {
  session += 1;
  clearBuffer();
  push({kind: 'navigation', at: now(), from});
}

export function setRecordingState(next: boolean): void {
  if (!enabled || recording === next) return;
  recording = next;
  if (next) startSession('recording');
  emit();
}

export function clearSession(): void {
  if (recording) startSession('clear');
  else {
    session += 1;
    clearBuffer();
  }
  emit();
}

/** Call with the focused route name whenever navigation changes. */
export function setActiveScreen(name: string): void {
  if (!enabled || !name || name === screen) return;
  const from = screen;
  screen = name;
  focusedAt = now();
  focusId += 1;
  push({kind: 'navigation', at: focusedAt, from});
  const mountedAt = freshMounts.get(name);
  freshMounts.delete(name);
  const freshInstance = mountedAt != null && focusedAt - mountedAt < EARLY_READY_WINDOW_MS;
  if (earlyReady?.screen === name && focusedAt - earlyReady.at < EARLY_READY_WINDOW_MS) {
    push({kind: 'ready', at: focusedAt, sinceFocusMs: 0, warm: false});
    readyFocusId = focusId;
  } else if (!freshInstance && (readyScreens.get(name) ?? 0) > 0) {
    push({kind: 'ready', at: focusedAt, sinceFocusMs: 0, warm: true});
    readyFocusId = focusId;
  }
  earlyReady = null;
  emit();
}

/** A screen instance mounted. Its first focus is then a cold load even if another instance is mounted. */
export function reportScreenMount(name: string): void {
  if (enabled) freshMounts.set(name, now());
}

/** A mounted screen became ready (cold load). Returns a function to call when it unmounts or stops being ready. */
export function reportScreenReady(name: string): () => void {
  if (!enabled) return () => undefined;
  const at = now();
  if (name !== screen) earlyReady = {screen: name, at};
  else if (readyFocusId !== focusId) {
    push({kind: 'ready', at, sinceFocusMs: at - focusedAt, warm: false});
    readyFocusId = focusId;
  }
  readyScreens.set(name, (readyScreens.get(name) ?? 0) + 1);
  return () => {
    const count = (readyScreens.get(name) ?? 1) - 1;
    if (count > 0) readyScreens.set(name, count);
    else readyScreens.delete(name);
  };
}

/** Events pushed since `cursor`, plus how many were overwritten before they could be read. */
/** `first` is the sequence number of events[0], so a receiver can drop a batch it already has. */
export function eventsSince(cursor: number): {events: PerfEvent[]; first: number; cursor: number; lost: number} {
  const oldest = pushed - size;
  const wanted = Math.max(cursor, clearedAt);
  const first = Math.max(wanted, oldest);
  const events: PerfEvent[] = [];
  for (let seq = first; seq < pushed; seq += 1) {
    const event = buffer[(head + seq - oldest) % capacity];
    if (event) events.push(event);
  }
  return {events, first, cursor: pushed, lost: Math.max(0, oldest - wanted)};
}

const label = (value: string, fallback: string) => value.trim().slice(0, MAX_LABEL) || fallback;
const finite = (...values: number[]) => values.every(Number.isFinite);

export function recordTouch(x: number | null, y: number | null): void {
  push({kind: 'touch', at: now(), x, y});
}

/** Puts a named marker on the timeline, e.g. "Submit pressed". */
export function markInteraction(name: string): void {
  if (!enabled) return;
  push({kind: 'interaction', at: now(), name: label(name, 'interaction')});
}

/** React Profiler onRender callback. */
export function onProfilerRender(
  id: string,
  phase: CommitPhase,
  actualDuration: number,
  baseDuration: number,
  startTime: number,
  commitTime: number,
): void {
  if (!recording || !finite(actualDuration, baseDuration, startTime, commitTime)) return;
  // React's commitTime shares our clock only when that clock is performance.now.
  const at = clockSource() === 'performance.now' ? commitTime : now();
  if (id === SCREEN_TREE_ID) lastCommitAt = at;
  push({kind: 'commit', at, id, phase, actualDuration, baseDuration, startTime});
}

/** What one commit rendered and why. Commits with no component of the app in them (press feedback, for example) are skipped. */
export function recordTree(commit: InspectedCommit, inspectMs: number): void {
  lastActivityAt = now();
  if (!recording || commit.nodes.length === 0) return;
  push({kind: 'tree', at: lastCommitAt ?? now(), ...commit, inspectMs});
  lastCommitAt = null;
}

export function recordInput(input: {at: number; name: string; target: string | null; delayMs: number; handlerMs: number; durationMs: number}): void {
  if (finite(input.at, input.delayMs, input.handlerMs, input.durationMs)) push({kind: 'input', ...input});
}

export function recordStartup(startup: {bundleMs: number | null; totalMs: number}): void {
  push({kind: 'startup', at: now(), ...startup});
}

export function recordTrial(trial: {screen: string; experiment: string; arm: 'control' | 'delayed'; request: string | null; delayMs: number; index: number; of: number}): void {
  push({kind: 'trial', at: now(), ...trial});
}

/** Requests in flight, whether or not they are recorded. Returns the call that ends one. */
export function requestStarted(): () => void {
  inFlight += 1;
  lastActivityAt = now();
  let open = true;
  return () => {
    if (!open) return;
    open = false;
    inFlight -= 1;
    lastActivityAt = now();
  };
}

/** Milliseconds since anything last rendered or loaded; 0 while a request is in flight. */
export const quietForMs = (): number => (inFlight > 0 ? 0 : now() - lastActivityAt);

export function recordRenderCause(component: string, reason: RenderReason, changed: InputChange[]): void {
  push({kind: 'render-cause', at: now(), component: label(component, 'component'), reason, changed});
}

export function recordDispatch(type: string, durationMs: number): void {
  if (finite(durationMs) && durationMs >= 0) push({kind: 'dispatch', at: now(), type: label(type, 'unknown'), durationMs});
}

export function recordRequest(request: {screen: string; method: string; path: string; durationMs: number; status: number | null; plain: boolean}): void {
  if (finite(request.durationMs) && request.durationMs >= 0) push({kind: 'request', at: now(), ...request});
}

export function recordJsGap(gapMs: number): void {
  if (finite(gapMs) && gapMs >= 0) push({kind: 'js-gap', at: now(), gapMs});
}

export function recordSpan(name: string, durationMs: number): void {
  if (finite(durationMs) && durationMs >= 0) push({kind: 'span', at: now(), name: label(name, 'span'), durationMs});
}

export function recordMemory(scope: 'js-heap' | 'process', bytes: number, source: string): void {
  if (finite(bytes) && bytes >= 0) push({kind: 'memory', at: now(), scope, bytes, source});
}

export function recordFrames(window: {windowMs: number; frames: number; dropped: number; slow: number | null; worstMs: number | null; refreshHz: number | null}): void {
  if (finite(window.windowMs, window.frames, window.dropped)) push({kind: 'frames', at: now(), ...window});
}

export function recordNative(sample: {probeId: string; name: string; unit: string; value: number}): void {
  if (finite(sample.value)) push({kind: 'native', at: now(), ...sample});
}

/** Times a synchronous function and records it as a span while recording. */
export function trace<T>(name: string, run: () => T): T {
  if (!recording) return run();
  const start = now();
  try {
    return run();
  } finally {
    recordSpan(name, now() - start);
  }
}

/** Times an async function (wall clock, including awaits) and records it as a span. */
export async function traceAsync<T>(name: string, run: () => Promise<T>): Promise<T> {
  if (!recording) return run();
  const start = now();
  try {
    return await run();
  } finally {
    recordSpan(name, now() - start);
  }
}

/** Lets go of events the dashboard has, so a long recording does not show up as the app's own memory growth. */
export function releaseUntil(cursor: number): void {
  while (size > 0 && pushed - size < cursor) {
    buffer[head] = undefined;
    head = (head + 1) % capacity;
    size -= 1;
  }
  clearedAt = Math.max(clearedAt, pushed - size);
}
