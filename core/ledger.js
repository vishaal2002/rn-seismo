// The ranked list of things to fix on a screen, each with the time it would
// give back and how that number was reached:
//   replayed  the recorded render tree was run again with the fix applied
//   sampled   Hermes was caught inside this function during a freeze
//   modelled  recorded request timings were re-laid with one request moved
import {avoidableMs, rankFixes} from './cascade.js';
import {endpoint, fmtMs, plural} from './format.js';
import {maxOf, median, sum} from './stats.js';
import {interval} from './visits.js';

const MIN_REQUEST_SAVING_MS = 50;
const MIN_FUNCTION_MS = 8;
/** Shortest pause the dev server explains with CPU samples. */
const SAMPLED_PAUSE_MS = 50;
/** A named function that covers this share of a caller's time is the better one to point at when the caller is only a callback or an async body. */
const NAMED_SHARE = 0.6;
/** A request that begins this soon after another ended was probably waiting for it. */
const FOLLOWS_WITHIN_MS = 150;
/** A request sent by the code that held the thread starts inside the pause, or in the same turn right after it. */
const SENT_AFTER_PAUSE_MS = 20;

const baseName = file => file?.split(/[\\/]/).pop() ?? null;
export const placeLabel = place => (place?.file ? `${baseName(place.file)}:${place.line}` : null);

// Which side of the component the edit belongs on.
const PLACE = {memo: 'defined', 'stable-props': 'used', 'stable-context': 'used', function: 'sampled', request: null};

/** Where to make the change a row asks for. */
export function placeOf(row) {
  const place = PLACE[row.kind];
  if (!place || !row.source) return null;
  return {place, at: (place === 'used' ? row.source.used : row.source.defined) ?? row.source.defined ?? row.source.used};
}

const isWrapper = name => name === '(anonymous)' || name.endsWith(' (async)');

/** The call to name when a chain of calls held the thread: the outermost one doing the work under its own name. */
export function leadCall(path) {
  if (!path?.length) return null;
  return path.find(call => !isWrapper(call.name) && call.totalMs >= path[0].totalMs * NAMED_SHARE) ?? path[0];
}

const HOW = {
  memo: name => `Wrap ${name} in React.memo. Nothing it receives changed, so it can skip these renders.`,
  'stable-props': (name, changed) => {
    const functions = changed.filter(row => row.change === 'function').map(row => row.key);
    const objects = changed.filter(row => row.change === 'identity').map(row => row.key);
    const parts = [];
    if (functions.length) parts.push(`keep ${functions.join(', ')} stable with useCallback`);
    if (objects.length) parts.push(`build ${objects.join(', ')} once with useMemo`);
    return `Where ${name} is rendered, ${parts.join(' and ')}. The values are equal every time, only their identity changes.`;
  },
  'stable-context': name => `Memoize the value given to the ${name} provider. It is a new object with the same contents on every render.`,
};
const TITLE = {
  memo: name => `Memoize ${name}`,
  'stable-props': (name, memoized) => (memoized ? `Stop defeating memo on ${name}` : `Give ${name} stable props and memo`),
  'stable-context': name => `Stabilize the ${name} context value`,
};

function renderRows(visits, events, sources) {
  return rankFixes(visits, events, sources).map(row => {
    const needsMemo = row.kind === 'stable-props' && !row.memoized;
    const how = HOW[row.kind](row.name, row.changed);
    return {
      id: row.id, kind: row.kind, subject: row.name, evidence: 'replayed',
      title: TITLE[row.kind](row.name, row.memoized),
      how: needsMemo ? `${how} Then wrap it in React.memo.` : how,
      why: `${plural(row.renders, 'render')} in ${plural(row.commits, 'commit')} produced what was already on screen${row.changed.length ? ` (${row.changed.map(change => `${change.key}: new ${change.change === 'function' ? 'function' : 'object'}, same value`).join('; ')})` : ''}.`,
      savedPerVisitMs: row.savedPerVisitMs, loadPerVisitMs: row.loadPerVisitMs, worstMs: row.worstCommitMs, source: row.source, changed: row.changed,
      // Without a source position nobody can tell the app's components from a library's. Context rows name the provider, which is never looked up.
      ownerUnknown: row.kind !== 'stable-context' && !row.source,
    };
  });
}

