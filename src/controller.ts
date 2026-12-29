import {TurboModuleRegistry, type TurboModule} from 'react-native';

import {memoryStatus, startCollectors} from './collectors';
import {createSourceCollector, inspectCommit, watchCommits, type SourceFrames} from './fibers';
import {reportStartup, watchInputs} from './inputTiming';
import {deviceInfo, probeStatuses} from './nativeProbe';
import {ignoreUrlPrefix, instrumentNetwork, setUrlRedactor} from './network';
import {cancelPilot, pilotAvailable, pilotStatus, runPilot} from './pilot';
import {
  activeScreen, clearSession, clockSource, eventsSince, isEnabled, isRecording, now, recordTree, recordingSession,
  releaseUntil, setEnabled, setRecordingState,
} from './recorder';
import type {AnalyzerConfig, PilotPlan} from './types';

export const DEFAULT_PORT = 8790;
const RECORDING_POLL_MS = 500;
const IDLE_POLL_MS = 2000;
const OFFLINE_POLL_MS = 5000;
const REQUEST_TIMEOUT_MS = 3000;
// Changes on every JS reload, so the dashboard can tell a reload from a new session.
const RUN_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
// Lets the dev server find this app among the runtimes Metro is connected to.
(globalThis as {__SEISMO_RUN_ID__?: string}).__SEISMO_RUN_ID__ = RUN_ID;

let config: AnalyzerConfig = {};
let stopCollectors: (() => void) | null = null;
// Where each component's JSX was written, as bundle positions. The dev server turns them into source files.
let unsentFrames: Record<string, SourceFrames> = {};
const collectSource = createSourceCollector((name, frames) => {
  unsentFrames[name] = {...unsentFrames[name], ...frames};
});
let metro: ReturnType<typeof metroAddress> = {host: 'localhost', port: null};
let signals = {commits: false, inputs: false};

export function setRecording(next: boolean): void {
  if (!isEnabled() || isRecording() === next) return;
  setRecordingState(next);
  if (next) reportStartup();
  stopCollectors?.();
  stopCollectors = next
    ? startCollectors({sampleIntervalMs: config.sampleIntervalMs ?? 2000, jsGapThresholdMs: config.jsGapThresholdMs ?? 50})
    : null;
}

interface SourceCodeSpec extends TurboModule {
  getConstants(): {scriptURL?: string};
}

/**
 * The device already reaches the machine serving the JS bundle (10.0.2.2 on
 * the Android emulator, the LAN IP on a physical device), so the dashboard is
 * assumed to run there too.
 */
function metroAddress(): {host: string; port: number | null} {
  try {
    const scriptURL = TurboModuleRegistry.get<SourceCodeSpec>('SourceCode')?.getConstants().scriptURL;
    const [, host, port] = /^https?:\/\/([^/:]+)(?::(\d+))?/.exec(scriptURL ?? '') ?? [];
    if (host) return {host, port: Number(port ?? 80)};
  } catch {
    // Fall back to the platform default below.
  }
  // A release build has no Metro. `seismo serve` runs `adb reverse`, so localhost reaches this machine from phones and emulators.
  // The emulator's own 10.0.2.2 does not work there: from Android 17, apps need a permission for local network addresses.
  return {host: 'localhost', port: null};
}

function header() {
  return {
    protocol: 1,
    runId: RUN_ID,
    session: recordingSession(),
    device: deviceInfo(),
    app: config.app ?? null,
    build: config.build ?? (__DEV__ ? 'debug' : 'release'),
    clock: clockSource(),
    memoryStatus: memoryStatus(),
    probes: probeStatuses(),
    signals,
    pilot: pilotStatus(),
    canReopen: pilotAvailable(),
    metroPort: metro.port,
    recording: isRecording(),
    screen: activeScreen(),
    now: now(),
  };
}

type Command = 'start' | 'stop' | 'clear' | 'cancel-pilot' | {pilot: PilotPlan};

