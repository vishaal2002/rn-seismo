// Rolls per-visit metrics up to screens, components, endpoints and reducers,
// and grades each screen against the thresholds.
import {endpoint} from './format.js';
import {maxOf, percentile, sum, summarize} from './stats.js';
import {ofKind} from './visits.js';

export const STATUS_RANK = {poor: 0, warn: 1, good: 2, unknown: 3, na: 4};

function grade(value, good, poor) {
  if (value == null) return 'unknown';
  if (value <= good) return 'good';
  return value <= poor ? 'warn' : 'poor';
}

/** Good below the freeze threshold, attention up to the poor threshold. */
export function freezeGrade(worstGapMs, t) {
  if (worstGapMs < t.freezeMs) return 'good';
  return worstGapMs <= t.freezePoorMs ? 'warn' : 'poor';
}

/** p95 when there are enough samples, else the maximum: the "bad visit" figure. */
export const tail = (summary) => summary.p95 ?? summary.max;

function framesAcross(visits) {
  const withFrames = visits.map(v => v.frames).filter(Boolean);
  if (withFrames.length === 0) return null;
  const frames = sum(withFrames.map(f => f.frames));
  const dropped = sum(withFrames.map(f => f.dropped));
  const seconds = sum(withFrames.map(f => f.windowMs)) / 1000;
  return {
    visits: withFrames.length,
    fps: frames / seconds,
    droppedPct: frames + dropped > 0 ? (dropped / (frames + dropped)) * 100 : 0,
    worstMs: maxOf(withFrames.map(f => f.worstMs).filter(value => value != null)),
    frozenWindows: sum(withFrames.map(f => f.frozenWindows)),
  };
}

export function summarizeScreen(screen, visits, t) {
  const n = t.minSamplesP95;
  const measured = visits.filter(v => v.load.status === 'measured');
  const cold = measured.filter(v => !v.load.warm);
  const warm = measured.filter(v => v.load.warm);
  const estimated = visits.filter(v => v.load.status === 'estimated');
  const requests = visits.flatMap(v => v.network.durations);
  const failed = sum(visits.map(v => v.network.failed));
  const freezeMs = sum(visits.map(v => v.js.freezeMs));

  const load = {
    cold: summarize(cold.map(v => v.load.readyMs), n),
    warm: summarize(warm.map(v => v.load.readyMs), n),
    estimated: summarize(estimated.map(v => v.load.readyMs), n),
    tapToReady: summarize(cold.map(v => v.load.tapToReadyMs).filter(value => value != null), n),
    unmarked: visits.filter(v => v.load.status === 'unmarked').length,
    unobserved: visits.filter(v => v.load.status === 'unobserved').length,
  };
  const render = {
    total: summarize(visits.map(v => v.render.totalMs), n),
    slowest: summarize(visits.map(v => v.render.maxMs).filter(value => value != null), n),
    commits: sum(visits.map(v => v.render.commits)),
    overBudget: sum(visits.map(v => v.render.overBudget)),
  };
  const js = {
    blocked: summarize(visits.map(v => v.js.blockedMs), n),
    worstGap: summarize(visits.map(v => v.js.worstGapMs ?? 0), n),
    freezes: sum(visits.map(v => v.js.freezes.length)),
    freezeMs,
    explainedShare: freezeMs > 0 ? sum(visits.map(v => v.js.explainedMs)) / freezeMs : null,
  };
  const frames = framesAcross(visits);
  const heapGrowth = summarize(visits.map(v => v.memory.jsHeap?.growth).filter(value => value != null), n);
  const processGrowth = summarize(visits.map(v => v.memory.process?.growth).filter(value => value != null), n);
  const network = {count: requests.length, failed, durations: summarize(requests, n)};
  const budget = visits[0]?.frameBudgetMs ?? 1000 / 60;

  const loadValue = load.cold.p50 ?? load.estimated.p50;
  const mb = bytes => (bytes == null ? null : bytes / 1048576);
  let networkStatus = requests.length ? grade(network.durations.p50, t.requestGoodMs, t.requestPoorMs) : 'na';
  if (failed > 0 && networkStatus === 'good') networkStatus = 'warn';
  const status = {
    load: grade(loadValue, t.loadGoodMs, t.loadPoorMs),
    responsiveness: visits.length ? freezeGrade(tail(js.worstGap), t) : 'unknown',
    rendering: render.slowest.n ? grade(tail(render.slowest), budget, t.renderPoorMs) : 'na',
    smoothness: frames ? grade(frames.droppedPct, t.droppedWarnPct, t.droppedPoorPct) : 'unknown',
    memory: heapGrowth.n || processGrowth.n
      ? [grade(mb(heapGrowth.p50), t.heapGrowthWarnMB, t.heapGrowthPoorMB), grade(mb(processGrowth.p50), t.processGrowthWarnMB, t.processGrowthPoorMB)]
          .filter(value => value !== 'unknown')
          .sort((a, b) => STATUS_RANK[a] - STATUS_RANK[b])[0]
      : 'unknown',
    network: networkStatus,
  };
  const overall = Object.values(status).filter(value => value !== 'na').sort((a, b) => STATUS_RANK[a] - STATUS_RANK[b])[0] ?? 'unknown';

  return {
    screen,
    visits: visits.length,
    observedVisits: visits.filter(v => v.observed).length,
    timeOnScreenMs: sum(visits.map(v => v.durationMs)),
    load,
    render,
    js,
    frames,
    memory: {heapGrowth, processGrowth},
    network,
    status,
    overall,
    coverage: {
      ready: measured.length > 0,
      regions: visits.some(v => v.regions.length > 0),
      renderCauses: visits.some(v => v.renderCauses.length > 0),
      frames: Boolean(frames),
      heap: visits.some(v => v.memory.jsHeap),
    },
  };
}

