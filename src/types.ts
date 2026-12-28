// Event shapes the SDK records. They mirror core/schema.js, which validates them.

export type CommitPhase = 'mount' | 'update' | 'nested-update';

export type InputChange = {key: string; change: 'value' | 'identity' | 'function'};

export type RenderReason = 'no-changes' | 'identity-only' | 'value';

/**
 * Why a component rendered. `state` and `context` renders have their own
 * reason; `props`, `unstable` (same values, new identity) and `parent` (nothing
 * changed) happened only because something above rendered.
 */
export type TreeReason = 'mount' | 'state' | 'context' | 'unstable-context' | 'props' | 'unstable' | 'parent';

export type ChangedInput = {key: string; change: InputChange['change']};

/** Components of one name under one parent that rendered for the same reason. */
export type TreeNode = {
  name: string;
  /** Index of the parent node, -1 at the top. */
  parent: number;
  reason: TreeReason;
  count: number;
  /** Render time including children, summed over `count`. */
  ms: number;
  maxMs: number;
  changed?: ChangedInput[];
  memo?: true;
  /** On `unstable-context`: nothing but the context made it render. */
  alone?: true;
  compiled?: true;
};

/** A component whose update started the commit. */
export type TreeOrigin = {name: string; path: string[]; hooks: string[]; count: number};

export type PerfEvent =
  | {kind: 'navigation'; at: number; screen: string; from: string}
  | {kind: 'touch'; at: number; screen: string; x: number | null; y: number | null}
  | {kind: 'interaction'; at: number; screen: string; name: string}
  | {kind: 'ready'; at: number; screen: string; sinceFocusMs: number; warm: boolean}
  | {
      kind: 'commit';
      at: number;
      screen: string;
      id: string;
      phase: CommitPhase;
      actualDuration: number;
      baseDuration: number;
      startTime: number;
    }
  | {kind: 'render-cause'; at: number; screen: string; component: string; reason: RenderReason; changed: InputChange[]}
  | {kind: 'dispatch'; at: number; screen: string; type: string; durationMs: number}
  | {
      kind: 'request';
      at: number;
      screen: string;
      method: string;
      path: string;
      durationMs: number;
      status: number | null;
      /** Sent no id, query or body, so nothing in it can have come from another response. */
      plain: boolean;
    }
  | {kind: 'js-gap'; at: number; screen: string; gapMs: number}
  | {kind: 'span'; at: number; screen: string; name: string; durationMs: number}
  | {kind: 'memory'; at: number; screen: string; scope: 'js-heap' | 'process'; bytes: number; source: string}
  | {
      kind: 'frames';
      at: number;
      screen: string;
      windowMs: number;
      frames: number;
      dropped: number;
      slow: number | null;
      worstMs: number | null;
      refreshHz: number | null;
    }
  | {
      /** One React commit: what started it and everything that rendered because of it. */
      kind: 'tree';
      at: number;
      screen: string;
      durationMs: number;
      mount: boolean;
      origins: TreeOrigin[];
      nodes: TreeNode[];
      folded: number;
      /** Time the analyzer itself spent reading this commit. */
      inspectMs: number;
    }
  | {
      /** One input event, timed by React Native from the finger to the native mount. `at` is the end. */
      kind: 'input';
      at: number;
      screen: string;
      name: string;
      target: string | null;
      delayMs: number;
      handlerMs: number;
      durationMs: number;
    }
  | {kind: 'startup'; at: number; screen: string; bundleMs: number | null; totalMs: number}
  | {
      /** One automated re-open of a screen. `delayMs` was added to `request` when arm is 'delayed'. */
      kind: 'trial';
      at: number;
      screen: string;
      experiment: string;
      arm: 'control' | 'delayed';
      request: string | null;
      delayMs: number;
      index: number;
      of: number;
    }
  | {kind: 'native'; at: number; screen: string; probeId: string; name: string; unit: string; value: number};

export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** An event before the recorder stamps the active screen on it. */
export type PendingEvent = DistributiveOmit<PerfEvent, 'screen'> & {screen?: string};

export type ProbeStatus = {id: string; label: string; state: 'ready' | 'unavailable' | 'error'; reason: string};

export type MemoryStatus = {status: 'available'; source: string} | {status: 'unavailable'; reason: string};

export type AnalyzerConfig = {
  /** Defaults to __DEV__. React Profiler timings need a dev or profiling React build. */
  enabled?: boolean;
  /** Where the dashboard runs. Defaults to the Metro host on port 8790; false disables the link. */
  dashboard?: false | {host?: string; port?: number};
  /** Ring buffer size on the device. Older events are overwritten (and counted as lost). */
  bufferSize?: number;
  /** How often memory and native frame samples are taken. */
  sampleIntervalMs?: number;
  /** Smallest requestAnimationFrame gap recorded. */
  jsGapThresholdMs?: number;
  /** Start recording without waiting for the dashboard. */
  autoStart?: boolean;
  /** Turns a request URL into what is stored. Defaults to dropping query and fragment and labelling ids in the path. */
  redactUrl?: (url: string) => string;
  app?: {name: string; version: string};
  build?: 'debug' | 'release' | 'profile';
};

/** The parts of a React Navigation container ref the analyzer uses. */
export type NavigationLike = {
  isReady(): boolean;
  getCurrentRoute(): {name: string; params?: object} | undefined;
  addListener(event: 'state', listener: () => void): () => void;
  canGoBack(): boolean;
  goBack(): void;
  navigate(name: string, params?: object): void;
};

export type PilotPlan = {visits: number; request: string | null; delayMs: number};

export type PilotStatus =
  | {state: 'idle'}
  | {state: 'running'; screen: string; request: string | null; done: number; of: number}
  | {state: 'failed'; reason: string};
