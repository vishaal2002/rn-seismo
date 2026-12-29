// Session format and event validation. Anything that reaches the analysis
// engine has passed through normalizeSession or normalizeEvents first, so the
// rest of core can trust field types.

export const SESSION_FORMAT = 'rnspa-session';
export const SESSION_VERSION = 1;

/** Profiler id the SDK uses for the whole navigation tree. */
export const SCREEN_TREE_ID = 'screen-tree';

const MAX_TEXT = 200;
const PHASES = new Set(['mount', 'update', 'nested-update']);
const CHANGES = new Set(['value', 'identity', 'function']);
const REASONS = new Set(['no-changes', 'identity-only', 'value']);
const SCOPES = new Set(['js-heap', 'process']);

const TREE_REASONS = new Set(['mount', 'state', 'context', 'unstable-context', 'props', 'unstable', 'parent']);
const MAX_TREE_NODES = 2000;

const isNum = value => typeof value === 'number' && Number.isFinite(value);
const numOrNull = value => (isNum(value) ? value : null);
const text = (value, fallback = '') => (typeof value === 'string' ? value.slice(0, MAX_TEXT) : fallback);

const positive = value => isNum(value) && value >= 0;

/** A node must come after its parent, so later code can walk the array once. */
function treeNodes(raw) {
  if (!Array.isArray(raw) || raw.length > MAX_TREE_NODES) return null;
  const nodes = [];
  for (const [index, node] of raw.entries()) {
    if (!node || !TREE_REASONS.has(node.reason) || !positive(node.ms) || !Number.isInteger(node.parent) || node.parent < -1 || node.parent >= index) return null;
    nodes.push({
      name: text(node.name, 'Anonymous'), parent: node.parent, reason: node.reason,
      count: positive(node.count) ? node.count : 1, ms: node.ms, maxMs: positive(node.maxMs) ? node.maxMs : node.ms,
      changed: Array.isArray(node.changed) ? node.changed.filter(row => row && CHANGES.has(row.change)).map(row => {return {key: text(row.key), change: row.change}}) : [],
      memo: node.memo === true, alone: node.alone === true, compiled: node.compiled === true,
    });
  }
  return nodes;
}

function cpuRows(raw) {
  return (Array.isArray(raw) ? raw : []).filter(row => row && positive(row.selfMs) && positive(row.totalMs)).map(row => {return {
    name: text(row.name, '(anonymous)'), file: text(row.file) || null, line: numOrNull(row.line),
    selfMs: row.selfMs, totalMs: row.totalMs, renderMs: positive(row.renderMs) ? row.renderMs : 0, library: row.library === true,
  }});
}

/**
 * Each validator returns a clean copy of the event or null. Required numbers
 * must be finite; durations must not be negative.
 */
