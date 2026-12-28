// Diagnostic rules. Each finding separates what was measured (evidence) from
// what is inferred (cause.basis = 'inferred') and says how to confirm a fix.
//
// severity:   critical | high | medium | low  (how much the user feels it)
// confidence: high | medium | low             (how sure the diagnosis is)
import {endpoint, fmtBytes, fmtMs, fmtPct, plural} from './format.js';
import {maxOf, minOf, slope, sum} from './stats.js';
import {SCREEN_TREE_ID} from './schema.js';
import {interval, unionLength} from './visits.js';

export const SEVERITY_RANK = {critical: 0, high: 1, medium: 2, low: 3};
export const CONFIDENCE_RANK = {high: 0, medium: 1, low: 2};
const MB = 1024 * 1024;

const COMPARE_HINT = 'Record the same flow at least 5 times before and after, then compare them.';

function finding(fields) {
  const subject = fields.subject ?? '';
  return {id: `${fields.rule}:${fields.screen ?? ''}:${subject}`, subject: fields.subject ?? null, ...fields};
}

/** Confidence that a measured issue is representative: one visit could be a fluke. */
function recurrence(affected, total) {
  if (affected >= 3 && affected / total >= 0.5) return 'high';
  return affected >= 2 || total === 1 ? 'medium' : 'low';
}

const lowerConfidence = (a, b) => (CONFIDENCE_RANK[a] >= CONFIDENCE_RANK[b] ? a : b);

const BREAKDOWN_LABELS = {render: 'React rendering', js: 'other blocked JavaScript', network: 'waiting for the network', idle: 'time with no measured work'};
const LOAD_FIXES = {
  network: [
    'Start independent requests in parallel instead of one after another.',
    'Render cached or skeleton content immediately and refresh in the background.',
    'Hold one request back in an experiment to learn whether the screen really waits for it.',
  ],
  render: [
    'Render only the first screenful: virtualize long lists (FlashList), collapse sections, lazy-load tabs.',
    'Look at the blast map of the mount to see which component holds the time.',
  ],
  js: [
    'Record with Metro connected so the blocking function is sampled by name.',
    'Move parsing, sorting or data transforms out of the mount path or split them across frames.',
  ],
  idle: [
    'Nothing measured was running for most of the wait. Look for sequential awaits, timers, InteractionManager delays, or native modules (storage, crypto) this tool cannot see.',
    'Wrap suspect awaits in traceAsync() to see them on the timeline.',
  ],
};

function loadFinding(screen, summary, visits, t) {
  const cold = visits.filter(v => v.load.status === 'measured' && !v.load.warm);
  const estimated = visits.filter(v => v.load.status === 'estimated');
  const basis = cold.length ? cold : estimated;
  if (basis.length === 0) return null;
  const stats = cold.length ? summary.load.cold : summary.load.estimated;
  if (stats.p50 <= t.loadGoodMs) return null;
  const isEstimate = cold.length === 0;

  let severity = 'medium';
  if (stats.p50 > t.loadPoorMs * 2) severity = 'critical';
  else if (stats.p50 > t.loadPoorMs) severity = 'high';

  const parts = {render: 0, js: 0, network: 0, idle: 0};
  const withBreakdown = basis.filter(visit => visit.load.breakdown);
  for (const visit of withBreakdown) {
    for (const key of Object.keys(parts)) parts[key] += visit.load.breakdown[key];
  }
  if (withBreakdown.every(visit => visit.load.breakdown.render == null)) delete parts.render;
  const partsTotal = sum(Object.values(parts));
  const dominant = partsTotal > 0 ? Object.entries(parts).sort((a, b) => b[1] - a[1])[0][0] : null;
  const worst = basis.reduce((top, v) => (!top || v.load.readyMs > top.load.readyMs ? v : top), null);
  const waterfall = basis.map(v => v.network.waterfall).filter(Boolean).sort((a, b) => b.elapsedMs - a.elapsedMs)[0];

  const evidence = [
    `${isEstimate ? 'Estimated' : 'Measured'} cold load p50 ${fmtMs(stats.p50)} over ${plural(stats.n, 'visit')}${stats.p95 != null ? `, p95 ${fmtMs(stats.p95)}` : `, worst ${fmtMs(stats.max)}`}.`,
  ];
  if (partsTotal > 0) {
    evidence.push(`Across those visits: ${Object.entries(parts).map(([key, value]) => `${BREAKDOWN_LABELS[key]} ${fmtMs(value / withBreakdown.length)} (${Math.round((value / partsTotal) * 100)}%)`).join(', ')} on average.${'render' in parts ? '' : ' Rendering was not measured on its own; it counts as blocked JavaScript.'}`);
  }
  if (summary.load.warm.n) evidence.push(`${plural(summary.load.warm.n, 'warm revisit')} (already mounted) excluded.`);
  if (waterfall) evidence.push(`${waterfall.calls} requests ran back to back for ${fmtMs(waterfall.elapsedMs)}; the longest single call was ${fmtMs(waterfall.longestMs)}.`);

  const fixes = summary.ledger.filter(row => row.loadPerVisitMs >= t.ledgerMinMs).slice(0, 3);
  const recommendations = [...fixes.map(row => `${row.title} (up to ${fmtMs(row.loadPerVisitMs)}). ${row.how}`), ...(dominant ? LOAD_FIXES[dominant] : LOAD_FIXES.idle)];
  if (isEstimate) recommendations.unshift(`Add useScreenReady('${screen}', isLoaded) so load time is measured rather than estimated.`);

  return finding({
    rule: 'slow-load',
    category: 'load',
    screen,
    title: `${screen} takes ${fmtMs(stats.p50)} to load`,
    severity,
    confidence: isEstimate ? 'low' : recurrence(basis.length, basis.length),
    weight: stats.p50,
    occurrences: {affected: basis.filter(v => v.load.readyMs > t.loadGoodMs).length, of: basis.length},
    evidence,
    cause: dominant
      ? {text: `The largest share of the wait was ${BREAKDOWN_LABELS[dominant]} (${Math.round((parts[dominant] / partsTotal) * 100)}%).`, basis: 'measured'}
      : null,
    recommendations,
    validation: `${COMPARE_HINT} Expect the cold-load p50 for ${screen} under ${fmtMs(t.loadGoodMs)}.`,
    focus: {start: worst.load.from, end: worst.load.readyAt, visit: worst.index},
  });
}

