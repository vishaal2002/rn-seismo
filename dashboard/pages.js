// The pages beside the screen view: first run, comparing recordings, and what
// a recording can and cannot tell you.
import {fmtBytes, fmtPct} from '/core/index.js';
import {median} from '/core/stats.js';

import {el, figure, hint, icon, ms, svg, toast} from './dom.js';
import {idleRuler, lines, unitFor} from './ruler.js';

const SETUP = `import {Seismo} from 'rn-seismo';

<Seismo navigation={navigationRef}>
  <NavigationContainer ref={navigationRef}>
    ...
  </NavigationContainer>
</Seismo>`;

export function firstRun({connected, screen, onSample}) {
  const sample = el('button', {type: 'button', class: 'quiet', onclick: onSample}, icon('play'), 'Explore a sample');
  if (connected) {
    return el('section', {class: 'first'},
      idleRuler(false),
      el('div', {class: 'first-body alone'}, el('div', {class: 'first-text'},
        el('h1', {}, 'The app is connected. Nothing recorded yet.'),
        el('p', {class: 'prose'}, `Press Record at the top, then use the app the way your users do. Open the slow screen a few times: one visit is an anecdote, five are a measurement.${screen ? ` You are on ${screen} now.` : ''}`),
        el('div', {class: 'actions'}, sample))));
  }
  return el('section', {class: 'first'},
    idleRuler(true),
    el('div', {class: 'first-body'},
      el('div', {class: 'first-text'},
        el('h1', {}, 'Waiting for your app.'),
        el('p', {class: 'prose'}, 'Wrap the app once and reload it. Components, requests, taps and pauses are picked up without marking anything.'),
        el('div', {class: 'actions'},
          el('button', {type: 'button', class: 'primary', onclick: () => navigator.clipboard.writeText(SETUP).then(() => toast('Copied.'))}, icon('copy'), 'Copy setup'),
          sample),
        el('p', {class: 'note'}, 'The sample is a real recording of the example app in this package, made on an iOS simulator.')),
      el('div', {class: 'code sheet'}, el('pre', {}, SETUP))));
}

const format = unit => value => (unit === 'bytes' ? fmtBytes(value) : unit === '%' ? fmtPct(value) : ms(value));

/** Every measurement before and after, on one scale. */
function strip({samples, unit}) {
  const {before, after} = samples;
  const all = [...before, ...after];
  const width = 320;
  const low = Math.min(...all, 0);
  const high = Math.max(...all);
  const x = value => 6 + ((value - low) / (high - low || 1)) * (width - 12);
  const dots = (values, y, name) => [
    values.map(value => svg('circle', {class: `dot ${name}`, cx: x(value), cy: y, r: 3.5})),
    values.length ? svg('path', {class: 'median', d: `M${x(median(values))} ${y - 7}v14`}) : null,
  ];
  const node = svg('svg', {class: 'plot', viewBox: `0 0 ${width} 38`, role: 'img', 'aria-label': `Before ${before.length} values, after ${after.length} values`}, dots(before, 10, 'control'), dots(after, 28, 'delayed'));
  return hint(node, () => [el('p', {}, `Before: ${format(unit)(median(before))} median of ${before.length}`), el('p', {}, `After: ${format(unit)(median(after))} median of ${after.length}`)]);
}

/** What the baseline said the finished fixes were worth, and what they were. */
function prediction({screen, done, left, predictedMs, measuredMs}) {
  const longest = Math.max(predictedMs, measuredMs, 1);
  const unit = unitFor(longest * 2);
  const bar = (label, value, name) => el('div', {}, el('p', {}, el('span', {class: 'note'}, label), el('b', {class: 'num'}, figure(value))), value > 0 ? lines(value, unit, name) : null);
  return el('section', {class: 'prediction sheet'},
    el('div', {}, el('h2', {}, `${screen}: predicted and real`),
      el('p', {class: 'note'}, `Load time given back by ${done.length === 1 ? 'the fix that is' : `the ${done.length} fixes that are`} no longer on the list${left ? `. ${left} ${left === 1 ? 'is' : 'are'} still on it` : ''}. Each line is ${ms(unit)}.`)),
    el('ul', {class: 'note'}, done.map(title => el('li', {}, icon('check'), title))),
    el('div', {class: 'bars', style: `--of:${Math.max(1, Math.round(longest / unit))}`}, bar('Predicted', predictedMs, 'guess'), bar('Measured', measuredMs, 'fact')));
}

const VERDICT = {regressed: 'Worse', improved: 'Better', inconclusive: 'Could be noise', insufficient: 'Too few visits', unchanged: 'Same'};