const VALIDATORS = {
  navigation: e => {return {kind: 'navigation', at: e.at, screen: e.screen, from: text(e.from, 'unknown')}},
  touch: e => {return {kind: 'touch', at: e.at, screen: e.screen, x: numOrNull(e.x), y: numOrNull(e.y)}},
  interaction: e => {return {kind: 'interaction', at: e.at, screen: e.screen, name: text(e.name, 'interaction')}},
  ready: e => (isNum(e.sinceFocusMs) && e.sinceFocusMs >= 0
    ? {kind: 'ready', at: e.at, screen: e.screen, sinceFocusMs: e.sinceFocusMs, warm: e.warm === true}
    : null),
  commit: e => (isNum(e.actualDuration) && e.actualDuration >= 0 && isNum(e.baseDuration) && PHASES.has(e.phase)
    ? {
        kind: 'commit', at: e.at, screen: e.screen, id: text(e.id, 'unknown'), phase: e.phase,
        actualDuration: e.actualDuration, baseDuration: e.baseDuration, startTime: numOrNull(e.startTime),
      }
    : null),
  'render-cause': e => (REASONS.has(e.reason) && Array.isArray(e.changed)
    ? {
        kind: 'render-cause', at: e.at, screen: e.screen, component: text(e.component, 'unknown'), reason: e.reason,
        changed: e.changed
          .filter(row => row && typeof row.key === 'string' && CHANGES.has(row.change))
          .slice(0, 50)
          .map(row => {return {key: text(row.key), change: row.change}}),
      }
    : null),
  dispatch: e => (isNum(e.durationMs) && e.durationMs >= 0
    ? {kind: 'dispatch', at: e.at, screen: e.screen, type: text(e.type, 'unknown'), durationMs: e.durationMs}
    : null),
  request: e => (isNum(e.durationMs) && e.durationMs >= 0
    ? {
        kind: 'request', at: e.at, screen: e.screen, method: text(e.method, 'GET').toUpperCase(),
        path: text(e.path, 'unknown url'), durationMs: e.durationMs, status: numOrNull(e.status), plain: e.plain === true,
      }
    : null),
  'js-gap': e => (isNum(e.gapMs) && e.gapMs >= 0 ? {kind: 'js-gap', at: e.at, screen: e.screen, gapMs: e.gapMs} : null),
  span: e => (isNum(e.durationMs) && e.durationMs >= 0
    ? {kind: 'span', at: e.at, screen: e.screen, name: text(e.name, 'span'), durationMs: e.durationMs}
    : null),
  memory: e => (SCOPES.has(e.scope) && isNum(e.bytes) && e.bytes >= 0
    ? {kind: 'memory', at: e.at, screen: e.screen, scope: e.scope, bytes: e.bytes, source: text(e.source)}
    : null),
  frames: e => (isNum(e.windowMs) && e.windowMs > 0 && isNum(e.frames) && e.frames >= 0 && isNum(e.dropped) && e.dropped >= 0
    ? {
        kind: 'frames', at: e.at, screen: e.screen, windowMs: e.windowMs, frames: e.frames, dropped: e.dropped,
        slow: numOrNull(e.slow), worstMs: numOrNull(e.worstMs), refreshHz: isNum(e.refreshHz) && e.refreshHz > 0 ? e.refreshHz : null,
      }
    : null),
  tree: e => {
    const nodes = treeNodes(e.nodes);
    if (!nodes || !positive(e.durationMs)) return null;
    return {
      kind: 'tree', at: e.at, screen: e.screen, durationMs: e.durationMs, mount: e.mount === true, nodes,
      origins: (Array.isArray(e.origins) ? e.origins : []).map(row => {return {
        name: text(row?.name, 'Anonymous'),
        path: (Array.isArray(row?.path) ? row.path : []).map(part => text(part)),
        hooks: (Array.isArray(row?.hooks) ? row.hooks : []).map(hook => text(hook)),
        count: positive(row?.count) ? row.count : 1,
      }}),
      folded: positive(e.folded) ? e.folded : 0, inspectMs: positive(e.inspectMs) ? e.inspectMs : 0,
    };
  },
  input: e => (positive(e.durationMs) && positive(e.delayMs) && positive(e.handlerMs)
    ? {kind: 'input', at: e.at, screen: e.screen, name: text(e.name, 'input'), target: text(e.target) || null, delayMs: e.delayMs, handlerMs: e.handlerMs, durationMs: e.durationMs}
    : null),
  startup: e => (positive(e.totalMs) ? {kind: 'startup', at: e.at, screen: e.screen, bundleMs: positive(e.bundleMs) ? e.bundleMs : null, totalMs: e.totalMs} : null),
  trial: e => ((e.arm === 'control' || e.arm === 'delayed') && positive(e.delayMs)
    ? {kind: 'trial', at: e.at, screen: e.screen, experiment: text(e.experiment), arm: e.arm, request: text(e.request) || null, delayMs: e.delayMs, index: numOrNull(e.index) ?? 0, of: numOrNull(e.of) ?? 0}
    : null),
  // Written by the dev server from a Hermes CPU profile: the functions running during one freeze.
  cpu: e => (positive(e.durationMs) && Array.isArray(e.functions)
    ? {
        kind: 'cpu', at: e.at, screen: e.screen, durationMs: e.durationMs, sampledMs: positive(e.sampledMs) ? e.sampledMs : 0,
        renderMs: positive(e.renderMs) ? e.renderMs : 0, devMs: positive(e.devMs) ? e.devMs : 0,
        functions: cpuRows(e.functions), path: cpuRows(e.path),
      }
    : null),
  native: e => (isNum(e.value)
    ? {kind: 'native', at: e.at, screen: e.screen, probeId: text(e.probeId), name: text(e.name), unit: text(e.unit), value: e.value}
    : null),
};

export const EVENT_KINDS = Object.keys(VALIDATORS);

// Legacy collectors (the in-repo predecessor of this tool) sampled native frames
// every 2 s and sent each figure as its own 'native' event.
const LEGACY_FRAME_WINDOW_MS = 2000;
const LEGACY_FRAME_NAMES = new Set(['UI frame rate', 'Dropped frames', 'Worst frame', 'Display refresh', 'Slow frames']);

/** Converts predecessor event shapes to v1 shapes. Unknown events pass through untouched. */
function upgradeLegacy(events) {
  const out = [];
  const frameGroups = new Map();
  for (const event of events) {
    if (event?.kind === 'memory' && isNum(event.heapBytes) && event.scope == null) {
      out.push({kind: 'memory', at: event.at, screen: event.screen, scope: 'js-heap', bytes: event.heapBytes, source: event.source});
    } else if (event?.kind === 'native' && typeof event.name === 'string' && event.name.startsWith('Process memory')) {
      out.push({kind: 'memory', at: event.at, screen: event.screen, scope: 'process', bytes: event.value * 1024 * 1024, source: event.probeId});
    } else if (event?.kind === 'native' && LEGACY_FRAME_NAMES.has(event.name)) {
      const key = `${event.probeId}@${event.at}`;
      if (!frameGroups.has(key)) {
        const group = {at: event.at, screen: event.screen, values: {}};
        frameGroups.set(key, group);
        out.push(group);
      }
      frameGroups.get(key).values[event.name] = event.value;
    } else {
      out.push(event);
    }
  }
  return out.map(item => {
    if (!item?.values) return item;
    const values = item.values;
    if (!isNum(values['UI frame rate'])) return null;
    return {
      kind: 'frames', at: item.at, screen: item.screen, windowMs: LEGACY_FRAME_WINDOW_MS,
      frames: (values['UI frame rate'] * LEGACY_FRAME_WINDOW_MS) / 1000,
      dropped: values['Dropped frames'] ?? 0, slow: values['Slow frames'] ?? null,
      worstMs: values['Worst frame'] ?? null, refreshHz: values['Display refresh'] ?? null, legacyWindow: true,
    };
  });
}