function freezeFinding(screen, summary, visits, t) {
  const freezes = visits.flatMap(v => v.js.freezes.map(f => {return {...f, visit: v.index}}));
  if (freezes.length === 0) return null;
  const worst = freezes.reduce((top, f) => (f.gapMs > top.gapMs ? f : top));
  let severity = 'medium';
  if (worst.gapMs >= t.freezeCriticalMs) severity = 'critical';
  else if (worst.gapMs >= t.freezePoorMs) severity = 'high';

  const frozenMs = sum(freezes.map(f => f.gapMs));
  const explainedMs = sum(freezes.map(f => f.explainedMs));
  const share = explainedMs / frozenMs;
  const byLabel = new Map();
  for (const freeze of freezes) {
    for (const row of freeze.contributors) {
      const entry = byLabel.get(row.label) ?? {label: row.label, kind: row.kind, ms: 0, freezes: 0};
      entry.ms += row.ms;
      entry.freezes += 1;
      byLabel.set(row.label, entry);
    }
  }
  const contributors = [...byLabel.values()].sort((a, b) => b.ms - a.ms);
  const top = contributors[0];
  const regionNames = new Map();
  for (const freeze of freezes) for (const region of freeze.regions) regionNames.set(region.id, Math.max(regionNames.get(region.id) ?? 0, region.actualDuration));
  const heaviestRegion = [...regionNames].sort((a, b) => b[1] - a[1])[0];
  const heavyName = heaviestRegion?.[0] ?? summary.heaviest[0]?.name;
  const affectedVisits = new Set(freezes.map(f => f.visit)).size;

  const evidence = [
    `${plural(freezes.length, 'JS freeze')} of ${fmtMs(t.freezeMs)} or more across ${plural(affectedVisits, 'visit')} (${visits.length} total); worst ${fmtMs(worst.gapMs)}, ${fmtMs(frozenMs)} frozen in all.`,
    `${Math.round(share * 100)}% of the frozen time is accounted for${contributors.length ? `: ${contributors.slice(0, 3).map(c => `${c.label} ${fmtMs(c.ms)}`).join(', ')}` : ''}.`,
  ];
  if (heaviestRegion) evidence.push(`Heaviest <Profiled> region inside a freeze: ${heaviestRegion[0]} (${fmtMs(heaviestRegion[1])}).`);

  const attributed = share >= t.attributionMinShare && top && top.ms / frozenMs >= t.causeMinShare;
  let recommendations;
  if (!attributed) {
    recommendations = [
      'The blocking function was not sampled. Keep Metro running while you record (Hermes only), or wrap suspects in trace() and record again.',
      'Move heavy synchronous work out of event handlers; split it into chunks or defer it with InteractionManager / startTransition.',
    ];
  } else if (top.kind === 'commit') {
    recommendations = [
      heavyName ? `Make ${heavyName} cheaper to render: memoize items, virtualize lists, render less on mount.` : 'Virtualize long lists and render less on mount.',
      'Defer non-urgent updates with startTransition so input stays responsive.',
    ];
  } else if (top.kind === 'function') {
    recommendations = [`Break up or defer ${top.label}: split it across frames, cache its result, or run it after the screen is ready.`];
  } else if (top.kind === 'dispatch') {
    recommendations = [`Profile the reducer behind ${top.label}: avoid deep clones and copying large arrays; normalize big collections.`];
  } else {
    recommendations = [`Look inside ${top.label}. A traced span is wall-clock time; if it awaits, the CPU cost may be elsewhere.`];
  }

  return finding({
    rule: 'js-freeze',
    category: 'responsiveness',
    screen,
    title: `JS thread froze up to ${fmtMs(worst.gapMs)} on ${screen}`,
    severity,
    confidence: attributed ? lowerConfidence('medium', recurrence(affectedVisits, visits.length)) : 'low',
    weight: frozenMs,
    occurrences: {affected: affectedVisits, of: visits.length},
    evidence,
    cause: attributed
      ? {text: `${top.label} ${top.kind === 'function' ? 'was running for' : 'overlapped'} ${Math.round((top.ms / frozenMs) * 100)}% of the frozen time${contributors[1] && contributors[1].ms / frozenMs >= t.causeMinShare ? `, ${contributors[1].label} for ${Math.round((contributors[1].ms / frozenMs) * 100)}%` : ''}.${top.kind === 'function' ? '' : ' Overlap in time is strong evidence but not proof.'}`, basis: top.kind === 'function' ? 'measured' : 'inferred'}
      : {text: 'Not identified: most of the frozen time ran in code this tool does not time.', basis: 'inferred'},
    recommendations,
    validation: `${COMPARE_HINT} Expect the worst freeze on ${screen} under ${fmtMs(t.freezeMs)} and JS blocked time to drop.`,
    focus: {start: worst.at - worst.gapMs, end: worst.at, visit: worst.visit},
  });
}

