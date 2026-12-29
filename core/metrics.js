// Per-visit measurements. Everything here is derived arithmetic on recorded
// events; nothing is inferred. Inference lives in findings.js.
import {leadCall, placeLabel} from './ledger.js';
import {SCREEN_TREE_ID} from './schema.js';
import {maxOf, median, minOf, sum} from './stats.js';
import {
  interval, loadPhases, ofKind, overlapMs, partition, regionCommits, treeCommits, unionLength, visitEvents,
} from './visits.js';

export const DEFAULT_REFRESH_HZ = 60;

export function refreshRateOf(events) {
  const frames = ofKind(events, 'frames').filter(event => event.refreshHz != null);
  return frames.length ? frames[frames.length - 1].refreshHz : null;
}

function mergeIntervals(intervals) {
  const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const [start, end] of sorted) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

/**
 * Load time. Measured when the screen called useScreenReady; otherwise
 * estimated as the end of the first burst of renders and requests followed by
 * `settleQuietMs` with nothing in flight, before the user's next tap.
 */
function loadMetric(visit, events, all, t) {
  const ready = events.find(event => event.kind === 'ready');
  const tap = visit.observed
    ? ofKind(all, 'touch').filter(touch => touch.at <= visit.start && visit.start - touch.at <= t.tapWindowMs).pop()
    : undefined;
  const from = tap ? tap.at : visit.start;

  // The screen was already open when recording started: its load was not seen, even if it reports ready later.
  if (!visit.observed) return {status: 'unobserved'};
  if (ready) {
    return {
      status: 'measured',
      warm: ready.warm,
      // From the visit start, which includes the screen's own mount render (see attributeTransitions).
      readyMs: Math.max(ready.sinceFocusMs, ready.at - visit.start),
      tapToReadyMs: tap ? ready.at - tap.at : null,
      from,
      readyAt: ready.at,
      fromTap: Boolean(tap),
      breakdown: partition(all, from, ready.at),
      phases: loadPhases(all, {from, readyAt: ready.at}),
    };
  }

  const nextTap = ofKind(events, 'touch').find(touch => touch.at > visit.start)?.at ?? Infinity;
  const boundary = Math.min(nextTap, visit.end ?? Infinity);
  const busy = mergeIntervals(
    [...treeCommits(events), ...ofKind(events, 'request')]
      .map(interval)
      .filter(([start]) => start >= from && start < boundary),
  );
  for (let index = 0; index < busy.length; index += 1) {
    const quietUntil = busy[index + 1]?.[0] ?? boundary;
    if (quietUntil - busy[index][1] >= t.settleQuietMs) {
      const readyAt = busy[index][1];
      return {
        status: 'estimated',
        warm: false,
        readyMs: readyAt - visit.start,
        tapToReadyMs: tap ? readyAt - tap.at : null,
        from,
        readyAt,
        fromTap: Boolean(tap),
        breakdown: partition(all, from, readyAt),
      };
    }
  }
  return {status: 'unmarked'};
}

function workLabel(event) {
  if (event.kind === 'commit') return event.id === SCREEN_TREE_ID ? 'React render' : event.id;
  if (event.kind === 'dispatch') return `reducer ${event.type}`;
  return `trace ${event.name}`;
}

/** What instrumented work overlapped a freeze, and how much of it that explains. */
function attributeGap(gap, windowed, profiles) {
  const span = interval(gap);
  const cpu = profiles.find(profile => Math.abs(profile.at - gap.at) < 1) ?? null;
  const work = windowed.filter(other => (other.kind === 'commit' && other.id === SCREEN_TREE_ID) || other.kind === 'dispatch' || other.kind === 'span');
  const contributors = work
    .map(other => {return {label: workLabel(other), kind: other.kind, ms: overlapMs(span, interval(other)), at: other.at}})
    .filter(row => row.ms > 0)
    .sort((a, b) => b.ms - a.ms);
  const call = leadCall(cpu?.path);
  if (call) {
    contributors.push({label: [call.name, placeLabel(call)].filter(Boolean).join(' at '), kind: 'function', ms: call.totalMs, at: gap.at});
    contributors.sort((a, b) => b.ms - a.ms);
  }
  const regions = regionCommits(windowed)
    .filter(region => overlapMs(span, interval(region)) > 0)
    .sort((a, b) => b.actualDuration - a.actualDuration)
    .map(region => {return {id: region.id, actualDuration: region.actualDuration}});
  const timedMs = unionLength(work.map(interval), span[0], span[1]);
  // Sampled time outside rendering is time the timers above did not see, unless it was inside a span or reducer.
  const explainedMs = cpu ? Math.min(gap.gapMs, Math.max(timedMs, cpu.renderMs + (cpu.path[0]?.totalMs ?? 0))) : timedMs;
  return {at: gap.at, gapMs: gap.gapMs, explainedMs, cpu, contributors: contributors.slice(0, 5), regions: regions.slice(0, 3)};
}

