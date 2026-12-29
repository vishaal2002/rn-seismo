// Types for the analysis engine (core/*.js). The engine is plain JavaScript so
// it runs unchanged in Node and the browser; these declarations describe it.
import type {PerfEvent} from '../types/types';

export type {PerfEvent};

export const SESSION_FORMAT: 'rnspa-session';
export const SESSION_VERSION: 1;
export const SCREEN_TREE_ID: 'screen-tree';
export const EVENT_KINDS: ReadonlyArray<PerfEvent['kind'] | 'cpu'>;

export type Device = {platform: string; osVersion: string; model: string; emulator: boolean};

export type Session = {
  format: typeof SESSION_FORMAT;
  version: typeof SESSION_VERSION;
  /** How many recordings were joined into this one. */
  recordings: number;
  label: string | null;
  createdAt: string | null;
  app: {name: string; version: string} | null;
  device: Device | null;
  build: string;
  clock: 'performance.now' | 'Date.now';
  memoryStatus: unknown;
  probes: unknown[];
  lost: number;
  overheadMs: number[];
  /** Which optional measurements this recording had. */
  signals: {commits: boolean; inputs: boolean; cpu: boolean};
  sources: Sources;
  events: PerfEvent[];
};

export type Place = {file: string; line: number | null; column: number | null};
/** Component name to where it is written, resolved through Metro. */
export type Sources = Record<string, {defined: Place | null; used: Place | null; library: boolean}>;

export type Thresholds = typeof DEFAULT_THRESHOLDS;
export const DEFAULT_THRESHOLDS: Readonly<Record<
  | 'loadGoodMs' | 'loadPoorMs' | 'tapWindowMs' | 'settleQuietMs' | 'navCommitWindowMs'
  | 'freezeMs' | 'freezePoorMs' | 'freezeCriticalMs' | 'renderPoorMs'
  | 'droppedWarnPct' | 'droppedPoorPct' | 'frozenFrameMs'
  | 'heapGrowthWarnMB' | 'heapGrowthPoorMB' | 'processGrowthWarnMB' | 'processGrowthPoorMB' | 'memoryMinWindowMs' | 'ratchetMinVisits'
  | 'requestGoodMs' | 'requestPoorMs' | 'requestCriticalMs' | 'waterfallMinCalls' | 'waterfallGapMs'
  | 'reducerSlowMs' | 'reducerPoorMs' | 'stormDispatches' | 'stormWindowMs'
  | 'avoidableMinRenders' | 'avoidableShare' | 'churnMinUpdates' | 'churnUpdatesPerInput' | 'remountMin'
  | 'wastedMinMs' | 'wastedPoorMs' | 'ledgerMinMs' | 'responseGoodMs' | 'responsePoorMs'
  | 'attributionMinShare' | 'causeMinShare' | 'minSamplesP95' | 'minSamplesCompare' | 'compareMinRelative' | 'compareAlpha',
  number
>>;
export function resolveThresholds(overrides?: Partial<Thresholds>): Thresholds;

export type Summary = {n: number; p50: number | null; p95: number | null; max: number | null; total: number};
export type Status = 'good' | 'warn' | 'poor' | 'unknown' | 'na';
export type Severity = 'critical' | 'high' | 'medium' | 'low';
export type Confidence = 'high' | 'medium' | 'low';

export type Finding = {
  id: string;
  rank: number;
  rule: string;
  category: 'load' | 'responsiveness' | 'rendering' | 'smoothness' | 'memory' | 'network' | 'state' | 'coverage';
  screen: string | null;
  subject: string | null;
  title: string;
  severity: Severity;
  confidence: Confidence;
  /** Ordering tiebreaker within the same severity and confidence. Units differ by rule. */
  weight: number;
  occurrences: {affected: number; of: number} | null;
  /** Statements of measured fact. */
  evidence: string[];
  cause: {text: string; basis: 'measured' | 'inferred'} | null;
  recommendations: string[];
  validation: string;
  focus: {start: number; end: number; visit?: number} | null;
};

/** A load from tap or focus to ready, around the last request it waited for. The three add up to it. */
export type LoadPhases = {beforeRequest: number; request: number; afterRequest: number};