function slowRenderFinding(screen, summary, visits, t) {
  const budget = visits[0].frameBudgetMs;
  const slowVisits = visits.filter(v => v.render.maxMs != null && v.render.maxMs > budget * 2);
  if (slowVisits.length === 0) return null;
  const worst = slowVisits.reduce((top, v) => (v.render.maxMs > top.render.maxMs ? v : top));
  const slowest = worst.render.slowest;
  const severity = slowest.actualDuration > t.renderPoorMs ? 'high' : 'medium';
  const heavy = summary.heaviest.slice(0, 3);
  const evidence = [
    `${plural(summary.render.overBudget, 'render')} longer than one frame (${fmtMs(budget)}) across ${plural(visits.length, 'visit')}; slowest per visit p50 ${fmtMs(summary.render.slowest.p50)}, worst ${fmtMs(slowest.actualDuration)}.`,
    `Worst was a ${slowest.phase === 'mount' ? 'mount' : 're-render'}; React's baseDuration (full re-render estimate) was ${fmtMs(slowest.baseDuration)}.`,
    worst.render.slowestRegions.length
      ? `Inside it: ${worst.render.slowestRegions.map(r => `${r.id} ${fmtMs(r.actualDuration)}`).join(', ')}.`
      : null,
    heavy.length ? `Per visit, most render time goes to ${heavy.map(row => `${row.name}${row.count >= 2 ? ` x${Math.round(row.count)}` : ''} ${fmtMs(row.ms)}`).join(', ')} (own render time).` : null,
  ].filter(Boolean);
  const mount = slowest.phase === 'mount';
  const region = worst.render.slowestRegions[0]?.id ?? heavy[0]?.name;
  const renderFixes = summary.ledger.filter(row => row.evidence === 'replayed').slice(0, 3).map(row => `${row.title}. ${row.how}`);
  return finding({
    rule: 'slow-render',
    category: 'rendering',
    screen,
    title: `${screen} has renders up to ${fmtMs(slowest.actualDuration)} (budget ${fmtMs(budget)})`,
    severity,
    confidence: recurrence(slowVisits.length, visits.length),
    weight: sum(slowVisits.map(v => v.render.maxMs - budget)),
    occurrences: {affected: slowVisits.length, of: visits.length},
    evidence,
    cause: mount
      ? {text: 'A large initial tree: every component renders once on mount.', basis: 'inferred'}
      : {text: 'An update re-rendered more of the tree than it needed to, or one component does heavy work while rendering.', basis: 'inferred'},
    recommendations: mount
      ? ['Render less up front: virtualize lists, collapse sections, lazy-load tabs and below-the-fold content.', region ? `Start with ${region}.` : null].filter(Boolean)
      : [...renderFixes, 'Check selectors that return new objects or arrays on every store change.', 'Keep state close to what it changes, so an update has less below it.'],
    validation: `${COMPARE_HINT} Expect the slowest render per visit on ${screen} to fall below ${fmtMs(budget * 2)}.`,
    focus: {start: slowest.at - slowest.actualDuration, end: slowest.at, visit: worst.index},
  });
}

