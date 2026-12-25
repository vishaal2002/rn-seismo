// The blast map: one commit, top to bottom, each component as wide as the time
// it took. Switching a fix on replays the commit without the renders it
// removes, so the map shrinks by exactly the time that comes back.
import {placeLabel, replay, selfTimes, triggerOf} from '/core/index.js';
import {animate} from '/vendor/anime.js';

import {countTo, el, hint, icon, ms, still} from './dom.js';

const ROW = 31;
const MIN_SHARE = 0.004;
const AVOIDABLE = new Set(['parent', 'unstable', 'unstable-context']);

export function reasonText(node) {
  const keys = node.changed.map(row => row.key).join(', ');
  switch (node.reason) {
    case 'mount': return 'First render. It was not on screen before.';
    case 'state': return `Its own state changed${keys ? ` (${keys})` : ''}.`;
    case 'context': return `A context it reads changed${keys ? ` (${keys})` : ''}.`;
    case 'unstable-context': return `The ${keys} context got a new object with the same contents.`;
    case 'props': return `Received new values${keys ? ` (${keys})` : ''}.`;
    case 'unstable': return `Received the same values as new objects or functions (${keys}).`;
    default: return 'Nothing changed for it. Its parent rendered.';
  }
}

/** Plumbing with one child and no time of its own is left out; its child takes its place. */
function visibleRows(nodes, own, sources) {
  const total = nodes.filter(node => node.parent < 0).reduce((sum, node) => sum + node.ms, 0) || 1;
  const children = nodes.map(() => 0);
  nodes.forEach(node => { if (node.parent >= 0) children[node.parent] += 1; });
  const shown = nodes.map((node, index) => {
    if (node.ms / total < MIN_SHARE) return false;
    if (node.reason === 'state' && !sources[node.name]?.library) return true;
    if (sources[node.name]?.library) return false;
    return own[index] / total >= MIN_SHARE || children[index] > 1;
  });
  return {total, shown};
}

/** Left edge and width of every shown node, as shares of the original commit. */
function layout(nodes, own, shown, renders, total) {
  const kept = nodes.map((_, index) => (renders[index] ? own[index] : 0));
  const inclusive = [...kept];
  for (let index = nodes.length - 1; index >= 0; index -= 1) if (nodes[index].parent >= 0) inclusive[nodes[index].parent] += inclusive[index];
  const cursor = [];
  const depth = [];
  let top = 0;
  return nodes.map((node, index) => {
    const left = node.parent < 0 ? top : cursor[node.parent];
    if (node.parent < 0) top += inclusive[index];
    else cursor[node.parent] += inclusive[index];
    cursor[index] = left;
    const above = node.parent < 0 ? 0 : depth[node.parent];
    depth[index] = above + (shown[index] ? 1 : 0);
    return {left: (left / total) * 100, width: (inclusive[index] / total) * 100, row: above, ms: inclusive[index]};
  });
}

const count = nodes => nodes.reduce((sum, node) => sum + node.count, 0);

function describe(tree, events, nodes, avoidable) {
  const trigger = triggerOf(tree, events);
  const [origin] = tree.origins;
  const wasted = nodes.filter((_, index) => avoidable[index]);
  const steps = [];
  if (trigger) steps.push({text: trigger.kind === 'input' ? `Input on ${trigger.label}` : trigger.label, note: trigger.basis === 'measured' ? 'started it' : 'came just before'});
  if (origin) steps.push({text: origin.hooks.join(', ') || 'update', note: `${tree.mount ? 'mounted' : 'changed'} in ${origin.name}`});
  steps.push({text: `${count(nodes)} components`, note: 'rendered'});
  if (wasted.length) steps.push({text: `${count(wasted)} of them`, note: 'produced what was already there', signal: true});
  return el('ol', {class: 'chain'}, steps.map((step, index) => el('li', {class: step.signal ? 'signal-text' : null}, el('span', {}, el('b', {}, step.text), ' ', step.note), index < steps.length - 1 ? icon('caret-right') : null)));
}