export function summarizeComponents(visits, t) {
  const groups = new Map();
  const treeTotalByVisit = new Map(visits.map(v => [v.index, v.render.totalMs]));
  for (const visit of visits) {
    for (const region of visit.regions) {
      if (!groups.has(region.id)) {
        groups.set(region.id, {id: region.id, screens: new Set(), visits: 0, durations: [], mounts: 0, updates: 0, maxMountsPerVisit: 0, treeMs: 0, slowest: null});
      }
      const row = groups.get(region.id);
      row.screens.add(visit.screen);
      row.visits += 1;
      for (const duration of region.durations) row.durations.push(duration);
      row.mounts += region.mounts;
      row.updates += region.updates;
      row.maxMountsPerVisit = Math.max(row.maxMountsPerVisit, region.mounts);
      row.treeMs += treeTotalByVisit.get(visit.index) ?? 0;
      if (!row.slowest || region.slowest.actualDuration > row.slowest.actualDuration) row.slowest = {...region.slowest, visit: visit.index, screen: visit.screen};
    }
  }
  const budget = visits[0]?.frameBudgetMs ?? 1000 / 60;
  return [...groups.values()].map(row => {
    const stats = summarize(row.durations, t.minSamplesP95);
    return {
      id: row.id,
      screens: [...row.screens],
      visits: row.visits,
      renders: row.durations.length,
      mounts: row.mounts,
      updates: row.updates,
      maxMountsPerVisit: row.maxMountsPerVisit,
      p50: stats.p50,
      p95: stats.p95,
      max: stats.max,
      totalMs: stats.total,
      overBudget: row.durations.filter(value => value > budget).length,
      // Nested regions both count their shared time, so shares can sum past 100%.
      shareOfScreenRender: row.treeMs > 0 ? stats.total / row.treeMs : null,
      slowest: row.slowest,
    };
  }).sort((a, b) => b.totalMs - a.totalMs);
}

export function summarizeRenderCauses(visits) {
  const groups = new Map();
  for (const visit of visits) {
    for (const cause of visit.renderCauses) {
      const key = `${visit.screen}\u0000${cause.component}`;
      if (!groups.has(key)) groups.set(key, {component: cause.component, screen: visit.screen, renders: 0, avoidable: 0, reasons: {'no-changes': 0, 'identity-only': 0, value: 0}, keys: {}, visits: 0});
      const row = groups.get(key);
      row.visits += 1;
      row.renders += cause.renders;
      row.avoidable += cause.avoidable;
      for (const reason of Object.keys(row.reasons)) row.reasons[reason] += cause.reasons[reason];
      for (const [name, counts] of Object.entries(cause.keys)) {
        row.keys[name] ??= {value: 0, identity: 0, function: 0};
        for (const change of Object.keys(counts)) row.keys[name][change] += counts[change];
      }
    }
  }
  return [...groups.values()].sort((a, b) => b.avoidable - a.avoidable);
}