function componentFindings(components, causes, t, budget) {
  const list = [];
  for (const component of components) {
    const value = component.p95 ?? component.max;
    if (value != null && value > budget * 2) {
      list.push(finding({
        rule: 'expensive-component',
        category: 'rendering',
        screen: component.screens[0],
        subject: component.id,
        title: `${component.id} renders take up to ${fmtMs(value)}`,
        severity: value > t.renderPoorMs ? 'high' : 'medium',
        confidence: component.renders >= 5 ? 'high' : 'medium',
        weight: component.totalMs,
        occurrences: {affected: component.overBudget, of: component.renders},
        evidence: [
          `${plural(component.renders, 'render')} (${component.mounts} mounts) on ${component.screens.join(', ')}: p50 ${fmtMs(component.p50)}, ${component.p95 != null ? `p95 ${fmtMs(component.p95)}` : `max ${fmtMs(component.max)}`}, ${fmtMs(component.totalMs)} total.`,
          `${plural(component.overBudget, 'render')} over one frame (${fmtMs(budget)}).`,
          component.shareOfScreenRender != null ? `${fmtPct(component.shareOfScreenRender * 100, 0)} of render time on the visits where it appeared.` : null,
        ].filter(Boolean),
        cause: {text: component.mounts > component.updates ? 'Mount cost dominates: the subtree is large or does expensive work on first render.' : 'Update cost dominates: it re-renders often or each render does heavy work.', basis: 'inferred'},
        recommendations: component.mounts > component.updates
          ? ['Virtualize lists inside it, defer below-the-fold content, and avoid synchronous data transforms during render.']
          : ['Memoize it and its list items (React.memo), keep props stable, and move derived data into useMemo.', `Add useWhyRender('${component.id}', props) to see which inputs change.`],
        validation: `${COMPARE_HINT} Expect ${component.id} p50 and worst render to drop.`,
        focus: component.slowest ? {start: component.slowest.at - component.slowest.actualDuration, end: component.slowest.at, visit: component.slowest.visit} : null,
      }));
    }
    if (component.maxMountsPerVisit >= t.remountMin) {
      list.push(finding({
        rule: 'remounts',
        category: 'rendering',
        screen: component.screens[0],
        subject: component.id,
        title: `${component.id} mounted ${component.maxMountsPerVisit} times in one visit`,
        severity: (component.p50 ?? 0) > budget ? 'medium' : 'low',
        confidence: 'medium',
        weight: component.totalMs,
        occurrences: null,
        evidence: [`React Profiler reported ${component.maxMountsPerVisit} mount phases for ${component.id} within a single visit.`],
        cause: {text: 'A changing `key`, a parent that conditionally unmounts it, or a component type defined inside render recreates the subtree.', basis: 'inferred'},
        recommendations: ['Keep keys stable (ids, not indexes or random values) and define components at module level, not inside other components.'],
        validation: `${COMPARE_HINT} Expect one mount per visit for ${component.id}.`,
        focus: null,
      }));
    }
  }
  const regionTime = new Map(components.map(c => [c.id, c.p50]));
  for (const cause of causes) {
    if (cause.avoidable < t.avoidableMinRenders || cause.avoidable / cause.renders < t.avoidableShare) continue;
    const keys = Object.entries(cause.keys)
      .map(([key, counts]) => {return {key, avoidable: counts.identity + counts.function, ...counts}})
      .filter(row => row.avoidable > 0)
      .sort((a, b) => b.avoidable - a.avoidable);
    const p50 = regionTime.get(cause.component);
    const wasted = p50 != null ? cause.avoidable * p50 : null;
    const evidence = [`${cause.avoidable} of ${cause.renders} renders of ${cause.component} on ${cause.screen} were avoidable.`];
    if (cause.reasons['no-changes']) evidence.push(`${cause.reasons['no-changes']} had no changed inputs at all (the parent re-rendered).`);
    if (keys.length) evidence.push(`Inputs that changed identity but not value: ${keys.slice(0, 4).map(row => `${row.key} (${row.function ? 'function' : 'object'}, ${row.avoidable}×)`).join(', ')}.`);
    if (wasted != null) evidence.push(`Estimated cost: ${fmtMs(wasted)} (avoidable renders × p50 of the <Profiled id="${cause.component}"> region).`);
    const recommendations = [];
    if (cause.reasons['no-changes']) recommendations.push(`Wrap ${cause.component} in React.memo so a parent render with identical props skips it.`);
    if (keys.some(row => row.function)) recommendations.push(`Stabilize callbacks passed to it with useCallback: ${keys.filter(row => row.function).slice(0, 3).map(row => row.key).join(', ')}.`);
    if (keys.some(row => row.identity)) recommendations.push(`Memoize object/array props with useMemo, or hoist constants out of render: ${keys.filter(row => row.identity).slice(0, 3).map(row => row.key).join(', ')}.`);
    list.push(finding({
      rule: 'avoidable-rerenders',
      category: 'rendering',
      screen: cause.screen,
      subject: cause.component,
      title: `${cause.component} re-renders without real input changes (${cause.avoidable}×)`,
      severity: (p50 != null && p50 > budget / 4 && cause.avoidable >= 10) || cause.avoidable >= 50 ? 'medium' : 'low',
      confidence: 'high',
      weight: wasted ?? cause.avoidable * 0.1,
      occurrences: {affected: cause.avoidable, of: cause.renders},
      evidence,
      cause: {text: 'Inputs were deep-equal to the previous render, so the render produced the same output.', basis: 'measured'},
      recommendations,
      validation: `${COMPARE_HINT} Expect the avoidable count for ${cause.component} to approach zero.`,
      focus: null,
    }));
  }
  return list;
}

function churnFindings(screen, visits, t) {
  const list = [];
  for (const visit of visits) {
    const triggers = Math.max(1, visit.inputs.touches + visit.inputs.interactions + visit.inputs.requests);
    for (const group of [visit.treeGroup, ...visit.regions].filter(Boolean)) {
      if (group.updates < t.churnMinUpdates || group.updates <= triggers * t.churnUpdatesPerInput) continue;
      const label = group.id === SCREEN_TREE_ID ? `${screen} (whole tree)` : group.id;
      list.push(finding({
        rule: 'render-churn',
        category: 'rendering',
        screen,
        subject: group.id,
        title: `${label} committed ${group.updates} updates for ${plural(triggers, 'user input or response', 'user inputs and responses')}`,
        severity: 'low',
        confidence: 'low',
        weight: sum(group.durations),
        occurrences: {affected: 1, of: visits.length},
        evidence: [
          `${group.updates} update commits in visit ${visit.index + 1}, ${fmtMs(sum(group.durations))} of render time.`,
          `${visit.inputs.touches} taps, ${visit.inputs.interactions} markers and ${visit.inputs.requests} responses in the same visit; ${visit.inputs.dispatches} Redux dispatches.`,
        ],
        cause: {text: 'Updates outnumber external triggers: timers, polling, subscriptions or a state update cascade may be re-rendering it.', basis: 'inferred'},
        recommendations: [
          'Look at what started those commits: the origin of each one names the component and the hook.',
          'Batch dispatches, throttle frequent state updates (scroll position, timers), and narrow store selectors.',
        ],
        validation: `${COMPARE_HINT} Expect fewer updates for ${label} with the same inputs.`,
        focus: {start: visit.start, end: visit.end, visit: visit.index},
      }));
    }
  }
  // One per subject: keep the visit with the most updates.
  const best = new Map();
  for (const row of list) {
    const current = best.get(row.id);
    if (!current || row.weight > current.weight) best.set(row.id, {...row, occurrences: {affected: (current?.occurrences.affected ?? 0) + 1, of: visits.length}});
    else current.occurrences.affected += 1;
  }
  return [...best.values()];
}

