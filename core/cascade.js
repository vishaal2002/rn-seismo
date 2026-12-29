// What each render cost, what set it off, and what it would have cost with a
// fix in place. Savings are not guessed: the recorded tree is replayed with the
// fix applied, using React's own bail-out rules.
import {endpoint} from './format.js';
import {sum} from './stats.js';
import {interval, ofKind, overlapMs} from './visits.js';

/** Renders that happen whatever the parent does. */
const INDEPENDENT = new Set(['mount', 'state', 'context']);
const AVOIDABLE = new Set(['parent', 'unstable', 'unstable-context']);

/** Components of React Native itself that profiles name. A recording without Metro has no source positions to tell them by. */
const REACT_NATIVE_OWN = new Set([
  'CellRenderer', 'VirtualizedList', 'VirtualizedListContextProvider', 'VirtualizedListCellContextProvider', 'VirtualizedSectionList', 'FlatList', 'SectionList',
  'ScrollView', 'Pressable', 'TouchableOpacity', 'TouchableHighlight', 'TouchableWithoutFeedback', 'TextInput', 'InternalTextInput', 'Modal', 'KeyboardAvoidingView',
  'RefreshControl', 'ActivityIndicator', 'Switch', 'StatusBar', 'AppContainer', 'LogBoxStateSubscription',
]);
export const isLibrary = (name, sources) => (sources[name] ? sources[name].library : REACT_NATIVE_OWN.has(name));

export const fixId = (kind, name) => `${kind}:${name}`;

/** Time spent in each node itself, without the nodes below it. */
export function selfTimes(nodes) {
  const own = nodes.map(node => node.ms);
  nodes.forEach(node => {
    if (node.parent >= 0) own[node.parent] -= node.ms;
  });
  // Children can sum to a hair more than their parent through timer rounding.
  return own.map(value => Math.max(0, value));
}

/**
 * Which nodes still render with `fixes` (a Set of fixId) applied. React skips a
 * component when nothing above re-created it, or when it is memoized and its
 * props are equal; it never skips one whose own state or context changed.
 */
export function replay(nodes, fixes) {
  const renders = [];
  for (const node of nodes) {
    const parentRenders = node.parent < 0 || renders[node.parent];
    const contextFixed = node.reason === 'unstable-context' && node.changed.every(row => fixes.has(fixId('stable-context', row.key)));
    if (INDEPENDENT.has(node.reason) || (node.reason === 'unstable-context' && !contextFixed)) {
      renders.push(true);
      continue;
    }
    let skipped = !parentRenders;
    if (node.reason === 'parent') skipped ||= fixes.has(fixId('memo', node.name));
    if (node.reason === 'unstable') skipped ||= fixes.has(fixId('stable-props', node.name));
    if (contextFixed) skipped ||= node.alone || fixes.has(fixId('memo', node.name));
    renders.push(!skipped);
  }
  return renders;
}

/** Render time in milliseconds `fixes` would have removed from this commit. */
export function savedMs(nodes, fixes, own = selfTimes(nodes)) {
  const renders = replay(nodes, fixes);
  return sum(own.filter((_, index) => !renders[index]));
}

/** Every fix that applies somewhere in the tree. Components from node_modules are left out: you cannot edit them. */
function candidates(nodes, sources) {
  const found = new Set();
  for (const node of nodes) {
    if (!AVOIDABLE.has(node.reason)) continue;
    if (node.reason === 'unstable-context') {
      for (const row of node.changed) found.add(fixId('stable-context', row.key));
      continue;
    }
    if (isLibrary(node.name, sources) || node.compiled) continue;
    found.add(fixId(node.reason === 'parent' ? 'memo' : 'stable-props', node.name));
  }
  return found;
}

/** Everything avoidable gone: the most any combination of fixes could save. */
export function avoidableMs(nodes, sources = {}) {
  return savedMs(nodes, candidates(nodes, sources));
}

/** Components by their own render time across `trees`, averaged over `per` visits. */
export function heaviest(trees, sources = {}, per = 1, limit = 8) {
  const rows = new Map();
  for (const {nodes} of trees) {
    const own = selfTimes(nodes);
    nodes.forEach((node, index) => {
      // A library component's time is charged to the component of the app that rendered it.
      let owner = index;
      while (nodes[owner].parent >= 0 && isLibrary(nodes[owner].name, sources)) owner = nodes[owner].parent;
      const {name} = nodes[owner];
      const row = rows.get(name) ?? {name, ms: 0, count: 0, source: sources[name] ?? null};
      row.ms += own[index] / per;
      if (owner === index) row.count += node.count / per;
      rows.set(name, row);
    });
  }
  return [...rows.values()].filter(row => !isLibrary(row.name, sources)).sort((a, b) => b.ms - a.ms).slice(0, limit);
}

const RESPONSE_WINDOW_MS = 80;

