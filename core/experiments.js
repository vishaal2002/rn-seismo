// Reads the results of delay experiments. One request was held back on half of
// the visits, chosen at random. Because nothing else differed, a shift in load
// time is caused by the request, not just correlated with it.
import {endpoint} from './format.js';
import {median} from './stats.js';
import {interval, ofKind} from './visits.js';

const RESAMPLES = 2000;

function seededRandom(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Difference of medians with a 95% bootstrap interval. Seeded, so a report is the same every time it is opened. */
export function medianShift(control, delayed) {
  const random = seededRandom(1);
  const draw = values => median(values.map(() => values[Math.floor(random() * values.length)]));
  const shifts = Array.from({length: RESAMPLES}, () => draw(delayed) - draw(control)).sort((a, b) => a - b);
  return {shift: median(delayed) - median(control), low: shifts[Math.floor(RESAMPLES * 0.025)], high: shifts[Math.ceil(RESAMPLES * 0.975) - 1]};
}

const keyOf = request => `${request.method} ${endpoint(request.path)}`;
const MIN_PER_ARM = 3;
/** Timers and clocks round. A request held for 300 ms may be recorded as 299. */
const HELD_SHARE = 0.95;

function verdictOf({low, high}, delayMs) {
  if (low >= delayMs * 0.6) return 'blocks';
  if (high <= delayMs * 0.25) return 'free';
  if (low > delayMs * 0.1) return 'partly';
  return 'unclear';
}

/** Which automated re-open each visit came from, if any. */
export function trialsByVisit(events, visits) {
  const found = new Map();
  for (const trial of ofKind(events, 'trial')) {
    const visit = visits.find(v => v.screen === trial.screen && v.start >= trial.at - 200);
    if (visit) found.set(visit.index, trial);
  }
  return found;
}

/** One result per experiment: does this request hold up the screen, and which requests wait for it? */
export function analyzeExperiments(events, visits, trials = trialsByVisit(events, visits)) {
  const runs = new Map();
  for (const visit of visits) {
    const trial = trials.get(visit.index);
    if (!trial?.request) continue;
    const run = runs.get(trial.experiment) ?? {id: trial.experiment, screen: trial.screen, request: trial.request, delayMs: 0, visits: []};
    run.delayMs = Math.max(run.delayMs, trial.delayMs);
    const requests = events.filter(event => event.kind === 'request' && event.screen === visit.screen && event.at >= visit.start && event.at < visit.until);
    const starts = new Map();
    for (const request of requests) {
      const key = keyOf(request);
      if (!starts.has(key)) starts.set(key, interval(request)[0] - visit.start);
    }
    const target = requests.filter(request => keyOf(request) === trial.request);
    // The delay is only known to have happened when the recording shows the request taking that long.
    const proven = target.some(request => request.durationMs >= trial.delayMs * HELD_SHARE);
    run.visits.push({arm: trial.arm, visit: visit.index, proven, readyMs: visit.load.readyMs ?? null, measured: visit.load.status === 'measured', starts});
    runs.set(trial.experiment, run);
  }

  return [...runs.values()].map(run => {
    const arm = name => run.visits.filter(v => v.arm === name && v.proven && v.readyMs != null);
    const control = arm('control');
    const delayed = arm('delayed');
    const samples = {control: control.map(v => v.readyMs), delayed: delayed.map(v => v.readyMs)};
    const base = {id: run.id, screen: run.screen, request: run.request, delayMs: run.delayMs, samples, measured: run.visits.every(v => v.measured)};
    const unproven = run.visits.filter(v => !v.proven && v.readyMs != null).length;
    if (control.length < MIN_PER_ARM || delayed.length < MIN_PER_ARM) return {...base, verdict: unproven >= MIN_PER_ARM ? 'untested' : 'running', shift: null, low: null, high: null, slackMs: null, waiting: []};
    const result = medianShift(samples.control, samples.delayed);
    const waiting = [...new Set(run.visits.flatMap(v => [...v.starts.keys()]))]
      .filter(key => key !== run.request)
      .map(key => {
        const times = rows => rows.map(v => v.starts.get(key)).filter(value => value != null);
        const a = times(control);
        const b = times(delayed);
        return a.length >= MIN_PER_ARM && b.length >= MIN_PER_ARM ? {request: key, ...medianShift(a, b)} : null;
      })
      .filter(row => row && row.low >= run.delayMs * 0.6)
      .map(row => row.request);
    return {
      ...base, ...result, waiting,
      verdict: verdictOf(result, run.delayMs),
      // How much later it could finish before the screen notices.
      slackMs: Math.max(0, run.delayMs - Math.max(0, result.shift)),
    };
  });
}
