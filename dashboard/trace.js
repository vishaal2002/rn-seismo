// The drum: every visit to a screen as one line of paper, all starting at zero.
// The ink swells while JavaScript holds the thread; the taller it gets, the
// longer it held on. Time a fix would give back is drawn in the signal colour.
import {leadCall, savedMs} from '/core/index.js';
import {interval} from '/core/visits.js';

import {el, hint, ms, svg} from './dom.js';

const LANE = 44;
const OPEN_TRACE = 100;
const MAX_OPEN_REQUESTS = 8;
const LEFT = 116;
const RIGHT = 20;
const STEP = 3;
/** A block this long draws at full height. */
const FULL_SWING_MS = 250;
const REQUEST_ROW = 16;
/** Width of one character of the lane labels. */
const CHAR = 6.7;
/** Room for one label on the time axis. */
const TICK_ROOM = 56;

/** Uninterrupted stretches of JavaScript, each with the part that `row.id`s in the ledger would remove. */
export function blocksOf(visit, ledger, fixes) {
  const renderRows = ledger.filter(row => row.evidence === 'replayed').map(row => row.id);
  const every = new Set(renderRows);
  const active = new Set(renderRows.filter(id => fixes.has(id)));
  const spans = [...visit.gaps.map(interval), ...visit.trees.map(interval)].sort((a, b) => a[0] - b[0]);
  const blocks = [];
  for (const [from, to] of spans) {
    const last = blocks[blocks.length - 1];
    if (last && from <= last.to + 1) last.to = Math.max(last.to, to);
    else blocks.push({from, to, trees: [], call: null, recoverable: 0, removed: 0});
  }
  for (const tree of visit.trees) {
    const block = blocks.find(b => tree.at >= b.from && tree.at <= b.to + 1);
    if (!block) continue;
    block.trees.push(tree);
    block.recoverable += savedMs(tree.nodes, every);
    block.removed += savedMs(tree.nodes, active);
  }
  for (const profile of visit.profiles) {
    const call = leadCall(profile.path);
    const block = blocks.find(b => profile.at >= b.from && profile.at <= b.to + 1);
    const row = call && ledger.find(r => r.kind === 'function' && r.subject === call.name);
    if (!block || !row) continue;
    block.call = call;
    block.recoverable += call.totalMs;
    if (fixes.has(row.id)) block.removed += call.totalMs;
  }
  return blocks;
}

/** One stretch as ink strokes. The leading strokes are the time a fix removes. */
function burst(block, x, mid, room) {
  const total = block.to - block.from;
  const left = Math.max(0, total - block.removed);
  const recoverable = Math.min(left, block.recoverable - block.removed);
  const from = x(block.from);
  const width = Math.max(2, x(block.from + left) - from);
  const swing = Math.max(1.5, room * Math.min(1, Math.sqrt(left / FULL_SWING_MS)));
  const count = Math.max(1, Math.round(width / STEP));
  let ink = '';
  let signal = '';
  for (let index = 0; index < count; index += 1) {
    const position = (index + 0.5) / count;
    const height = swing * (0.5 + 0.5 * Math.sin(Math.PI * position) ** 0.5);
    const at = from + index * STEP + 0.75;
    const stroke = `M${at.toFixed(1)} ${(mid - height).toFixed(1)}V${(mid + height).toFixed(1)}`;
    if (position < recoverable / left) signal += stroke;
    else ink += stroke;
  }
  return [ink && svg('path', {class: 'ink', d: ink}), signal && svg('path', {class: 'signal', d: signal})];
}

function describeBlock(block, visit) {
  const wasted = Math.min(block.to - block.from, block.recoverable);
  return [
    el('b', {}, `${ms(block.to - block.from)} without a break`),
    el('p', {}, `Starts ${ms(block.from - visit.start)} into the visit.`),
    block.call ? el('p', {}, `${block.call.name} ran for ${ms(block.call.totalMs)}.`) : null,
    block.trees.length ? el('p', {}, `${block.trees.length === 1 ? 'One commit' : `${block.trees.length} commits`}, ${ms(block.trees.reduce((sum, tree) => sum + tree.durationMs, 0))} of rendering.`) : null,
    wasted >= 1 ? el('p', {class: 'signal-text'}, `${ms(wasted)} of it can be given back.`) : null,
  ];
}

