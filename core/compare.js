// Before/after comparison of two analyzed sessions. A change is called a
// regression or improvement only when it is both material (absolute and
// relative floors) and statistically significant (Mann-Whitney U, two-sided).
import {SEVERITY_RANK} from './findings.js';
import {mannWhitney, median} from './stats.js';

const MB = 1024 * 1024;

const phase = (visit, name) => (visit.load.status === 'measured' && !visit.load.warm ? visit.load.phases?.[name] ?? null : null);

// value(visit) returns a number or null; floor is the smallest change that matters.
// `partOf` rows explain another row. They are shown, but neither counted nor able to fail a comparison:
// one slow day at the server should not do that twice.
const SCREEN_METRICS = [
  {id: 'coldLoad', label: 'Cold load (measured)', unit: 'ms', floor: 50, value: v => (v.load.status === 'measured' && !v.load.warm ? v.load.readyMs : null)},
  {id: 'tapToReady', label: 'Tap to ready', unit: 'ms', floor: 50, value: v => (v.load.status === 'measured' && !v.load.warm ? v.load.tapToReadyMs : null)},
  {id: 'beforeRequest', label: 'Load: until its last request was sent', unit: 'ms', floor: 30, partOf: 'coldLoad', value: v => phase(v, 'beforeRequest')},
  {id: 'inRequest', label: 'Load: waiting for that request', unit: 'ms', floor: 50, partOf: 'coldLoad', value: v => phase(v, 'request')},
  {id: 'afterRequest', label: 'Load: from the answer to ready', unit: 'ms', floor: 30, partOf: 'coldLoad', value: v => phase(v, 'afterRequest')},
  {id: 'estimatedLoad', label: 'Load (estimated)', unit: 'ms', floor: 100, value: v => (v.load.status === 'estimated' ? v.load.readyMs : null)},
  {id: 'slowestRender', label: 'Slowest render per visit', unit: 'ms', floor: 4, value: v => v.render.maxMs},
  {id: 'renderTotal', label: 'Render time per visit', unit: 'ms', floor: 8, value: v => v.render.totalMs},
  {id: 'wastedRender', label: 'Render time that changed nothing', unit: 'ms', floor: 8, value: v => v.render.wastedMs},
  {id: 'worstResponse', label: 'Slowest response to input', unit: 'ms', floor: 24, value: v => (v.responses.length ? Math.max(...v.responses.map(input => input.durationMs)) : null)},
  {id: 'jsBlocked', label: 'JS blocked time per visit', unit: 'ms', floor: 16, value: v => v.js.blockedMs},
  {id: 'worstFreeze', label: 'Worst JS freeze per visit', unit: 'ms', floor: 16, value: v => v.js.worstGapMs ?? 0},
  {id: 'droppedPct', label: 'Dropped UI frames', unit: '%', floor: 1, value: v => v.frames?.droppedPct ?? null},
  {id: 'heapGrowth', label: 'JS heap growth per visit', unit: 'bytes', floor: MB, value: v => v.memory.jsHeap?.growth ?? null},
];

function verdictFor(before, after, floor, t) {
  const p50Before = median(before);
  const p50After = median(after);
  const delta = p50Before == null || p50After == null ? null : p50After - p50Before;
  const relative = delta != null && p50Before > 0 ? delta / p50Before : null;
  const material = delta != null && Math.abs(delta) >= floor && (relative == null || Math.abs(relative) >= t.compareMinRelative);
  const enough = before.length >= t.minSamplesCompare && after.length >= t.minSamplesCompare;
  const test = enough ? mannWhitney(before, after) : null;
  let verdict = 'unchanged';
  if (!enough) verdict = material ? 'insufficient' : 'unchanged';
  else if (material && test.p < t.compareAlpha) verdict = delta > 0 ? 'regressed' : 'improved';
  else if (material) verdict = 'inconclusive';
  return {nBefore: before.length, nAfter: after.length, p50Before, p50After, delta, relative, p: test?.p ?? null, test: test?.method ?? null, verdict, samples: {before, after}};
}

function byScreen(report) {
  const map = new Map();
  for (const visit of report.visits) {
    if (visit.trial?.arm !== 'delayed') map.set(visit.screen, [...(map.get(visit.screen) ?? []), visit]);
  }
  return map;
}

function regionDurations(report) {
  const map = new Map();
  for (const visit of report.visits) {
    for (const region of visit.regions) map.set(region.id, [...(map.get(region.id) ?? []), ...region.durations]);
  }
  return map;
}

/**
 * What the first recording said its fixes were worth, against what happened.
 * A fix counts as done when it was on the list before and is not any more.
 */