function framesFinding(screen, summary, visits, t) {
  const frames = summary.frames;
  if (!frames) return null;
  const frozen = frames.frozenWindows > 0;
  if (frames.droppedPct < t.droppedWarnPct && !frozen) return null;
  const severity = frames.droppedPct >= t.droppedPoorPct || frozen ? 'high' : 'medium';
  const jsBusy = summary.js.freezes > 0;
  const worstVisit = visits.filter(v => v.frames).reduce((top, v) => (!top || v.frames.droppedPct > top.frames.droppedPct ? v : top), null);
  return finding({
    rule: 'frame-drops',
    category: 'smoothness',
    screen,
    title: `${screen} dropped ${fmtPct(frames.droppedPct)} of UI frames`,
    severity,
    confidence: 'medium',
    weight: frames.droppedPct * 10,
    occurrences: {affected: visits.filter(v => v.frames && v.frames.droppedPct >= t.droppedWarnPct).length, of: frames.visits},
    evidence: [
      `UI thread averaged ${Math.round(frames.fps)} fps; ${fmtPct(frames.droppedPct)} of frames were missed (native frame timing).`,
      frames.worstMs != null ? `Longest single frame ${fmtMs(frames.worstMs)}${frozen ? `; ${plural(frames.frozenWindows, 'sampling window')} contained a frozen frame (≥ ${fmtMs(t.frozenFrameMs)})` : ''}.` : null,
      'Idle frames are counted too, so the share understates jank during scrolling and animation.',
    ].filter(Boolean),
    cause: jsBusy
      ? {text: 'The JS thread also froze on this screen. JS-driven animations and gestures stutter with it.', basis: 'inferred'}
      : {text: 'The JS thread stayed responsive, so the UI thread itself was busy: layout, image decoding, shadows or heavy native views.', basis: 'inferred'},
    recommendations: jsBusy
      ? ['Fix the JS freezes on this screen first.', 'Drive animations on the UI thread (Reanimated worklets or useNativeDriver).']
      : ['Size images to their display size and cache them; avoid large shadows and deeply nested views.', 'Keep lists virtualized and item layouts fixed-size where possible.', 'Profile the UI thread with Android Studio Profiler or Xcode Instruments (Core Animation / Hitches).'],
    validation: `${COMPARE_HINT} Expect dropped frames on ${screen} below ${t.droppedWarnPct}%.`,
    focus: worstVisit ? {start: worstVisit.start, end: worstVisit.end, visit: worstVisit.index} : null,
  });
}

function memoryFindings(screen, visits, t) {
  const list = [];
  for (const scope of ['jsHeap', 'process']) {
    const warn = (scope === 'jsHeap' ? t.heapGrowthWarnMB : t.processGrowthWarnMB) * MB;
    const poor = (scope === 'jsHeap' ? t.heapGrowthPoorMB : t.processGrowthPoorMB) * MB;
    const label = scope === 'jsHeap' ? 'JS heap' : 'Process memory';
    const growing = visits.filter(v => v.memory[scope]?.growth != null && v.memory[scope].growth >= warn);
    if (growing.length) {
      const worst = growing.reduce((top, v) => (v.memory[scope].growth > top.memory[scope].growth ? v : top));
      list.push(finding({
        rule: 'memory-growth',
        category: 'memory',
        screen,
        subject: scope,
        title: `${label} grew ${fmtBytes(worst.memory[scope].growth)} during one visit to ${screen}`,
        severity: worst.memory[scope].growth >= poor ? 'high' : 'medium',
        confidence: growing.length >= 2 ? 'medium' : 'low',
        weight: worst.memory[scope].growth / MB,
        occurrences: {affected: growing.length, of: visits.length},
        evidence: [
          `Lowest sample in the last part of the visit was ${fmtBytes(worst.memory[scope].growth)} above the lowest in the first part, over ${fmtMs(worst.memory[scope].elapsedMs)}.`,
          'Floors are compared, not single samples, so ordinary garbage-collection swings are excluded.',
        ],
        cause: {text: 'Retained data: caches, large responses kept in state, or listeners and timers that are never cleaned up. A later GC may still reclaim it.', basis: 'inferred'},
        recommendations: ['Return cleanup functions from effects; unsubscribe listeners and clear intervals on unmount.', 'Avoid storing large raw responses in global state; keep only what the screen renders.'],
        validation: 'Open and leave the screen 5+ times while recording; the memory floor should return to its starting level.',
        focus: {start: worst.start, end: worst.end, visit: worst.index},
      }));
    }
  }
  return list;
}

/**
 * Memory that keeps rising across the whole recording. Growth is attributed to
 * screens by the floor change from each visit to the next one: a screen that
 * leaks leaves a higher floor behind every time it is visited.
 */