export function comparePage({comparison, baseline, onBaseline, onKeep, onDrop, onSample, hasReport}) {
  const pick = el('label', {class: 'button quiet'}, icon('folder-open'), 'Open baseline', el('input', {type: 'file', accept: '.json', multiple: true, class: 'visually-hidden', onchange: event => onBaseline(event.target.files)}));
  if (!comparison) {
    return el('section', {class: 'first'}, el('div', {class: 'first-body alone'}, el('div', {class: 'first-text'},
      el('h1', {}, 'Did the fix work?'),
      el('p', {class: 'prose'}, 'Keep the recording you have as the baseline. Change the code, record the same flow again, and come back here. A change is only called better or worse when it is larger than the noise between visits.'),
      el('div', {class: 'actions'},
        onSample
          ? el('button', {type: 'button', class: 'primary', onclick: onSample}, icon('git-diff'), 'Compare with the fixed sample')
          : el('button', {type: 'button', class: 'primary', disabled: !hasReport, onclick: onKeep}, icon('git-diff'), 'Keep as baseline'), pick))));
  }
  const told = comparison.rows.filter(row => row.verdict !== 'unchanged');
  const subjects = [...new Set(told.map(row => row.subject))];
  const {improved, regressed} = comparison.counts;
  return el('section', {class: 'page'},
    el('header', {class: 'page-head'}, el('h1', {}, regressed ? `${improved ? `${improved} measurement${improved > 1 ? 's' : ''} better, ` : ''}${regressed} worse` : improved ? `${improved} measurement${improved > 1 ? 's' : ''} better, none worse` : 'No change larger than the noise'),
    el('p', {class: 'prose'}, `Baseline: ${baseline.name}. Hollow dots are the baseline, solid dots are now, the line is the median.`),
    el('div', {class: 'actions'}, pick, el('button', {type: 'button', class: 'quiet', onclick: onDrop}, icon('x'), 'Remove baseline')),
      comparison.comparable.map(note => el('p', {class: 'warning'}, note))),
    comparison.predictions.map(prediction),
    subjects.map(subject => el('section', {class: 'split'}, el('h2', {}, subject), el('ul', {class: 'comparisons'}, told.filter(row => row.subject === subject).map(row => {
      const show = format(row.unit);
      return el('li', {class: row.verdict},
        el('div', {}, el('b', {}, row.label), el('span', {class: 'verdict'}, VERDICT[row.verdict])),
        strip(row),
        el('p', {class: 'num change'}, el('span', {}, show(row.p50Before)), icon('arrow-right'), el('span', {class: 'visually-hidden'}, 'to'), el('b', {}, show(row.p50After)), row.p != null ? el('span', {class: 'note'}, `p ${row.p < 0.001 ? 'below 0.001' : `= ${row.p.toFixed(3)}`}`) : null));
    })))),
    el('p', {class: 'note'}, `${comparison.counts.unchanged} ${told.length ? 'other ' : ''}measurements did not change enough to matter.`));
}

const clock = value => (value < 60_000 ? ms(value) : `${Math.floor(value / 60_000)} min ${Math.round((value % 60_000) / 1000)} s`);

export function qualityPage({report, live}) {
  const {session, inspection, startup} = report;
  const facts = [
    ['Device', session.device ? `${session.device.model}, ${session.device.platform} ${session.device.osVersion}${session.device.emulator ? ', simulator' : ''}` : 'Unknown'],
    ['Build', session.build],
    ['Recorded', `${clock(session.durationMs)}, ${session.events} events`],
    ['Events lost', session.lost ? `${session.lost}, so totals can miss work` : 'None'],
    ['App start', startup ? `${ms(startup.totalMs)} from native start to JavaScript ready` : 'Not reported by this platform'],
    ['Cost of reading commits', inspection ? `${ms(inspection.ms)} for ${ms(inspection.renderMs)} of rendering (${fmtPct((inspection.ms / Math.max(1, inspection.renderMs)) * 100)})` : 'n/a'],
    ['Cost of sending events', session.overheadMs ? `${ms(session.overheadMs.p50)} per batch, ${ms(session.overheadMs.max)} at worst` : 'n/a'],
    ['CPU sampling', live ? {sampling: 'On, through Metro', unavailable: 'Off. Metro or Hermes was not reachable', off: 'Starts with the next recording'}[live.cpu] : report.signals.cpu ? 'Was on' : 'Was off'],
  ];
  return el('section', {class: 'page'},
    el('header', {class: 'page-head'}, el('h1', {}, 'What this recording can tell you'),
      report.warnings.map(text => el('p', {class: 'warning'}, text))),
    el('section', {class: 'split'}, el('h2', {}, 'The recording'), el('dl', {class: 'facts'}, facts.map(([name, value]) => el('div', {}, el('dt', {}, name), el('dd', {}, value))))),
    el('section', {class: 'split'}, el('h2', {}, 'Measured, and not'), el('ul', {class: 'coverage'}, report.coverage.map(row => el('li', {class: row.status}, el('b', {}, row.label), el('span', {}, row.value), row.status === 'full' ? null : el('p', {class: 'note'}, row.improve))))),
    el('section', {class: 'split'}, el('h2', {}, 'How to read the numbers'), el('ul', {class: 'limits'}, report.limits.map(text => el('li', {}, text)))));
}