function obey(command: Command): void {
  if (command === 'start') setRecording(true);
  else if (command === 'stop') setRecording(false);
  else if (command === 'clear') clearSession();
  else if (command === 'cancel-pilot') cancelPilot();
  else if (command.pilot) void runPilot(command.pilot);
}

function inspectCommits(): (() => void) | null {
  return watchCommits(root => {
    if (!isRecording()) return;
    const started = now();
    const commit = inspectCommit(root, collectSource);
    recordTree(commit, now() - started);
  });
}

/** Polls the dashboard with new events; commands come back on the response. */
function startDashboardLink(): () => void {
  const port = (config.dashboard && config.dashboard.port) || DEFAULT_PORT;
  const host = (config.dashboard && config.dashboard.host) || metro.host;
  const base = `http://${host}:${port}`;
  ignoreUrlPrefix(base);
  let cursor = 0;
  let overheadMs: number | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  const schedule = (delayMs: number) => {
    if (!stopped) timer = setTimeout(poll, delayMs);
  };

  async function poll() {
    const started = now();
    const batch = eventsSince(cursor);
    const sentFrames = unsentFrames;
    unsentFrames = {};
    const body = JSON.stringify({...header(), frames: sentFrames, seq: batch.first, lost: batch.lost, overheadMs, events: batch.events});
    // Packaging runs on the JS thread; the network wait does not. Reported so the tool's own cost is visible.
    // A timed-out batch is sent again; `seq` lets the server drop what it already has.
    overheadMs = now() - started;
    const controller = new AbortController();
    const abort = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(`${base}/ingest`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body, signal: controller.signal});
      if (!response.ok) throw new Error(`dashboard replied ${response.status}`);
      cursor = batch.cursor;
      releaseUntil(cursor);
      const reply: {commands?: Command[]} = await response.json();
      for (const command of reply.commands ?? []) obey(command);
      schedule(isRecording() ? RECORDING_POLL_MS : IDLE_POLL_MS);
    } catch {
      // Dashboard not running. Unsent events wait in the ring buffer until overwritten.
      for (const [name, frames] of Object.entries(sentFrames)) unsentFrames[name] = {...frames, ...unsentFrames[name]};
      schedule(OFFLINE_POLL_MS);
    } finally {
      clearTimeout(abort);
    }
  }

  schedule(0);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

/** Starts the analyzer. Returns a function that stops it. <Seismo> calls this for you. */
export function startAnalyzer(next: AnalyzerConfig = {}): () => void {
  config = next;
  const enabled = next.enabled ?? __DEV__;
  setEnabled(enabled, next.bufferSize);
  if (!enabled) return () => undefined;
  metro = metroAddress();
  // React Native asks Metro to symbolicate warnings. That is not the app's traffic.
  if (metro.port != null) ignoreUrlPrefix(`http://${metro.host}:${metro.port}/`);
  setUrlRedactor(next.redactUrl);
  instrumentNetwork();
  const stopInspecting = inspectCommits();
  const stopInputs = watchInputs();
  signals = {commits: stopInspecting != null, inputs: stopInputs != null};
  const stopLink = next.dashboard === false ? () => undefined : startDashboardLink();
  if (next.autoStart) setRecording(true);
  return () => {
    stopLink();
    stopInspecting?.();
    stopInputs?.();
    setRecording(false);
  };
}

/**
 * Everything recorded since recording started or was last cleared, as a
 * session file `seismo analyze` and the dashboard can open. For use without a
 * dashboard: a connected dashboard takes over the events it has received.
 */
export function exportSession(label?: string): string {
  const {events, lost} = eventsSince(0);
  const {device, app, build, clock, memoryStatus: memory, probes} = header();
  return JSON.stringify({
    format: 'rnspa-session',
    version: 1,
    label: label ?? null,
    createdAt: new Date().toISOString(),
    app,
    device,
    build,
    clock,
    memoryStatus: memory,
    probes,
    signals,
    lost,
    overheadMs: [],
    events,
  });
}