export type LoadMetric =
  | {status: 'measured' | 'estimated' | 'held'; warm: boolean; readyMs: number; tapToReadyMs: number | null; from: number; readyAt: number; fromTap: boolean; breakdown: {render: number | null; js: number; network: number; idle: number} | null; phases?: LoadPhases | null}
  | {status: 'unobserved' | 'unmarked'};

export type VisitMetrics = {
  index: number;
  screen: string;
  start: number;
  end: number;
  open: boolean;
  observed: boolean;
  durationMs: number;
  frameBudgetMs: number;
  load: LoadMetric;
  render: {commits: number; mounts: number; updates: number; totalMs: number | null; maxMs: number | null; overBudget: number};
  js: {gaps: number; worstGapMs: number | null; blockedMs: number; freezeMs: number; explainedMs: number};
  frames: {fps: number; droppedPct: number; worstMs: number | null; frames: number; dropped: number} | null;
  memory: {jsHeap: {growth: number | null; floor: number; peak: number} | null; process: {growth: number | null; floor: number; peak: number} | null};
  network: {count: number; failed: number; durations: number[]};
  [key: string]: unknown;
};

export type ScreenSummary = {
  screen: string;
  visits: number;
  observedVisits: number;
  load: {cold: Summary; warm: Summary; estimated: Summary; tapToReady: Summary; unmarked: number; unobserved: number};
  render: {total: Summary; slowest: Summary; commits: number; overBudget: number};
  js: {blocked: Summary; worstGap: Summary; freezes: number; freezeMs: number; explainedShare: number | null};
  frames: {fps: number; droppedPct: number; worstMs: number | null; frozenWindows: number} | null;
  memory: {heapGrowth: Summary; processGrowth: Summary};
  network: {count: number; failed: number; durations: Summary};
  status: Record<'load' | 'responsiveness' | 'rendering' | 'smoothness' | 'memory' | 'network', Status>;
  overall: Status;
  ledger: LedgerRow[];
  origins: Array<{name: string; path: string[]; hooks: string[]; commits: number; ms: number; components: number; wastedMs: number}>;
  /** Own render time and renders per visit. */
  heaviest: Array<{name: string; ms: number; count: number}>;
  responses: Array<{label: string; durations: number[]; worst: {at: number; delayMs: number; handlerMs: number; durationMs: number; visit: number}}>;
  experiments: Experiment[];
};

export type LedgerRow = {
  id: string;
  kind: 'memo' | 'stable-props' | 'stable-context' | 'function' | 'request';
  subject: string;
  /** How the saving was worked out: the render tree replayed with the fix, CPU samples, or request timings re-laid. */
  evidence: 'replayed' | 'sampled' | 'modelled';
  title: string;
  how: string;
  why: string;
  /** Upper bound per visit. Replayed rows assume the rows above them are done, so they add up. */
  savedPerVisitMs: number;
  /** The part of it that falls inside the screen's load with nothing else to wait for. */
  loadPerVisitMs: number;
  worstMs: number;
  source: Sources[string] | null;
  /** No source position was recorded, so this component may belong to a library. Such rows rank last. */
  ownerUnknown?: boolean;
};

export type Experiment = {
  id: string;
  screen: string;
  request: string;
  delayMs: number;
  verdict: 'blocks' | 'partly' | 'free' | 'unclear' | 'running' | 'untested';
  /** Median load shift with its 95% bootstrap interval. */
  shift: number | null;
  low: number | null;
  high: number | null;
  slackMs: number | null;
  /** Requests that also started later, so they wait for this one. */
  waiting: string[];
  samples: {control: number[]; delayed: number[]};
};