function requestLines(visit, x, expanded, top) {
  const rows = [];
  return visit.requests.map(request => {
    const [from, to] = interval(request);
    let row = expanded ? -1 : rows.findIndex(end => end <= from);
    if (row < 0) row = rows.length;
    rows[row] = to;
    if (row >= (expanded ? MAX_OPEN_REQUESTS : 3)) return null;
    const y = top + row * (expanded ? REQUEST_ROW : 4);
    const path = `M${x(from)} ${y}H${x(to)}`;
    const failed = request.status == null || request.status >= 400;
    const label = `${request.method} ${request.path.replace(/^https?:\/\/[^/]+/, '')}`;
    const group = svg('g', {class: `request${failed ? ' failed' : ''}`},
      svg('path', {d: path}), svg('path', {d: `M${x(from)} ${y - 3}v6M${x(to)} ${y - 3}v6`}),
      expanded ? svg('text', x(to) + 7 + label.length * CHAR > x.right + RIGHT ? {x: x(from) - 7, y: y + 4, 'text-anchor': 'end'} : {x: x(to) + 7, y: y + 4}, `${label}${failed ? ` failed (${request.status ?? 'no response'})` : ''}`) : null,
      svg('path', {class: 'hit', d: path}));
    return hint(group, () => [el('b', {}, label), el('p', {}, `${ms(request.durationMs)}, ${request.status ? `status ${request.status}` : 'no response'}. Waiting costs no JavaScript time.`)]);
  });
}

/** A round step that gives up to eight ticks, fewer when their labels would touch. */
function niceStep(span, width) {
  const most = Math.max(1, Math.min(8, Math.floor(width / TICK_ROOM)));
  const power = 10 ** Math.floor(Math.log10(span / most));
  return [1, 2, 5, 10, 20].map(n => n * power).find(step => span / step <= most);
}

export const loadText = visit => {
  const {load} = visit;
  if (load.status === 'held') return ms(load.readyMs);
  if (load.readyMs != null) return `${load.status === 'estimated' ? 'about ' : ''}${ms(load.readyMs)}`;
  return visit.observed ? 'no load mark' : 'was open';
};

function laneNote(visit) {
  if (visit.trial?.arm === 'delayed') return `held ${ms(visit.trial.delayMs)}`;
  if (visit.load.warm) return 'warm';
  if (visit.open) return 'open now';
  return '';
}