function functionRows(all) {
  // Samples arrive once the app is quiet. A visit whose pauses are still unexplained must not count as one without the function.
  const visits = all.filter(visit => visit.profiles.length > 0 || !visit.gaps.some(gap => gap.gapMs >= SAMPLED_PAUSE_MS));
  const rows = new Map();
  for (const visit of visits) {
    for (const profile of visit.profiles) {
      const call = leadCall(profile.path);
      if (!call || call.totalMs < MIN_FUNCTION_MS) continue;
      const id = `function:${call.name}@${call.file}`;
      const row = rows.get(id) ?? {id, call, path: profile.path, times: [], load: 0};
      row.times.push(call.totalMs);
      if (visit.load.readyAt != null && profile.at <= visit.load.readyAt + 1) row.load += call.totalMs;
      rows.set(id, row);
    }
  }
  return [...rows.values()].map(({id, call, path, times, load}) => {
    const name = call.name === '(anonymous)' ? `the function at ${placeLabel(call)}` : call.name;
    return {
      id, kind: 'function', subject: call.name, evidence: 'sampled',
      title: `Break up or defer ${name}`,
      how: `Split it across frames, move it out of the load path, or make it cheaper. It blocks everything for ${fmtMs(maxOf(times))} at a time.`,
      why: `Hermes was inside it for ${fmtMs(median(times))} in ${plural(times.length, 'pause')}${path.length > 1 ? `: ${path.map(step => step.name).join(' > ')}` : ''}.`,
      savedPerVisitMs: sum(times) / visits.length, loadPerVisitMs: load / visits.length, worstMs: maxOf(times),
      source: {defined: {file: call.file, line: call.line, column: null}, used: null, library: false}, changed: [],
    };
  });
}

const keyOf = request => `${request.method} ${endpoint(request.path)}`;

/**
 * The last request a load waited for, when it began only because another one
 * ended although it sends nothing that could have come from it. Moving it to
 * the start of the screen ends the wait at the next slowest request instead.
 */
function requestRows(visits, experiments) {
  const rows = new Map();
  for (const visit of visits) {
    if (visit.load.readyAt == null || visit.load.status === 'held') continue;
    const loading = visit.requests.map(request => {return {request, span: interval(request)}}).filter(row => row.span[1] <= visit.load.readyAt + 1).sort((a, b) => a.span[1] - b.span[1]);
    const last = loading.pop();
    if (!last || !last.request.plain || loading.length === 0) continue;
    const before = loading.filter(row => row.span[1] <= last.span[0] && last.span[0] - row.span[1] <= FOLLOWS_WITHIN_MS).pop();
    if (!before) continue;
    const first = Math.min(...loading.map(row => row.span[0]));
    // Work between the two requests still has to happen, so the wait cannot end before that point.
    const ends = Math.max(last.span[0], first + last.request.durationMs);
    const id = `request:${keyOf(last.request)}`;
    const row = rows.get(id) ?? {id, key: keyOf(last.request), after: keyOf(before.request), savings: []};
    row.savings.push(last.span[1] - ends);
    rows.set(id, row);
  }
  return [...rows.values()].map(({id, key, after, savings}) => {
    const tested = experiments.find(run => run.request === key && run.verdict === 'blocks');
    const saved = median(savings);
    return {
      id, kind: 'request', subject: key, evidence: 'modelled',
      title: `Start ${key} sooner`,
      how: `Send it when the screen opens instead of after ${after}. Check first that the code does not decide something from that response.`,
      why: `It starts only once ${after} is done, yet it sends no id, query or body.${tested ? ` Holding it back by ${fmtMs(tested.delayMs)} made the screen ${fmtMs(tested.shift)} later, so the load does wait for it.` : ''}`,
      savedPerVisitMs: saved, loadPerVisitMs: saved, worstMs: maxOf(savings), source: null, changed: [], confirmed: Boolean(tested),
    };
  }).filter(row => row.savedPerVisitMs >= MIN_REQUEST_SAVING_MS);
}