/** What most plausibly started a commit. Only `input` is certain: React Native timed the event around it. */
export function triggerOf(tree, events) {
  const [start] = interval(tree);
  const input = ofKind(events, 'input').find(event => interval(event)[0] <= start && event.at >= start);
  if (input) return {kind: 'input', label: input.target ?? input.name, event: input, basis: 'measured'};
  // The response handler may work for a while before it sets state, so measure to the start of the block it ran in.
  const block = ofKind(events, 'js-gap').find(gap => overlapMs(interval(gap), [start, start + 1]) > 0);
  const from = Math.min(start, block ? interval(block)[0] : start) - RESPONSE_WINDOW_MS;
  const near = events.filter(event => (event.kind === 'request' || event.kind === 'dispatch') && event.at >= from && event.at <= start).pop();
  if (near?.kind === 'request') return {kind: 'request', label: `${near.method} ${endpoint(near.path)}`, event: near, basis: 'inferred'};
  if (near) return {kind: 'dispatch', label: near.type, event: near, basis: 'inferred'};
  return null;
}

/** Share of [start, end] during which no recorded request was in flight. */
function unblockedShare([start, end], requests) {
  if (end <= start) return 0;
  const waiting = requests.map(interval).filter(span => overlapMs(span, [start, end]) > 0);
  const cuts = [...new Set([start, end, ...waiting.flat().filter(at => at > start && at < end)])].sort((a, b) => a - b);
  let free = 0;
  for (let i = 0; i < cuts.length - 1; i += 1) {
    const mid = (cuts[i] + cuts[i + 1]) / 2;
    if (!waiting.some(([a, b]) => a <= mid && mid <= b)) free += cuts[i + 1] - cuts[i];
  }
  return free / (end - start);
}

const MIN_SAVING_MS = 1;
const MAX_FIXES = 8;

/**
 * Fixes for one screen, best first. Each row is the extra time it saves once
 * the rows above it are done, so the column adds up and nothing counts twice.
 */
export function rankFixes(visits, events, sources) {
  const commits = visits.flatMap(visit => visit.trees.map(tree => {
    const inLoad = visit.load.readyAt != null && tree.at >= visit.load.from && tree.at <= visit.load.readyAt + 1;
    return {tree, own: selfTimes(tree.nodes), loadShare: inLoad ? unblockedShare(interval(tree), ofKind(events, 'request')) : 0};
  }));
  const remaining = new Set(commits.flatMap(({tree}) => [...candidates(tree.nodes, sources)]));
  const chosen = new Set();
  const measure = fixes => commits.map(({tree, own}) => savedMs(tree.nodes, fixes, own));
  let base = commits.map(() => 0);
  const rows = [];
  while (remaining.size > 0 && rows.length < MAX_FIXES) {
    let best = null;
    for (const id of remaining) {
      const saved = measure(new Set([...chosen, id]));
      const gain = sum(saved) - sum(base);
      if (!best || gain > best.gain) best = {id, saved, gain};
    }
    const perVisit = best.gain / visits.length;
    if (perVisit < MIN_SAVING_MS) break;
    const [kind, name] = best.id.split(/:(.*)/s);
    const gains = best.saved.map((value, index) => value - base[index]);
    const touched = commits.map(({tree}) => tree.nodes.filter(node => (kind === 'stable-context' ? node.changed.some(row => row.key === name) : node.name === name) && AVOIDABLE.has(node.reason)));
    const changed = new Map();
    for (const node of touched.flat()) for (const row of node.changed) changed.set(row.key, row.change);
    rows.push({
      id: best.id, kind, name,
      savedPerVisitMs: perVisit,
      loadPerVisitMs: sum(gains.map((value, index) => value * commits[index].loadShare)) / visits.length,
      worstCommitMs: Math.max(...gains),
      commits: gains.filter(value => value > 0).length,
      renders: sum(touched.flat().map(node => node.count)),
      memoized: touched.flat().some(node => node.memo),
      changed: [...changed].map(([key, change]) => {return {key, change}}),
      source: sources[name] ?? null,
    });
    remaining.delete(best.id);
    chosen.add(best.id);
    base = best.saved;
  }
  return rows;
}

/** Components whose own updates started commits, by the render time they set off. */
export function rankOrigins(visits, sources = {}) {
  const rows = new Map();
  for (const visit of visits) {
    for (const tree of visit.trees) {
      const origin = tree.origins[0];
      if (!origin || tree.mount) continue;
      const id = `${origin.path.join('>')}|${origin.hooks.join()}`;
      const row = rows.get(id) ?? {name: origin.name, path: origin.path, hooks: origin.hooks, commits: 0, ms: 0, components: 0, wastedMs: 0};
      row.commits += 1;
      row.ms += tree.durationMs;
      row.components = Math.max(row.components, sum(tree.nodes.map(node => node.count)));
      row.wastedMs += avoidableMs(tree.nodes, sources);
      rows.set(id, row);
    }
  }
  return [...rows.values()].sort((a, b) => b.ms - a.ms);
}