function memoryRatchetFindings(visits, t) {
  const list = [];
  for (const scope of ['jsHeap', 'process']) {
    const warn = (scope === 'jsHeap' ? t.heapGrowthWarnMB : t.processGrowthWarnMB) * MB;
    const poor = (scope === 'jsHeap' ? t.heapGrowthPoorMB : t.processGrowthPoorMB) * MB;
    const label = scope === 'jsHeap' ? 'JS heap' : 'Process memory';
    const sampled = visits.filter(v => v.memory[scope]);
    if (sampled.length < t.ratchetMinVisits * 2) continue;
    const floors = sampled.map(v => v.memory[scope].floor);
    // Any app grows while it warms up and then levels off. A leak keeps growing, so only the second half counts.
    const later = floors.slice(Math.floor(floors.length / 2));
    const k = Math.min(3, Math.floor(later.length / 2));
    const rise = minOf(later.slice(-k)) - minOf(later.slice(0, k));
    const trend = slope(sampled.map(v => {return {x: v.start, y: v.memory[scope].floor}}));
    if (rise < warn || trend == null || trend <= 0) continue;

    const byScreen = new Map();
    for (let i = 0; i < sampled.length - 1; i += 1) {
      const row = byScreen.get(sampled[i].screen) ?? {screen: sampled[i].screen, deltas: []};
      row.deltas.push(floors[i + 1] - floors[i]);
      byScreen.set(row.screen, row);
    }
    const ranked = [...byScreen.values()]
      .filter(row => row.deltas.length >= t.ratchetMinVisits)
      .map(row => {return {...row, mean: sum(row.deltas) / row.deltas.length, rising: row.deltas.filter(d => d > 0).length}})
      .sort((a, b) => b.mean - a.mean);
    const suspect = ranked[0];
    const others = ranked.slice(1);
    const stands = suspect && suspect.mean > 0 && suspect.rising / suspect.deltas.length >= 0.75
      && others.every(row => row.mean < suspect.mean / 2);

    list.push(finding({
      rule: 'memory-ratchet',
      category: 'memory',
      screen: stands ? suspect.screen : null,
      subject: scope,
      title: stands
        ? `${label} keeps growing after visits to ${suspect.screen} (possible leak)`
        : `${label} floor rose ${fmtBytes(rise)} in the second half of the recording (possible leak)`,
      severity: rise >= poor ? 'high' : 'medium',
      confidence: stands && suspect.deltas.length >= 5 ? 'medium' : 'low',
      weight: rise / MB,
      occurrences: stands ? {affected: suspect.rising, of: suspect.deltas.length} : null,
      evidence: [
        `Lowest ${label} sample per visit rose ${fmtBytes(rise)} in the second half of the recording (${sampled.length} visits). The first half is left out because every app grows while it warms up. Floors are compared so GC swings are excluded.`,
        ranked.length ? `Average floor change after each screen's visits: ${ranked.slice(0, 4).map(row => `${row.screen} ${row.mean >= 0 ? '+' : ''}${fmtBytes(row.mean)} (n=${row.deltas.length})`).join(', ')}.` : null,
      ].filter(Boolean),
      cause: stands
        ? {text: `Growth concentrates after ${suspect.screen}: something allocated there survives leaving it, such as a module-level cache, a global listener or a store entry never removed.`, basis: 'inferred'}
        : {text: 'Growth is not concentrated on one screen; it may be a shared cache, a long-lived store, or a leak on several screens.', basis: 'inferred'},
      recommendations: [
        'Check effects for missing cleanup, and module-level arrays or maps that grow per visit.',
        'Take Hermes heap snapshots in React Native DevTools before and after several visits and compare retained objects.',
      ],
      validation: `Repeat the same navigation loop 5+ times in one recording after the fix; the ${label} floor should flatten.`,
      focus: null,
    }));
  }
  return list;
}

function networkFindings(screen, summary, visits, t) {
  const list = [];
  const dupVisits = visits.filter(v => v.network.duplicates.length);
  if (dupVisits.length) {
    const top = dupVisits.flatMap(v => v.network.duplicates.map(d => {return {...d, visit: v}})).sort((a, b) => b.count - a.count)[0];
    const [method, path] = top.key.split(' ');
    list.push(finding({
      rule: 'duplicate-requests',
      category: 'network',
      screen,
      subject: `${method} ${endpoint(path)}`,
      title: `${method} ${endpoint(path)} ran ${top.count} times in one visit`,
      severity: top.count >= 3 ? 'medium' : 'low',
      confidence: 'medium',
      weight: 0,
      occurrences: {affected: dupVisits.length, of: visits.length},
      evidence: [`Identical method and URL (query excluded) requested ${top.count} times during visit ${top.visit.index + 1}; ${plural(dupVisits.length, 'visit')} had repeated calls.`],
      cause: {text: 'An effect re-running on focus or on an unstable dependency, or two components fetching the same data. Query strings are not compared, so these may differ in parameters.', basis: 'inferred'},
      recommendations: ['Fetch once and share the result (a query cache or store), or skip the call when fresh data is present.', 'Check useEffect / useFocusEffect dependency arrays around this call.'],
      validation: `${COMPARE_HINT} Expect one call per visit.`,
      focus: {start: top.visit.start, end: top.visit.end, visit: top.visit.index},
    }));
  }
  const chains = visits.map(v => {return {visit: v, chain: v.network.waterfall}}).filter(row => row.chain);
  if (chains.length) {
    const {visit, chain} = chains.sort((a, b) => b.chain.elapsedMs - a.chain.elapsedMs)[0];
    const saving = chain.elapsedMs - chain.longestMs;
    list.push(finding({
      rule: 'request-waterfall',
      category: 'network',
      screen,
      title: `${chain.calls} requests ran one after another while ${screen} loaded`,
      severity: summary.status.load === 'poor' || summary.status.load === 'warn' ? 'medium' : 'low',
      confidence: 'low',
      weight: saving,
      occurrences: {affected: chains.length, of: visits.length},
      evidence: [
        `Each started within ${fmtMs(t.waterfallGapMs)} of the previous one finishing: ${chain.paths.slice(0, 4).map(p => p.split(' ').map((part, i) => (i ? endpoint(part) : part)).join(' ')).join(' → ')}.`,
        `${fmtMs(chain.elapsedMs)} end to end; the longest call alone took ${fmtMs(chain.longestMs)}.`,
      ],
      cause: {text: `If these requests do not depend on each other's results, running them in parallel would save up to ${fmtMs(saving)}. Timing alone cannot show data dependencies.`, basis: 'inferred'},
      recommendations: [...summary.ledger.filter(row => row.kind === 'request').map(row => `${row.title} (up to ${fmtMs(row.loadPerVisitMs)}). ${row.how}`), 'Start independent requests together (Promise.all) or have the server return the combined data in one call.'],
      validation: `${COMPARE_HINT} Expect a shorter load and overlapping request bars on the timeline.`,
      focus: {start: chain.start, end: chain.end, visit: visit.index},
    }));
  }
  return list;
}