/**
 * The last request a load waited for, when it was only sent once the pause that
 * opened the screen was over. Typical for a fetch in an effect or a query hook:
 * the whole screen has to render before anything is asked of the server. Sent
 * from the tap instead, it runs while the screen renders. The pause itself
 * stays, so the wait cannot end before the pause does.
 */
function lateRequestRows(visits) {
  const loads = visits.filter(visit => visit.load.readyAt != null && visit.load.status !== 'held' && !visit.load.warm);
  const rows = new Map();
  for (const visit of loads) {
    const {from, readyAt} = visit.load;
    const loading = visit.requests.map(request => {return {request, span: interval(request)}}).filter(row => row.span[1] <= readyAt + 1).sort((a, b) => a.span[1] - b.span[1]);
    const last = loading.pop();
    if (!last) continue;
    const [sent, answered] = last.span;
    const pause = visit.gaps.map(interval).find(([start, end]) => start <= visit.start + SENT_AFTER_PAUSE_MS && end >= visit.start && sent > start && sent <= end + SENT_AFTER_PAUSE_MS);
    // An answer that arrived before this was sent may be what it was made from.
    if (!pause || loading.some(row => row.span[1] <= sent)) continue;
    const others = loading.map(row => row.span[1]);
    const ends = Math.max(pause[1], from + last.request.durationMs, ...others);
    const id = `early-request:${keyOf(last.request)}`;
    const row = rows.get(id) ?? {id, key: keyOf(last.request), waits: [], savings: []};
    row.waits.push(sent - from);
    row.savings.push(Math.max(0, answered - ends));
    rows.set(id, row);
  }
  return [...rows.values()].map(({id, key, waits, savings}) => {
    // Loads where this request was not the one held up gain nothing.
    const saved = median([...savings, ...new Array(loads.length - savings.length).fill(0)]);
    return {
      id, kind: 'request', subject: key, evidence: 'modelled',
      title: `Send ${key} before the screen renders`,
      how: 'Start it in the handler that opens the screen, for example by prefetching the query there, and let the screen pick up the running request. Check that it is really sent before the render: several awaits in front of it can push it behind the pause again.',
      why: `In ${savings.length} of ${plural(loads.length, 'load')} it was sent only when the pause that opened the screen was over, ${fmtMs(median(waits))} in (median). Nothing else had been answered by then.`,
      savedPerVisitMs: saved, loadPerVisitMs: saved, worstMs: maxOf(savings), source: null, changed: [], confirmed: false,
    };
  }).filter(row => row.savedPerVisitMs >= MIN_REQUEST_SAVING_MS);
}

/**
 * Everything worth fixing on one screen, most time back first. Load time leads:
 * a millisecond nobody waits for is worth less than one somebody does.
 */
export function buildLedger(visits, events, sources, experiments) {
  const rendered = visits.filter(visit => visit.trees.length > 0);
  const rows = [
    ...(rendered.length ? renderRows(rendered, events, sources) : []),
    ...functionRows(visits),
    ...requestRows(visits, experiments),
    ...lateRequestRows(visits),
  ];
  // Something that may not be yours to edit never ranks above something that is.
  return rows.sort((a, b) => Number(a.ownerUnknown ?? false) - Number(b.ownerUnknown ?? false)
    || Math.max(b.savedPerVisitMs, b.loadPerVisitMs) - Math.max(a.savedPerVisitMs, a.loadPerVisitMs));
}

/** Render time per visit that produced nothing new. */
export const wastedPerVisit = (visit, sources) => sum(visit.trees.map(tree => avoidableMs(tree.nodes, sources)));