function memorySeries(samples, t) {
  if (samples.length === 0) return null;
  const values = samples.map(sample => sample.bytes);
  const result = {samples: samples.length, last: values[values.length - 1], peak: maxOf(values), floor: minOf(values), growth: null, elapsedMs: samples[samples.length - 1].at - samples[0].at};
  // Compare GC floors, not first and last points: a heap sampled mid-sawtooth swings by megabytes.
  if (samples.length >= 2 && result.elapsedMs >= t.memoryMinWindowMs) {
    const k = Math.min(3, Math.floor(samples.length / 2));
    result.growth = minOf(values.slice(-k)) - minOf(values.slice(0, k));
  }
  return result;
}

function framesMetric(windows, t) {
  if (windows.length === 0) return null;
  const frames = sum(windows.map(w => w.frames));
  const dropped = sum(windows.map(w => w.dropped));
  const windowMs = sum(windows.map(w => w.windowMs));
  const slowKnown = windows.filter(w => w.slow != null);
  const worst = maxOf(windows.map(w => w.worstMs).filter(value => value != null));
  return {
    windows: windows.length,
    windowMs,
    frames,
    dropped,
    slow: slowKnown.length ? sum(slowKnown.map(w => w.slow)) : null,
    fps: frames / (windowMs / 1000),
    droppedPct: frames + dropped > 0 ? (dropped / (frames + dropped)) * 100 : 0,
    worstMs: worst,
    frozenWindows: windows.filter(w => w.worstMs != null && w.worstMs >= t.frozenFrameMs).length,
  };
}

/**
 * Longest chain of requests where each starts within `gapMs` after an earlier
 * one ended. Other requests running alongside do not break the chain.
 */
function longestWaterfall(requests, from, to, t) {
  const sorted = requests
    .map(request => {return {request, span: interval(request)}})
    .filter(({span}) => span[0] >= from && span[0] <= to)
    .sort((a, b) => a.span[0] - b.span[0]);
  const length = sorted.map(() => 1);
  const previous = sorted.map(() => -1);
  for (let i = 0; i < sorted.length; i += 1) {
    for (let j = 0; j < i; j += 1) {
      const gap = sorted[i].span[0] - sorted[j].span[1];
      if (gap >= 0 && gap <= t.waterfallGapMs && length[j] + 1 > length[i]) {
        length[i] = length[j] + 1;
        previous[i] = j;
      }
    }
  }
  let last = -1;
  for (let i = 0; i < sorted.length; i += 1) if (last === -1 || length[i] > length[last]) last = i;
  if (last === -1 || length[last] < t.waterfallMinCalls) return null;
  const best = [];
  for (let i = last; i !== -1; i = previous[i]) best.unshift(sorted[i]);
  const durations = best.map(item => item.request.durationMs);
  return {
    calls: best.length,
    elapsedMs: best[best.length - 1].span[1] - best[0].span[0],
    longestMs: maxOf(durations),
    paths: best.map(item => `${item.request.method} ${item.request.path}`),
    start: best[0].span[0],
    end: best[best.length - 1].span[1],
  };
}

function storms(dispatches, t) {
  const times = dispatches.map(dispatch => dispatch.at).sort((a, b) => a - b);
  let count = 0;
  let largest = 0;
  let index = 0;
  while (index < times.length) {
    let end = index;
    while (end + 1 < times.length && times[end + 1] - times[index] <= t.stormWindowMs) end += 1;
    const size = end - index + 1;
    if (size >= t.stormDispatches) {
      count += 1;
      largest = Math.max(largest, size);
      index = end + 1;
    } else {
      index += 1;
    }
  }
  return {count, largest};
}

function groupCommits(commits) {
  const groups = new Map();
  for (const commit of commits) {
    if (!groups.has(commit.id)) groups.set(commit.id, {id: commit.id, durations: [], mounts: 0, updates: 0, slowest: null});
    const row = groups.get(commit.id);
    row.durations.push(commit.actualDuration);
    if (commit.phase === 'mount') row.mounts += 1;
    else row.updates += 1;
    if (!row.slowest || commit.actualDuration > row.slowest.actualDuration) row.slowest = {at: commit.at, actualDuration: commit.actualDuration, phase: commit.phase};
  }
  return [...groups.values()];
}

function renderCauses(causes) {
  const groups = new Map();
  for (const cause of causes) {
    if (!groups.has(cause.component)) groups.set(cause.component, {component: cause.component, renders: 0, avoidable: 0, reasons: {'no-changes': 0, 'identity-only': 0, value: 0}, keys: {}});
    const row = groups.get(cause.component);
    row.renders += 1;
    row.reasons[cause.reason] += 1;
    if (cause.reason !== 'value') row.avoidable += 1;
    for (const {key, change} of cause.changed) {
      row.keys[key] ??= {value: 0, identity: 0, function: 0};
      row.keys[key][change] += 1;
    }
  }
  return [...groups.values()];
}