function endpointFindings(endpoints, t) {
  const list = [];
  for (const row of endpoints) {
    if (row.p50 > t.requestPoorMs) {
      list.push(finding({
        rule: 'slow-endpoint',
        category: 'network',
        screen: row.screen,
        subject: row.key,
        title: `${row.key} takes ${fmtMs(row.p50)} (p50)`,
        severity: row.p50 > t.requestCriticalMs ? 'high' : 'medium',
        confidence: row.calls >= 3 ? 'high' : 'medium',
        weight: row.totalMs,
        occurrences: {affected: row.calls, of: row.calls},
        evidence: [`${plural(row.calls, 'call')} from ${row.screens.join(', ')}: p50 ${fmtMs(row.p50)}, ${row.p95 != null ? `p95 ${fmtMs(row.p95)}` : `max ${fmtMs(row.max)}`}. Measured on the device from send to response, so server time, payload and network are combined.`],
        cause: {text: 'Server processing, payload size or connection latency; the device cannot tell these apart.', basis: 'inferred'},
        recommendations: ['Compare with server-side timing for the same endpoint. If the server is fast, reduce the payload (pagination, fields) or the number of round trips.', 'Show cached data first and refresh in the background.'],
        validation: `${COMPARE_HINT} Expect the p50 for ${row.key} under ${fmtMs(t.requestGoodMs)}.`,
        focus: row.slowest ? {start: row.slowest.at - row.slowest.durationMs, end: row.slowest.at} : null,
      }));
    }
    if (row.failed > 0) {
      list.push(finding({
        rule: 'failed-requests',
        category: 'network',
        screen: row.screen,
        subject: row.key,
        title: `${row.key} failed ${row.failed} of ${row.calls} times`,
        severity: row.failed === row.calls ? 'medium' : 'low',
        confidence: 'high',
        weight: 0,
        occurrences: {affected: row.failed, of: row.calls},
        evidence: [`Statuses seen: ${row.statuses.join(', ')} ('none' means no response).`],
        cause: null,
        recommendations: ['Check whether failures trigger retries, error renders or refetch loops on this screen.'],
        validation: 'Record the flow again; the call should succeed or fail once without retries.',
        focus: null,
      }));
    }
  }
  return list;
}

function reducerFindings(reducers, visits, t) {
  const list = [];
  for (const row of reducers) {
    if (row.max <= t.reducerSlowMs) continue;
    list.push(finding({
      rule: 'slow-reducer',
      category: 'state',
      screen: row.screen,
      subject: row.type,
      title: `Reducer for ${row.type} took up to ${fmtMs(row.max)}`,
      severity: row.max > t.reducerPoorMs ? 'medium' : 'low',
      confidence: 'high',
      weight: row.totalMs,
      occurrences: {affected: row.count, of: row.count},
      evidence: [`${plural(row.count, 'dispatch', 'dispatches')}: p50 ${fmtMs(row.p50)}, max ${fmtMs(row.max)}, ${fmtMs(row.totalMs)} in total inside the root reducer.`],
      cause: {text: 'Reducers that deep-clone or copy large collections, or run expensive derivations, block the JS thread for every dispatch.', basis: 'inferred'},
      recommendations: ['Update only the changed slice; avoid cloneDeep and spreading large arrays. Normalize big collections by id.', 'Move derived data into memoized selectors.'],
      validation: `${COMPARE_HINT} Expect ${row.type} under ${fmtMs(t.reducerSlowMs)}.`,
      focus: row.slowest ? {start: row.slowest.at - row.slowest.durationMs, end: row.slowest.at} : null,
    }));
  }
  const stormVisits = visits.filter(v => v.state.storms.count > 0);
  const byScreen = new Map();
  for (const visit of stormVisits) byScreen.set(visit.screen, [...(byScreen.get(visit.screen) ?? []), visit]);
  for (const [screen, rows] of byScreen) {
    const largest = maxOf(rows.map(v => v.state.storms.largest));
    list.push(finding({
      rule: 'dispatch-storm',
      category: 'state',
      screen,
      title: `Bursts of ${largest}+ dispatches within ${fmtMs(t.stormWindowMs)} on ${screen}`,
      severity: 'low',
      confidence: 'medium',
      weight: 0,
      occurrences: {affected: rows.length, of: visits.filter(v => v.screen === screen).length},
      evidence: [`${plural(sum(rows.map(v => v.state.storms.count)), 'burst')} of ${t.stormDispatches} or more dispatches within ${fmtMs(t.stormWindowMs)}.`],
      cause: {text: 'Each dispatch notifies every subscriber; bursts can trigger a re-render per dispatch.', basis: 'inferred'},
      recommendations: ['Combine related updates into one action, or batch them; React 18+ batches inside one event but not across awaits in every case.'],
      validation: `${COMPARE_HINT} Expect fewer dispatches per burst.`,
      focus: null,
    }));
  }
  return list;
}

