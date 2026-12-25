// Time as lines, one line per fixed stretch of it. The same line stands for the
// same time in the headline and in the fix list, so the two can be compared by eye.
import {el, hint, ms} from './dom.js';

const UNITS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];
const MOST_LINES = 125;
const MAJOR_EVERY = 10;

/** How much time one line stands for, so that `longest` still fits. */
export const unitFor = longest => UNITS.find(unit => longest / unit <= MOST_LINES) ?? Math.ceil(longest / MOST_LINES);

/** A plain run of lines for one value. */
export const lines = (value, unit, name = '') => el('span', {class: `lines ${name}`, 'aria-hidden': 'true', style: `--count:${Math.max(1, Math.round(Math.max(0, value) / unit))}`});

/** `total` as a ruler. Each part is time a fix gives back; it takes its lines from the end. */
export function ruler({total, unit, parts, intro}) {
  const count = Math.max(1, Math.round(total / unit));
  let left = count;
  const taken = [];
  for (const part of parts) {
    const size = Math.min(left, Math.round(part.ms / unit));
    if (size === 0) continue;
    left -= size;
    taken.unshift({...part, size});
  }
  let index = 0;
  const draw = size => Array.from({length: size}, (_, place) => el('i', {class: index % MAJOR_EVERY === 0 ? 'major' : null, style: `--at:${index++};--place:${place}`}));
  const kept = draw(left);
  const groups = taken.map(part => ({id: part.id, node: hint(el('span', {class: 'part'}, draw(part.size)), () => [el('b', {}, part.title), el('p', {}, `${ms(part.ms)} of the load.`)])}));
  return {
    node: el('div', {class: `ruler${intro ? ' intro' : ''}`, 'aria-hidden': 'true'}, kept, groups.map(group => group.node)),
    update: fixes => groups.forEach(group => group.node.classList.toggle('gone', fixes.has(group.id))),
  };
}

/** The ruler before there is anything to measure. It moves only while waiting for an app. */
export const idleRuler = waiting => el('div', {class: `ruler idle${waiting ? ' waiting' : ''}`, 'aria-hidden': 'true'}, Array.from({length: 96}, (_, at) => el('i', {class: at % MAJOR_EVERY === 0 ? 'major' : null, style: `--at:${at}`})));