/** All measurements for one visit. `all` is the whole session, used for cross-screen overlap. */
export function visitMetrics(visit, all, t, refreshHz) {
  const events = visitEvents(all, visit);
  const end = visit.end ?? maxOf([visit.start, ...events.map(event => interval(event)[1])]);
  const windowed = all.filter(event => {
    const [start, stop] = interval(event);
    return stop >= visit.start && start <= end;
  });
  const budget = 1000 / refreshHz;

  const tree = treeCommits(events);
  // Release builds report no renders at all. Then a visit without any was not measured, rather than free.
  const rendersMeasured = treeCommits(all).length > 0;
  const gaps = ofKind(events, 'js-gap').filter(gap => gap.gapMs >= t.pauseMs);
  const profiles = ofKind(windowed, 'cpu');
  const requests = ofKind(events, 'request');
  const dispatches = ofKind(events, 'dispatch');
  const touches = ofKind(events, 'touch').length;
  const interactions = ofKind(events, 'interaction').length;
  const load = loadMetric(visit, events, all, t);
  const freezes = gaps.filter(gap => gap.gapMs >= t.freezeMs).sort((a, b) => b.gapMs - a.gapMs);
  const blockedMs = sum(gaps.map(gap => Math.max(0, gap.gapMs - budget)));
  const attributed = freezes.map(gap => attributeGap(gap, windowed, profiles));
  const durations = requests.map(request => request.durationMs);
  const duplicates = new Map();
  for (const request of requests) {
    const key = `${request.method} ${request.path}`;
    duplicates.set(key, (duplicates.get(key) ?? 0) + 1);
  }
  const loadWindow = load.readyAt != null ? [load.from, load.readyAt] : [visit.start, end];
  const slowestCommit = tree.reduce((top, commit) => (!top || commit.actualDuration > top.actualDuration ? commit : top), null);

  return {
    index: visit.index,
    screen: visit.screen,
    start: visit.start,
    end,
    open: visit.open,
    observed: visit.observed,
    durationMs: end - visit.start,
    frameBudgetMs: budget,
    load,
    render: {
      commits: tree.length,
      mounts: tree.filter(commit => commit.phase === 'mount').length,
      updates: tree.filter(commit => commit.phase !== 'mount').length,
      totalMs: rendersMeasured ? sum(tree.map(commit => commit.actualDuration)) : null,
      maxMs: slowestCommit?.actualDuration ?? null,
      overBudget: tree.filter(commit => commit.actualDuration > budget).length,
      slowest: slowestCommit ? {at: slowestCommit.at, actualDuration: slowestCommit.actualDuration, baseDuration: slowestCommit.baseDuration, phase: slowestCommit.phase} : null,
      slowestRegions: slowestCommit
        ? regionCommits(windowed)
            .filter(region => Math.abs(region.at - slowestCommit.at) < 1)
            .sort((a, b) => b.actualDuration - a.actualDuration)
            .slice(0, 3)
            .map(region => {return {id: region.id, actualDuration: region.actualDuration}})
        : [],
    },
    regions: groupCommits(regionCommits(events)),
    treeGroup: groupCommits(tree)[0] ?? null,
    js: {
      gaps: gaps.length,
      worstGapMs: maxOf(gaps.map(gap => gap.gapMs)),
      blockedMs,
      freezes: attributed,
      freezeMs: sum(freezes.map(gap => gap.gapMs)),
      explainedMs: sum(attributed.map(row => row.explainedMs)),
    },
    frames: framesMetric(ofKind(events, 'frames'), t),
    memory: {
      jsHeap: memorySeries(ofKind(events, 'memory').filter(sample => sample.scope === 'js-heap'), t),
      process: memorySeries(ofKind(events, 'memory').filter(sample => sample.scope === 'process'), t),
    },
    network: {
      count: requests.length,
      failed: requests.filter(request => request.status == null || request.status >= 400).length,
      durations,
      p50: median(durations),
      maxMs: maxOf(durations),
      totalMs: sum(durations),
      duplicates: [...duplicates].filter(([, count]) => count >= 2).map(([key, count]) => {return {key, count}}).sort((a, b) => b.count - a.count),
      waterfall: longestWaterfall(requests, loadWindow[0], loadWindow[1], t),
    },
    state: {
      dispatches: dispatches.length,
      totalMs: sum(dispatches.map(dispatch => dispatch.durationMs)),
      slowest: dispatches.reduce((top, d) => (!top || d.durationMs > top.durationMs ? d : top), null),
      slowCount: dispatches.filter(dispatch => dispatch.durationMs > t.reducerSlowMs).length,
      storms: storms(dispatches, t),
    },
    renderCauses: renderCauses(ofKind(events, 'render-cause')),
    inputs: {touches, interactions, requests: requests.length, dispatches: dispatches.length},
    spans: ofKind(events, 'span').length,
    until: visit.until,
    from: visit.from,
    trees: ofKind(events, 'tree'),
    profiles: ofKind(events, 'cpu'),
    requests,
    gaps,
    responses: ofKind(events, 'input'),
    ready: events.find(event => event.kind === 'ready') ?? null,
  };
}