export function drum({visits, ledger, fixes, width, span, selected, onVisit, onBlock}) {
  const loads = visits.map(visit => visit.load.readyMs).filter(value => value != null);
  const longest = span === 'load' && loads.length ? Math.max(...loads) * 1.18 : Math.max(...visits.map(visit => Math.min(visit.durationMs, 15_000)));
  const plot = Math.max(200, width - LEFT - RIGHT);
  const scale = plot / longest;
  const step = niceStep(longest, plot);
  const ticks = [];
  for (let at = 0; at <= longest; at += step) ticks.push(at);
  const lanes = visits.map(visit => {
    const expanded = visit.index === selected;
    const listed = Math.min(MAX_OPEN_REQUESTS, visit.requests.length) * REQUEST_ROW;
    const height = expanded ? listed + OPEN_TRACE : LANE;
    const x = at => LEFT + Math.max(0, Math.min(longest, at - visit.start)) * scale;
    x.right = LEFT + plot;
    const mid = expanded ? listed + 44 : 28;
    const blocks = blocksOf(visit, ledger, fixes).filter(block => block.from - visit.start < longest);
    const sooner = ledger.filter(row => fixes.has(row.id)).reduce((sum, row) => sum + row.loadPerVisitMs, 0);
    const predicted = expanded && sooner >= 1 && visit.load.readyMs != null ? Math.max(0, visit.load.readyMs - sooner) : null;
    const end = Math.min(LEFT + plot, x(visit.end));
    const node = svg('svg', {class: `lane${expanded ? ' open' : ''}`, width, height, role: expanded ? 'group' : 'button', tabindex: expanded ? -1 : 0, 'aria-label': `Visit ${visit.index + 1}, ${loadText(visit)}`},
      svg('rect', {class: 'lane-hit', width, height, rx: 8}),
      svg('path', {class: 'grid', d: ticks.map(at => `M${(LEFT + at * scale).toFixed(1)} 0V${height}`).join('')}),
      svg('text', {class: 'lane-time', x: 12, y: mid + (expanded || !laneNote(visit) ? 5 : -2)}, loadText(visit)),
      svg('text', {class: 'lane-note', x: 12, y: mid + (expanded ? 22 : 12)}, laneNote(visit)),
      svg('path', {class: 'base', d: `M${LEFT} ${mid}H${end}`}),
      requestLines(visit, x, expanded, expanded ? 12 : 6),
      blocks.map(block => {
        const largest = block.trees.reduce((top, tree) => (!top || tree.durationMs > top.durationMs ? tree : top), null);
        const pick = event => {
          event.stopPropagation();
          onBlock(visit, largest);
        };
        const group = svg('g', {class: 'block', tabindex: expanded && largest ? 0 : null, role: expanded && largest ? 'button' : null, 'aria-label': `${ms(block.to - block.from)} of JavaScript, ${ms(block.recoverable)} can be given back`,
          onclick: largest ? pick : null, onkeydown: event => { if (event.key === 'Enter' && largest) pick(event); }},
        burst(block, x, mid, expanded ? 34 : 13),
        svg('rect', {class: 'hit', x: x(block.from) - 3, y: mid - (expanded ? 36 : 15), width: x(block.to) - x(block.from) + 6, height: expanded ? 72 : 30}));
        return hint(group, () => describeBlock(block, visit));
      }),
      visit.load.readyMs != null && visit.load.readyMs <= longest
        ? svg('g', {class: 'ready'}, svg('path', {d: `M${x(visit.start + visit.load.readyMs)} ${mid - (expanded ? 36 : 14)}v${expanded ? 72 : 28}`}), expanded ? svg('text', {x: x(visit.start + visit.load.readyMs) - 1, y: mid + 50}, 'ready') : null)
        : null,
      predicted != null ? svg('g', {class: 'ready predicted'}, svg('path', {d: `M${x(visit.start + predicted)} ${mid - 36}v72`}), svg('text', x(visit.start + predicted) > LEFT + 120 ? {x: x(visit.start + predicted) + 1, y: mid + 50, 'text-anchor': 'end'} : {x: x(visit.start + predicted) - 1, y: mid + 50}, 'ready with fixes')) : null,
      visit.responses.filter(input => input.at - visit.start < longest).map(input => svg('path', {class: 'tap', d: `M${x(input.at - input.durationMs)} ${mid + (expanded ? 34 : 12)}l4 6h-8z`})));
    node.addEventListener('click', () => onVisit(visit));
    node.addEventListener('keydown', event => { if (event.key === 'Enter' && event.target === node) onVisit(visit); });
    return node;
  });
  const axis = svg('svg', {class: 'axis', width, height: 22, 'aria-hidden': 'true'},
    ticks.map(at => svg('g', {}, svg('path', {d: `M${LEFT + at * scale} 0v5`}), at > 0 && at * scale < 72 ? null : svg('text', {x: LEFT + at * scale, y: 17, 'text-anchor': at === 0 ? 'start' : 'middle'}, at === 0 ? 'opened' : ms(at)))));
  const time = el('span', {class: 'num'});
  const cursor = el('div', {class: 'cursor', 'aria-hidden': 'true', hidden: true}, time);
  const node = el('div', {class: 'drum'}, lanes, axis, cursor);
  // One line across every visit, to read the same moment in all of them.
  node.addEventListener('pointermove', event => {
    const at = (event.clientX - node.getBoundingClientRect().left - LEFT) / scale;
    cursor.hidden = at < 0 || at > longest;
    cursor.style.transform = `translateX(${LEFT + at * scale}px)`;
    time.textContent = ms(at);
  });
  node.addEventListener('pointerleave', () => { cursor.hidden = true; });
  return node;
}

/** A thumbnail of one visit for the rail. */
export function sparkTrace(visit, ledger, width = 200, height = 24) {
  const longest = Math.max(1, visit.load.readyMs != null ? visit.load.readyMs * 1.1 : Math.min(visit.durationMs, 4000));
  const x = at => Math.max(0, Math.min(1, (at - visit.start) / longest)) * width;
  return svg('svg', {class: 'spark', viewBox: `0 0 ${width} ${height}`, 'aria-hidden': 'true'},
    svg('path', {class: 'base', d: `M0 ${height / 2}H${width}`}),
    blocksOf(visit, ledger, new Set()).filter(block => block.from - visit.start < longest).map(block => burst(block, x, height / 2, height / 2 - 1)));
}