/** Renders that produced what was already on screen, by replaying the recorded trees without them. */
function wastedRenderFinding(screen, summary, visits, t) {
  const wasted = visits.map(v => v.render.wastedMs).filter(value => value != null);
  if (wasted.length === 0) return null;
  const perVisit = sum(wasted) / wasted.length;
  const total = sum(visits.map(v => sum(v.trees.map(tree => tree.durationMs))));
  const fixes = summary.ledger.filter(row => row.evidence === 'replayed');
  if (perVisit < t.wastedMinMs || fixes.length === 0) return null;
  const share = sum(wasted) / total;
  return finding({
    rule: 'wasted-renders',
    category: 'rendering',
    screen,
    title: `${fmtMs(perVisit)} of render time per visit on ${screen} changed nothing`,
    severity: perVisit >= t.wastedPoorMs ? 'high' : 'medium',
    confidence: recurrence(wasted.filter(value => value >= t.wastedMinMs).length, wasted.length),
    weight: perVisit,
    occurrences: {affected: wasted.filter(value => value > 0).length, of: wasted.length},
    evidence: [
      `Replaying ${plural(sum(visits.map(v => v.trees.length)), 'recorded commit')} without the avoidable renders removes ${fmtPct(share * 100, 0)} of render time.`,
      ...fixes.slice(0, 3).map(row => `${row.title}: ${fmtMs(row.savedPerVisitMs)} per visit. ${row.why}`),
    ],
    cause: {text: 'Components rendered although their own state and context were unchanged and every prop had an equal value.', basis: 'measured'},
    recommendations: fixes.slice(0, 4).map(row => row.how),
    validation: `${COMPARE_HINT} Expect the wasted render time on ${screen} to approach zero.`,
    focus: null,
  });
}

function slowResponseFindings(screen, summary, visits, t) {
  return summary.responses.filter(row => row.worst.durationMs > t.responseGoodMs).map(row => {
    const {worst} = row;
    const late = row.durations.filter(value => value > t.responseGoodMs).length;
    const waiting = worst.delayMs > worst.durationMs / 2;
    const arrived = worst.at - worst.durationMs;
    const own = visits.find(v => v.index === worst.visit);
    const jsBusy = unionLength(own.gaps.map(interval), arrived, arrived + worst.delayMs) >= worst.delayMs / 2;
    return finding({
      rule: 'slow-response',
      category: 'responsiveness',
      screen,
      subject: row.label,
      title: row.label === 'Typing' ? `Typing on ${screen} takes up to ${fmtMs(worst.durationMs)} to show` : `${row.label} takes up to ${fmtMs(worst.durationMs)} to respond`,
      severity: worst.durationMs > t.responsePoorMs ? 'high' : 'medium',
      confidence: recurrence(late, row.durations.length),
      weight: sum(row.durations),
      occurrences: {affected: late, of: row.durations.length},
      evidence: [`Worst case: ${fmtMs(worst.delayMs)} before the handler could run, ${fmtMs(worst.handlerMs)} in the handler, ${fmtMs(worst.durationMs - worst.delayMs - worst.handlerMs)} until the result was mounted. Timed by React Native.`],
      cause: waiting
        ? jsBusy
          ? {text: 'The JS thread was busy when the input arrived, so the handler had to queue.', basis: 'measured'}
          : {text: 'JavaScript was free, yet the event reached it late. That points at the UI thread: a keyboard opening, native layout or a heavy native view.', basis: 'inferred'}
        : {text: 'The time went into handling the input and rendering its result.', basis: 'measured'},
      recommendations: waiting
        ? [jsBusy ? 'Shorten whatever was running just before: a freeze or a long render on this screen.' : 'Look at the UI thread around this moment in Xcode Instruments or Perfetto. The first keyboard after launch is slow on simulators and is not your code.']
        : ['Update less of the tree per input, and move heavy follow-up work into startTransition.'],
      validation: `${COMPARE_HINT} Expect the worst response under ${fmtMs(t.responseGoodMs)}.`,
      focus: {start: worst.at - worst.durationMs, end: worst.at, visit: worst.visit},
    });
  });
}

function coverageFindings(screens) {
  const list = [];
  for (const summary of screens) {
    if (summary.coverage.ready || summary.observedVisits === 0) continue;
    list.push(finding({
      rule: 'missing-ready-marker',
      category: 'coverage',
      screen: summary.screen,
      title: `${summary.screen} does not report when it is ready`,
      severity: 'low',
      confidence: 'high',
      weight: 0,
      occurrences: {affected: summary.observedVisits, of: summary.visits},
      evidence: [`${plural(summary.observedVisits, 'observed visit')} without a useScreenReady call; load time is ${summary.load.estimated.n ? 'estimated' : 'unknown'}.`],
      cause: null,
      recommendations: [`Call useScreenReady('${summary.screen}', isLoaded) where the screen's main content becomes visible.`],
      validation: 'The Screens table shows a measured cold-load p50 for this screen.',
      focus: null,
    }));
  }
  return list;
}

export function buildFindings({screens, visitsByScreen, components, renderCauses, endpoints, reducers, visits, t}) {
  const budget = visits[0]?.frameBudgetMs ?? 1000 / 60;
  const list = [];
  for (const summary of screens) {
    const own = visitsByScreen.get(summary.screen);
    list.push(
      loadFinding(summary.screen, summary, own, t),
      freezeFinding(summary.screen, summary, own, t),
      slowRenderFinding(summary.screen, summary, own, t),
      wastedRenderFinding(summary.screen, summary, own, t),
      ...slowResponseFindings(summary.screen, summary, own, t),
      framesFinding(summary.screen, summary, own, t),
      ...churnFindings(summary.screen, own, t),
      ...memoryFindings(summary.screen, own, t),
      ...networkFindings(summary.screen, summary, own, t),
    );
  }
  list.push(
    ...componentFindings(components, renderCauses, t, budget),
    ...endpointFindings(endpoints, t),
    ...reducerFindings(reducers, visits, t),
    ...memoryRatchetFindings(visits, t),
    ...coverageFindings(screens),
  );
  return list
    .filter(Boolean)
    .sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]
      || CONFIDENCE_RANK[a.confidence] - CONFIDENCE_RANK[b.confidence]
      || b.weight - a.weight)
    .map((row, index) => {return {...row, rank: index + 1}});
}

