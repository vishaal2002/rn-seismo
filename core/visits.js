// Splitting a recording into screen visits, and time-interval helpers.
import {SCREEN_TREE_ID} from './schema.js';

export const ofKind = (events, kind) => events.filter(event => event.kind === kind);
export const treeCommits = events => events.filter(event => event.kind === 'commit' && event.id === SCREEN_TREE_ID);
export const regionCommits = events => events.filter(event => event.kind === 'commit' && event.id !== SCREEN_TREE_ID);

/** The [start, end] of work an event measures. Point events have zero width. */
export function interval(event) {
  switch (event.kind) {
    case 'tree':
    case 'cpu':
    case 'input': return [event.at - event.durationMs, event.at];
    case 'commit': return [event.at - event.actualDuration, event.at];
    case 'request':
    case 'dispatch':
    case 'span': return [event.at - event.durationMs, event.at];
    case 'js-gap': return [event.at - event.gapMs, event.at];
    case 'frames': return [event.at - event.windowMs, event.at];
    default: return [event.at, event.at];
  }
}

export function overlapMs(a, b) {
  return Math.max(0, Math.min(a[1], b[1]) - Math.max(a[0], b[0]));
}

/** Length of the union of intervals, clipped to [from, to]. */
export function unionLength(intervals, from, to) {
  const clipped = intervals
    .map(([start, end]) => [Math.max(start, from), Math.min(end, to)])
    .filter(([start, end]) => end > start)
    .sort((a, b) => a[0] - b[0]);
  let total = 0;
  let reach = from;
  for (const [start, end] of clipped) {
    if (end <= reach) continue;
    total += end - Math.max(start, reach);
    reach = end;
  }
  return total;
}

/**
 * Navigators report the new route from an effect, after React has committed
 * the new screen's mount and run its other effects. Three things that belong
 * to the new screen therefore arrive stamped with the old one: its mount
 * commit, the requests its effects started, and the time all that took.
 *
 * Commits that end within `windowMs` before the navigation, or inside the same
 * uninterrupted block of JavaScript, move to the screen being opened. The
 * visit starts where the first of them started. Requests that began after that
 * moment move too. Returns new arrays; input events are not mutated.
 */
export function attributeTransitions(events, windowMs) {
  const result = [...events];
  const gaps = ofKind(events, 'js-gap').map(interval);
  const navIndexes = [];
  result.forEach((event, index) => {
    if (event.kind === 'navigation' && !SESSION_MARKS.has(event.from)) navIndexes.push(index);
  });
  for (const navIndex of navIndexes) {
    const nav = result[navIndex];
    const block = gaps.find(([from, to]) => from <= nav.at && nav.at <= to);
    const earliest = Math.min(nav.at - windowMs, block ? block[0] : nav.at);
    let start = nav.at;
    for (let index = navIndex - 1; index >= 0 && result[index].at >= earliest; index -= 1) {
      const event = result[index];
      if ((event.kind !== 'commit' && event.kind !== 'tree') || event.screen !== nav.from) continue;
      result[index] = {...event, screen: nav.screen};
      start = Math.min(start, interval(event)[0]);
    }
    if (start === nav.at) continue;
    result[navIndex] = {...nav, at: start};
    for (let index = navIndex + 1; index < result.length; index += 1) {
      const event = result[index];
      if (event.kind !== 'request' || event.screen !== nav.from) continue;
      const [began] = interval(event);
      if (began >= start && began <= nav.at) result[index] = {...event, screen: nav.screen};
    }
  }
  return result.sort((a, b) => a.at - b.at);
}

// Navigation marks the SDK writes when recording starts or the buffer is
// cleared on a screen that is already open: its load was not observed.
const SESSION_MARKS = new Set(['recording', 'clear']);

/**
 * Visits from navigation events. A visit is `observed` only when the
 * navigation into it was recorded; otherwise its load time is unknown.
 * `until` bounds events that still belong to a visit: work that started on a
 * screen (a request) can finish after the user has left it.
 */
export function buildVisits(events, sessionEnd) {
  const navigations = ofKind(events, 'navigation').map(event => {return {at: event.at, screen: event.screen, observed: !SESSION_MARKS.has(event.from), from: event.from}});
  const first = events[0];
  if (first && (navigations.length === 0 || first.at < navigations[0].at)) {
    navigations.unshift({at: first.at, screen: first.screen, observed: false, from: 'joined'});
  }
  const visits = navigations.map((nav, index) => {return {
    index,
    screen: nav.screen,
    start: nav.at,
    end: navigations[index + 1]?.at ?? sessionEnd ?? null,
    open: index === navigations.length - 1,
    observed: nav.observed,
    from: nav.from,
  }});
  visits.forEach((visit, index) => {
    visit.until = visits.slice(index + 1).find(other => other.screen === visit.screen)?.start ?? Infinity;
  });
  return visits;
}

export function visitEvents(events, visit) {
  return events.filter(event => event.screen === visit.screen && event.at >= visit.start && event.at < visit.until);
}

/**
 * A measured load as three stretches that add up to it: until the request it
 * waited for last was sent, until that was answered, and until the screen was
 * ready. Server time is usually the noisiest of the three, so a fix on either
 * side of it shows here before it shows in the total. Null when no request was
 * both sent and answered during the load.
 *
 * `events` is the whole recording, not the visit: a request sent from the tap
 * starts before the navigator names the new screen.
 */
export function loadPhases(events, {from, readyAt}) {
  const last = ofKind(events, 'request').map(interval).filter(([start, end]) => start >= from && end <= readyAt + 1).sort((a, b) => a[1] - b[1]).pop();
  if (!last) return null;
  const [sent, answered] = last;
  return {beforeRequest: sent - from, request: answered - sent, afterRequest: Math.max(0, readyAt - answered)};
}

/**
 * Splits [start, end] into non-overlapping time by priority: rendering, then
 * other blocked JS, then waiting for the network, then nothing measured.
 * Each millisecond is counted once, so the parts add up to the whole.
 * `render` is null when no renders were recorded at all (release builds); they are then part of `js`.
 */
export function partition(events, start, end) {
  const layers = [
    ['render', treeCommits(events).map(interval)],
    ['js', ofKind(events, 'js-gap').map(interval)],
    ['network', ofKind(events, 'request').map(interval)],
  ];
  const cuts = new Set([start, end]);
  for (const [, items] of layers) {
    for (const [a, b] of items) {
      if (a > start && a < end) cuts.add(a);
      if (b > start && b < end) cuts.add(b);
    }
  }
  const points = [...cuts].sort((a, b) => a - b);
  const totals = {render: 0, js: 0, network: 0, idle: 0};
  for (let index = 0; index < points.length - 1; index += 1) {
    const mid = (points[index] + points[index + 1]) / 2;
    const layer = layers.find(([, items]) => items.some(([a, b]) => a <= mid && mid <= b));
    totals[layer ? layer[0] : 'idle'] += points[index + 1] - points[index];
  }
  if (treeCommits(events).length === 0) totals.render = null;
  return totals;
}
