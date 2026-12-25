// What the screen waits for. Timing alone cannot tell which requests matter, so
// each one can be tested: hold it back on random visits and watch the load.
import {endpoint} from '/core/index.js';
import {median} from '/core/stats.js';
import {interval} from '/core/visits.js';

import {el, hint, icon, ms, svg} from './dom.js';

const keyOf = request => `${request.method} ${endpoint(request.path)}`;

/** One row per endpoint, in the order the screen starts them. */
function endpointsOf(visits) {
  const rows = new Map();
  for (const visit of visits.filter(v => v.trial?.arm !== 'delayed')) {
    for (const request of visit.requests) {
      const key = keyOf(request);
      const row = rows.get(key) ?? {key, starts: [], durations: [], failed: 0};
      row.starts.push(interval(request)[0] - visit.start);
      row.durations.push(request.durationMs);
      if (request.status == null || request.status >= 400) row.failed += 1;
      rows.set(key, row);
    }
  }
  return [...rows.values()].map(row => {return {...row, start: median(row.starts), duration: median(row.durations)}}).sort((a, b) => a.start - b.start);
}

/** What the experiment showed, then the measurement behind it. */
function verdictText(run) {
  const by = ms(run.delayMs);
  switch (run.verdict) {
    case 'blocks': return ['The load waits for it.', `Held back ${by}, the screen came ${ms(run.shift)} later.`];
    case 'partly': return ['The load waits for part of it.', `Held back ${by}, the screen came ${ms(run.shift)} later.`];
    case 'free': return ['Speeding it up will not help the load.', `Held back ${by}, the screen was ready at the same time.`];
    case 'unclear': return ['The load varied too much to tell.', `The difference is between ${ms(run.low)} and ${ms(run.high)}. Run more visits.`];
    case 'untested': return ['Not tested.', 'The request did not run on these visits, or could not be held back.'];
    default: return ['Collecting visits.', ''];
  }
}

/** Load time of every visit in the experiment, normal ones above, held-back ones below. */
export function experimentPlot(run) {
  const {control, delayed} = run.samples;
  const all = [...control, ...delayed];
  if (all.length === 0) return null;
  const width = 340;
  const from = 72;
  const low = Math.min(...all);
  const span = Math.max(Math.max(...all) - low, run.delayMs * 1.2, 50);
  const x = value => from + ((value - low) / span) * (width - from - 8);
  const row = (values, y, name, label) => [
    svg('text', {x: 0, y: y + 4}, label),
    values.map(value => hint(svg('circle', {class: `dot ${name}`, cx: x(value), cy: y, r: 4}), () => [el('b', {}, ms(value)), el('p', {}, name === 'control' ? 'Normal visit' : `${run.request} held back ${ms(run.delayMs)}`)])),
    values.length ? svg('path', {class: 'median', d: `M${x(median(values))} ${y - 9}v18`}) : null,
  ];
  return svg('svg', {class: 'plot', viewBox: `0 0 ${width} 48`, role: 'img', 'aria-label': `Normal visits: ${control.map(ms).join(', ')}. Held back: ${delayed.map(ms).join(', ')}.`},
    row(control, 13, 'control', 'Normal'), row(delayed, 35, 'delayed', 'Held back'));
}

export function requestPanel({visits, experiments, pilot, canTest, why, held, onTest, onHeld, onCancel}) {
  const rows = endpointsOf(visits);
  if (rows.length === 0) return el('p', {class: 'note'}, 'No requests on this screen.');
  const end = Math.max(...rows.map(row => row.start + row.duration), 1);
  const running = pilot?.state === 'running' ? pilot : null;
  return el('div', {class: 'requests'},
    el('p', {class: 'prose'}, 'Which of these does the screen actually wait for? A test re-opens the screen 12 times and holds one request back on half the visits, picked at random.'),
    el('label', {class: 'hold'}, 'Hold back by', el('span', {class: 'select'}, el('select', {onchange: event => onHeld(Number(event.target.value)), 'aria-label': 'Hold back by'}, [150, 300, 600, 1000].map(value => el('option', {value, selected: value === held}, ms(value)))), icon('caret-down'))),
    experiments.length ? el('p', {class: 'note'}, 'Each dot is one visit, further right is slower.') : null,
    el('ul', {}, rows.map(row => {
      const run = [...experiments].reverse().find(r => r.request === row.key);
      const testing = running?.request === row.key;
      return el('li', {class: `endpoint ${run?.verdict ?? ''}`},
        el('div', {class: 'endpoint-head'}, el('b', {class: 'mono'}, row.key), el('span', {class: 'num'}, ms(row.duration)),
          testing
            ? el('button', {type: 'button', class: 'quiet', onclick: onCancel}, icon('stop'), `Visit ${running.done + 1} of ${running.of}`)
            : el('button', {type: 'button', class: 'quiet', disabled: !canTest || Boolean(running), title: why, onclick: () => onTest(row.key)}, icon('flask'), run ? 'Test again' : 'Test it')),
        svg('svg', {class: 'offset', viewBox: '0 0 300 8', preserveAspectRatio: 'none', 'aria-hidden': 'true'}, svg('path', {d: `M${(row.start / end) * 300} 4H${((row.start + row.duration) / end) * 300}`})),
        run ? el('div', {class: 'result'}, experimentPlot(run), el('p', {}, el('b', {}, verdictText(run)[0]), ` ${verdictText(run)[1]}`, run.waiting.length ? ` ${run.waiting.join(' and ')} also started later, so ${run.waiting.length > 1 ? 'they wait' : 'it waits'} for this one.` : '')) : null);
    })),
    canTest || running ? null : el('p', {class: 'note'}, why));
}