/** Draws the map. Returns the node and `update(fixes)`, which replays without redrawing. */
export function blastMap({tree, events, sources, ledger, fixes, onPick}) {
  const {nodes} = tree;
  const own = selfTimes(nodes);
  const {total, shown} = visibleRows(nodes, own, sources);
  const every = new Set(ledger.filter(row => row.evidence === 'replayed').map(row => row.id));
  const best = replay(nodes, every);
  const avoidable = nodes.map((_, index) => !best[index]);
  const place = active => layout(nodes, own, shown, replay(nodes, new Set([...active].filter(id => every.has(id)))), total);
  let boxes = place(fixes);
  const rowsUsed = Math.max(1, ...boxes.filter((_, index) => shown[index]).map(box => box.row + 1));
  const origins = new Set(tree.origins.map(origin => origin.name));

  const cells = nodes.map((node, index) => {
    if (!shown[index]) return null;
    const box = boxes[index];
    const row = ledger.find(r => r.subject === node.name || (node.reason === 'unstable-context' && node.changed.some(change => change.key === r.subject)));
    const started = origins.has(node.name) && node.reason === 'state';
    const cell = el('button', {
      class: `cell${avoidable[index] ? ' avoidable' : ''}${started ? ' origin' : ''}`, type: 'button',
      style: `left:${box.left}%;width:${box.width}%;top:${box.row * ROW}px`,
      'aria-label': `${node.name}, ${node.count} rendered, ${ms(node.ms)}. ${reasonText(node)}`,
      onclick: () => row && onPick(row.id),
    }, el('span', {}, node.name, node.count > 1 ? el('i', {}, ` x${node.count}`) : null));
    return hint(cell, () => [
      el('b', {}, `${node.name}${node.count > 1 ? ` x${node.count}` : ''}`),
      el('p', {}, `${ms(node.ms)} with everything below it, ${ms(own[index])} by itself.`),
      el('p', {class: avoidable[index] ? 'signal-text' : null}, reasonText(node)),
      AVOIDABLE.has(node.reason) && !avoidable[index] ? el('p', {}, 'It still has to render because of something below or above that a memo cannot skip.') : null,
      node.memo ? el('p', {}, 'It is wrapped in memo.') : null,
      placeLabel(sources[node.name]?.defined) ? el('p', {class: 'mono'}, placeLabel(sources[node.name].defined)) : null,
    ]);
  });

  const now = boxes.reduce((sum, box, index) => (nodes[index].parent < 0 ? sum + box.ms : sum), 0);
  const figure = el('b', {class: 'num'}, ms(now));
  const returned = el('span', {class: 'returned'});
  const setReturned = value => {
    returned.textContent = value >= 0.5 ? `${ms(value)} back` : '';
  };
  setReturned(total - now);
  let current = now;
  const map = shown.some(Boolean) ? el('div', {class: 'map', style: `height:${rowsUsed * ROW}px`}, cells) : null;
  const node = el('div', {class: 'cascade'},
    describe(tree, events, nodes, avoidable),
    el('p', {class: 'cascade-total'}, figure, tree.mount ? ' to render the app for the first time ' : ' of rendering ', returned),
    map,
    tree.folded ? el('p', {class: 'note'}, `${tree.folded} more components are counted inside their parents.`) : null);

  return {
    node,
    update(active) {
      const next = place(active);
      cells.forEach((cell, index) => {
        if (!cell) return;
        const {left, width} = next[index];
        if (Math.abs(boxes[index].left - left) + Math.abs(boxes[index].width - width) < 0.01) return;
        cell.classList.toggle('gone', width < 0.05);
        if (still()) Object.assign(cell.style, {left: `${left}%`, width: `${width}%`});
        else animate(cell, {left: `${left}%`, width: `${width}%`, duration: 480, ease: 'outExpo'});
      });
      boxes = next;
      const after = boxes.reduce((sum, box, index) => (nodes[index].parent < 0 ? sum + box.ms : sum), 0);
      countTo(figure, current, after);
      setReturned(total - after);
      current = after;
    },
  };
}