/**
 * Validates and upgrades raw events. Returns clean events sorted by time and
 * the number dropped as invalid, so callers can report it instead of hiding it.
 */
export function normalizeEvents(raw) {
  const input = Array.isArray(raw) ? raw : [];
  let legacyFrames = 0;
  const events = [];
  let rejected = 0;
  for (const event of upgradeLegacy(input)) {
    const validate = event && VALIDATORS[event.kind];
    const ok = validate && isNum(event.at) && typeof event.screen === 'string' ? validate(event) : null;
    if (ok) {
      ok.screen = ok.screen.slice(0, MAX_TEXT) || 'unknown';
      events.push(ok);
      if (event.legacyWindow) legacyFrames += 1;
    } else {
      rejected += 1;
    }
  }
  events.sort((a, b) => a.at - b.at);
  return {events, rejected, legacyFrames};
}

const place = row => (row && typeof row.file === 'string' ? {file: text(row.file), line: numOrNull(row.line), column: numOrNull(row.column)} : null);

/** Component name to where it is defined and used, resolved by the dev server through Metro. */
function normalizeSources(raw) {
  const sources = {};
  for (const [name, row] of Object.entries(raw && typeof raw === 'object' ? raw : {})) {
    sources[text(name)] = {defined: place(row?.defined), used: place(row?.used), library: row?.library === true};
  }
  return sources;
}

function isLegacyExport(input) {
  return input && typeof input === 'object' && 'runId' in input && 'meta' in input && Array.isArray(input.events);
}

/**
 * Accepts a v1 session or a predecessor dashboard export and returns a v1
 * session plus human-readable warnings about anything dropped or assumed.
 */
export function normalizeSession(input) {
  if (!input || typeof input !== 'object') throw new Error('Session must be a JSON object.');
  const warnings = [];
  let base;
  if (input.format === SESSION_FORMAT) {
    if (input.version !== SESSION_VERSION) {
      throw new Error(`Unsupported session version ${input.version}. This build reads version ${SESSION_VERSION}.`);
    }
    base = input;
  } else if (isLegacyExport(input)) {
    const meta = input.meta ?? {};
    base = {
      createdAt: meta.receivedAt ? new Date(meta.receivedAt).toISOString() : null,
      device: meta.device ?? null,
      clock: meta.clock,
      memoryStatus: meta.memory ?? null,
      probes: meta.probes ?? [],
      lost: input.lost,
      overheadMs: input.linkCosts,
      events: input.events,
    };
    warnings.push('Imported from the predecessor dashboard export format.');
  } else {
    throw new Error(`Not a session file: expected "format": "${SESSION_FORMAT}".`);
  }

  const {events, rejected, legacyFrames} = normalizeEvents(base.events);
  if (rejected > 0) warnings.push(`${rejected} malformed events were skipped.`);
  if (legacyFrames > 0) warnings.push('Frame windows from the legacy format are assumed to be 2 s long.');
  const lost = isNum(base.lost) && base.lost > 0 ? base.lost : 0;
  if (lost > 0) warnings.push(`${lost} events were overwritten on the device before upload. Totals can miss work.`);

  return {
    session: {
      format: SESSION_FORMAT,
      version: SESSION_VERSION,
      label: text(base.label) || null,
      recordings: Number.isInteger(base.recordings) && base.recordings > 0 ? base.recordings : 1,
      createdAt: typeof base.createdAt === 'string' ? base.createdAt : null,
      app: base.app && typeof base.app === 'object' ? {name: text(base.app.name), version: text(base.app.version)} : null,
      device: base.device && typeof base.device === 'object'
        ? {
            platform: text(base.device.platform, 'unknown'), osVersion: text(String(base.device.osVersion ?? '')),
            model: text(base.device.model, 'unknown'), emulator: base.device.emulator === true,
          }
        : null,
      build: text(base.build) || 'debug',
      clock: base.clock === 'Date.now' ? 'Date.now' : 'performance.now',
      memoryStatus: base.memoryStatus ?? null,
      probes: Array.isArray(base.probes) ? base.probes : [],
      signals: {commits: base.signals?.commits === true, inputs: base.signals?.inputs === true, cpu: base.signals?.cpu === true},
      sources: normalizeSources(base.sources),
      lost,
      overheadMs: Array.isArray(base.overheadMs) ? base.overheadMs.filter(isNum) : [],
      events,
    },
    warnings,
  };
}