function mostCommon(values) {
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

export function summarizeEndpoints(events, t) {
  const groups = new Map();
  for (const request of ofKind(events, 'request')) {
    const key = `${request.method} ${endpoint(request.path)}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(request);
  }
  return [...groups].map(([key, group]) => {
    const stats = summarize(group.map(r => r.durationMs), t.minSamplesP95);
    return {
      key,
      calls: group.length,
      p50: stats.p50,
      p95: stats.p95,
      max: stats.max,
      totalMs: stats.total,
      failed: group.filter(r => r.status == null || r.status >= 400).length,
      statuses: [...new Set(group.map(r => r.status ?? 'none'))],
      screens: [...new Set(group.map(r => r.screen))],
      screen: mostCommon(group.map(r => r.screen)),
      slowest: group.reduce((top, r) => (!top || r.durationMs > top.durationMs ? r : top), null),
      durations: group.map(r => r.durationMs),
    };
  }).sort((a, b) => b.totalMs - a.totalMs);
}

export function summarizeReducers(events) {
  const groups = new Map();
  for (const dispatch of ofKind(events, 'dispatch')) {
    if (!groups.has(dispatch.type)) groups.set(dispatch.type, []);
    groups.get(dispatch.type).push(dispatch);
  }
  return [...groups].map(([type, group]) => {
    const durations = group.map(d => d.durationMs);
    return {
      type,
      count: group.length,
      p50: percentile(durations, 50),
      max: maxOf(durations),
      totalMs: sum(durations),
      screen: mostCommon(group.map(d => d.screen)),
      slowest: group.reduce((top, d) => (!top || d.durationMs > top.durationMs ? d : top), null),
    };
  }).sort((a, b) => b.totalMs - a.totalMs);
}

export function summarizeSpans(events) {
  const groups = new Map();
  for (const span of ofKind(events, 'span')) {
    if (!groups.has(span.name)) groups.set(span.name, []);
    groups.get(span.name).push(span.durationMs);
  }
  return [...groups].map(([name, durations]) => {return {name, count: durations.length, p50: percentile(durations, 50), max: maxOf(durations), totalMs: sum(durations)}})
    .sort((a, b) => b.totalMs - a.totalMs);
}

/** What the recording could and could not see, so a clean report is not mistaken for a clean app. */
export function coverage(session, screens, visits) {
  const rows = [];
  const share = (count, total) => (total ? count / total : null);
  const level = value => (value == null ? 'none' : value >= 0.999 ? 'full' : value > 0 ? 'partial' : 'none');
  const loadScreens = screens.filter(s => s.observedVisits > 0 || s.coverage.ready);
  const ready = share(loadScreens.filter(s => s.coverage.ready).length, loadScreens.length);
  rows.push({
    id: 'ready', label: 'Screen load markers', status: level(ready),
    value: loadScreens.length ? `${loadScreens.filter(s => s.coverage.ready).length} of ${loadScreens.length} screens` : 'No screen opened while recording',
    improve: 'Call useScreenReady(screenName, isLoaded) in each screen so load time is measured instead of estimated.',
  });
  const named = session.signals?.commits === true;
  rows.push({
    id: 'commits', label: 'Component timings and render reasons', status: named ? 'full' : 'none',
    value: named ? 'Read from every React commit' : 'Not available',
    improve: 'Run a development build with <Seismo> mounted. React keeps per-component timings only there.',
  });
  const cpu = session.signals?.cpu === true;
  const freezeMs = sum(visits.map(v => v.js.freezeMs));
  const explained = share(sum(visits.map(v => v.js.explainedMs)), freezeMs);
  rows.push({
    id: 'attribution', label: 'Freeze attribution', status: cpu && (!freezeMs || explained >= 0.9) ? 'full' : freezeMs ? level(explained ?? 0) : 'partial',
    value: freezeMs ? `${Math.round((explained ?? 0) * 100)}% of frozen time accounted for${cpu ? ', functions sampled' : ', no CPU samples'}` : 'No freezes to attribute',
    improve: 'Keep Metro running while you record a Hermes build, so freezes are sampled by function name.',
  });
  const inputs = session.signals?.inputs === true;
  rows.push({
    id: 'inputs', label: 'Tap and typing response', status: inputs ? 'full' : 'none',
    value: inputs ? 'Timed by React Native' : 'Not available',
    improve: 'Needs React Native 0.83 or newer (stable Event Timing).',
  });
  const frames = session.events.some(e => e.kind === 'frames');
  rows.push({
    id: 'frames', label: 'Native frame timing', status: frames ? 'full' : 'none',
    value: frames ? 'UI-thread frames measured' : 'Not measured',
    improve: 'Rebuild the app with the native probe linked (pod install on iOS).',
  });
  const heap = session.events.some(e => e.kind === 'memory' && e.scope === 'js-heap');
  const processMem = session.events.some(e => e.kind === 'memory' && e.scope === 'process');
  rows.push({
    id: 'memory', label: 'Memory', status: heap && processMem ? 'full' : heap || processMem ? 'partial' : 'none',
    value: [heap ? 'JS heap' : null, processMem ? 'process' : null].filter(Boolean).join(' + ') || 'Not measured',
    improve: 'JS heap needs Hermes; process memory needs the native probe.',
  });
  rows.push({
    id: 'network', label: 'Network', status: session.events.some(e => e.kind === 'request') ? 'full' : 'none',
    value: `${session.events.filter(e => e.kind === 'request').length} requests`,
    improve: 'Requests made through fetch, XMLHttpRequest and axios are recorded. Native networking libraries are not visible.',
  });
  return rows;
}
