// Joins recordings of the same flow, one per app launch, into one session.
// Each launch starts its own clock, so the recordings are laid end to end.
import {normalizeSession} from './schema.js';
import {maxOf, minOf, sum} from './stats.js';
import {interval} from './visits.js';

/** Longer than any window the analysis looks across, so nothing in one recording touches the next. */
const BETWEEN_MS = 60_000;

const describe = session => `${session.device?.model ?? 'unknown device'}, ${session.build} build`;

/** The same event on the joined clock. Two launches can give their experiments the same id, so those get the recording's number. */
function moved(event, shift, index) {
  const result = {...event, at: event.at + shift};
  if (event.kind === 'commit' && event.startTime != null) result.startTime = event.startTime + shift;
  if (event.kind === 'trial') result.experiment = `${index}:${event.experiment}`;
  return result;
}

export function mergeSessions(inputs, label = null) {
  if (inputs.length === 0) throw new Error('No recordings to join.');
  const read = inputs.map(normalizeSession);
  const warnings = read.flatMap((row, index) => row.warnings.map(text => `Recording ${index + 1}: ${text}`));
  const recorded = read.map(row => row.session).filter(session => session.events.length > 0);
  if (recorded.length === 0) throw new Error('None of the recordings has events.');
  if (recorded.length < read.length) warnings.push(`${read.length - recorded.length} without events left out.`);
  const [first] = recorded;
  // Numbers from different phones or builds do not belong in one sample.
  const odd = recorded.find(session => describe(session) !== describe(first));
  if (odd) throw new Error(`These recordings are not alike: ${describe(first)}, and ${describe(odd)}.`);

  let clock = 0;
  const events = recorded.flatMap((session, index) => {
    const spans = session.events.map(interval);
    const start = minOf(spans.map(([from]) => from));
    const shift = clock - start;
    clock += maxOf(spans.map(([, to]) => to)) - start + BETWEEN_MS;
    const own = session.events.map(event => moved(event, shift, index));
    // Without a navigation at its start, a recording would continue the last screen of the one before.
    const opens = own[0].kind === 'navigation' ? [] : [{kind: 'navigation', at: own[0].at, screen: own[0].screen, from: 'recording'}];
    return [...opens, ...own];
  });

  // Something missing means "did not happen" only when every recording could have seen it.
  const every = name => recorded.every(session => session.signals[name]);
  return {
    warnings,
    session: {
      ...first,
      label: label ?? first.label,
      recordings: sum(recorded.map(session => session.recordings)),
      signals: {commits: every('commits'), inputs: every('inputs'), cpu: every('cpu')},
      sources: Object.assign({}, ...recorded.map(session => session.sources)),
      lost: sum(recorded.map(session => session.lost)),
      overheadMs: recorded.flatMap(session => session.overheadMs),
      events,
    },
  };
}