export type Report = {
  tool: {name: string; version: string};
  /** `recordings`: how many were joined into this one. */
  session: {label: string | null; recordings: number; device: Device | null; build: string; events: number; durationMs: number; lost: number; [key: string]: unknown};
  thresholds: Thresholds;
  refreshHz: number;
  refreshMeasured: boolean;
  health: {screens: Record<'good' | 'warn' | 'poor' | 'unknown', number>; findings: Record<Severity, number>};
  coverage: Array<{id: string; label: string; status: 'full' | 'partial' | 'none'; value: string; improve: string}>;
  screens: ScreenSummary[];
  components: Array<{id: string; screens: string[]; renders: number; mounts: number; p50: number | null; p95: number | null; max: number | null; totalMs: number; overBudget: number; [key: string]: unknown}>;
  renderCauses: Array<{component: string; screen: string; renders: number; avoidable: number; reasons: Record<'no-changes' | 'identity-only' | 'value', number>; keys: Record<string, {value: number; identity: number; function: number}>}>;
  endpoints: Array<{key: string; calls: number; p50: number | null; p95: number | null; max: number | null; totalMs: number; failed: number; durations: number[]; [key: string]: unknown}>;
  reducers: Array<{type: string; count: number; p50: number | null; max: number | null; totalMs: number; [key: string]: unknown}>;
  spans: Array<{name: string; count: number; p50: number | null; max: number | null; totalMs: number}>;
  findings: Finding[];
  visits: VisitMetrics[];
  experiments: Experiment[];
  startup: {bundleMs: number | null; totalMs: number} | null;
  sources: Sources;
  signals: Session['signals'];
  inspection: {ms: number; renderMs: number} | null;
  warnings: string[];
  limits: string[];
};

export type Verdict = 'regressed' | 'improved' | 'inconclusive' | 'insufficient' | 'unchanged';

export type Comparison = {
  before: {recordings: number; label: string | null; createdAt: string | null; device: Device | null; build: string};
  after: {recordings: number; label: string | null; createdAt: string | null; device: Device | null; build: string};
  comparable: string[];
  counts: Record<Verdict, number>;
  rows: Array<{
    scope: 'screen' | 'component' | 'endpoint';
    subject: string;
    metric: string;
    label: string;
    unit: 'ms' | '%' | 'bytes';
    nBefore: number;
    nAfter: number;
    p50Before: number | null;
    p50After: number | null;
    delta: number | null;
    relative: number | null;
    p: number | null;
    test: 'exact' | 'normal' | null;
    verdict: Verdict;
    /** The metric this row is a part of. Such rows explain it and are left out of `counts` and `passed`. */
    partOf?: string | null;
    samples: {before: number[]; after: number[]};
  }>;
  /** For fixes that left the list: the load time they were said to give back, and what the load actually gained. */
  predictions: Array<{screen: string; done: string[]; left: number; predictedMs: number; measuredMs: number}>;
  findings: {added: Finding[]; resolved: Finding[]; persisting: Array<Finding & {severityBefore: Severity; trend: number}>};
  passed: boolean;
};

export const TOOL: {name: string; version: string};
export function normalizeEvents(raw: unknown): {events: PerfEvent[]; rejected: number; legacyFrames: number};
export function normalizeSession(input: unknown): {session: Session; warnings: string[]};
/** Joins recordings of the same flow into one session. Throws when they come from different devices or builds. */
export function mergeSessions(inputs: unknown[], label?: string | null): {session: Session; warnings: string[]};
export function loadPhases(events: PerfEvent[], load: {from: number; readyAt: number}): LoadPhases | null;
export function analyzeSession(input: unknown, options?: {thresholds?: Partial<Thresholds>; now?: number; trusted?: boolean}): Report;
export function compareReports(before: Report, after: Report): Comparison;
export function reportToMarkdown(report: Report, options?: {maxFindings?: number}): string;
export function compareToMarkdown(comparison: Comparison, options?: {showUnchanged?: boolean}): string;
export function buildVisits(events: PerfEvent[], sessionEnd?: number | null): Array<{index: number; screen: string; start: number; end: number | null; open: boolean; observed: boolean; from: string; until: number}>;
export function visitEvents(events: PerfEvent[], visit: {screen: string; start: number; until: number}): PerfEvent[];
export function interval(event: PerfEvent): [number, number];
export function partition(events: PerfEvent[], start: number, end: number): {render: number; js: number; network: number; idle: number};
export function percentile(values: number[], p: number): number | null;
export function median(values: number[]): number | null;
export function summarize(values: number[], minP95?: number): Summary;
export function mannWhitney(a: number[], b: number[]): {u: number; p: number; method: 'exact' | 'normal'} | null;
export function fmtMs(value: number | null | undefined): string;
export function fmtBytes(value: number | null | undefined): string;
export function fmtPct(value: number | null | undefined, digits?: number): string;
export function endpoint(path: string): string;
export const SEVERITY_RANK: Record<Severity, number>;
export const CONFIDENCE_RANK: Record<Confidence, number>;