function checkPredictions(before, after, rows) {
  return before.screens.flatMap(screen => {
    const now = after.screens.find(row => row.screen === screen.screen);
    const metric = id => rows.find(row => row.subject === screen.screen && row.metric === id);
    // Savings are worked out from the tap where there was one, so check them from there when every load has one.
    const [cold, tapped] = [metric('coldLoad'), metric('tapToReady')];
    const load = tapped && tapped.nBefore === cold?.nBefore && tapped.nAfter === cold?.nAfter ? tapped : cold;
    if (!now || load?.delta == null) return [];
    const left = new Set(now.ledger.map(row => row.id));
    // What the second recording could not see is not on its list either, so its absence proves nothing.
    const visible = {replayed: after.signals.commits, sampled: after.signals.cpu, modelled: true};
    const done = screen.ledger.filter(row => !left.has(row.id) && visible[row.evidence]);
    if (done.length === 0) return [];
    const predictedMs = Math.min(load.p50Before, done.reduce((sum, row) => sum + row.loadPerVisitMs, 0));
    return [{screen: screen.screen, done: done.map(row => row.title), left: now.ledger.length, predictedMs, measuredMs: -load.delta}];
  });
}

/** Both arguments are reports from analyzeSession; thresholds come from the candidate. */
export function compareReports(before, after) {
  const t = after.thresholds;
  const rows = [];
  const screensBefore = byScreen(before);
  const screensAfter = byScreen(after);
  for (const screen of new Set([...screensBefore.keys(), ...screensAfter.keys()])) {
    for (const metric of SCREEN_METRICS) {
      const a = (screensBefore.get(screen) ?? []).map(metric.value).filter(Number.isFinite);
      const b = (screensAfter.get(screen) ?? []).map(metric.value).filter(Number.isFinite);
      if (a.length === 0 && b.length === 0) continue;
      rows.push({scope: 'screen', subject: screen, metric: metric.id, label: metric.label, unit: metric.unit, partOf: metric.partOf ?? null, ...verdictFor(a, b, metric.floor, t)});
    }
  }
  const regionsBefore = regionDurations(before);
  const regionsAfter = regionDurations(after);
  for (const id of new Set([...regionsBefore.keys(), ...regionsAfter.keys()])) {
    rows.push({scope: 'component', subject: id, metric: 'render', label: 'Render duration', unit: 'ms', ...verdictFor(regionsBefore.get(id) ?? [], regionsAfter.get(id) ?? [], 2, t)});
  }
  const endpointsBefore = new Map(before.endpoints.map(row => [row.key, row.durations]));
  for (const row of after.endpoints) {
    if (!endpointsBefore.has(row.key)) continue;
    rows.push({scope: 'endpoint', subject: row.key, metric: 'duration', label: 'Request duration', unit: 'ms', ...verdictFor(endpointsBefore.get(row.key), row.durations, 50, t)});
  }

  const idsBefore = new Map(before.findings.map(f => [f.id, f]));
  const idsAfter = new Map(after.findings.map(f => [f.id, f]));
  const findings = {
    added: after.findings.filter(f => !idsBefore.has(f.id)),
    resolved: before.findings.filter(f => !idsAfter.has(f.id)),
    persisting: after.findings.filter(f => idsBefore.has(f.id)).map(f => {return {
      ...f,
      severityBefore: idsBefore.get(f.id).severity,
      trend: Math.sign(SEVERITY_RANK[idsBefore.get(f.id).severity] - SEVERITY_RANK[f.severity]),
    }}),
  };
  const order = {regressed: 0, improved: 1, inconclusive: 2, insufficient: 3, unchanged: 4};
  rows.sort((x, y) => order[x.verdict] - order[y.verdict] || Math.abs(y.relative ?? 0) - Math.abs(x.relative ?? 0));
  const counts = Object.fromEntries(Object.keys(order).map(key => [key, rows.filter(row => row.verdict === key && !row.partOf).length]));
  return {
    before: {recordings: before.session.recordings, label: before.session.label, createdAt: before.session.createdAt, device: before.session.device, build: before.session.build},
    after: {recordings: after.session.recordings, label: after.session.label, createdAt: after.session.createdAt, device: after.session.device, build: after.session.build},
    comparable: comparability(before, after),
    counts,
    rows,
    predictions: checkPredictions(before, after, rows),
    findings,
    passed: counts.regressed === 0,
  };
}

/** Recordings from different devices or build types are not like-for-like. */
function comparability(before, after) {
  const notes = [];
  const a = before.session.device;
  const b = after.session.device;
  if (a && b && (a.model !== b.model || a.platform !== b.platform)) notes.push(`Different devices: ${a.model} (${a.platform}) vs ${b.model} (${b.platform}).`);
  if (a && b && a.emulator !== b.emulator) notes.push('One recording is from an emulator and the other from a device.');
  if (before.session.build !== after.session.build) notes.push(`Different build types: ${before.session.build} vs ${after.session.build}.`);
  return notes;
}
