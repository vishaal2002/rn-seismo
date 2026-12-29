import {
  STATUS_RANK, coverage, summarizeComponents, summarizeEndpoints, summarizeReducers, summarizeRenderCauses,
  summarizeScreen, summarizeSpans,
} from './aggregate.js';
import {rankOrigins, heaviest} from './cascade.js';
import {analyzeExperiments, trialsByVisit} from './experiments.js';
import {buildFindings, SEVERITY_RANK} from './findings.js';
import {settleInputs, summarizeInputs} from './inputs.js';
import {buildLedger, wastedPerVisit} from './ledger.js';
import {DEFAULT_REFRESH_HZ, refreshRateOf, visitMetrics} from './metrics.js';
import {SESSION_FORMAT, normalizeSession} from './schema.js';
import {maxOf, percentile, sum} from './stats.js';
import {resolveThresholds} from './thresholds.js';
import {attributeTransitions, buildVisits, interval, ofKind} from './visits.js';

export const TOOL = {name: 'seismo', version: '0.3.0'};

// Stated on every report so a reader never mistakes the numbers for more than they are.
const LIMITS = [
  'React Profiler actualDuration is JS render time. Native layout and drawing are measured only through UI-thread frame timing.',
  'Component timings, render reasons and CPU samples exist only in development builds. Development checks inflate them, so read them as shares and rankings.',
  'Replayed savings assume a fix removes a render completely and changes nothing else. Re-record after the fix; Compare shows what it was really worth.',
  'JS freezes are gaps between requestAnimationFrame callbacks, timed on the JS thread. A freeze can contain several tasks.',
  'Overlap in time between a freeze and instrumented work is evidence, not proof, of cause.',
  'Request time is measured on the device from send to response: server time, payload transfer and network latency combined.',
  'Native frame windows include idle frames, so dropped-frame shares understate jank during scrolling or animation.',
  'Development builds, the debugger connection and CPU sampling hold extra memory. Confirm growth in a release build before hunting a leak.',
  'Debug builds and emulators are slower than release builds on real devices. Compare before/after recordings made the same way rather than reading absolute numbers.',
];

function alreadyNormalized(input) {
  return input?.format === SESSION_FORMAT && Array.isArray(input.events) && input.events.every(e => e && typeof e.kind === 'string');
}

/**
 * Full analysis of one recording. Accepts a raw session (validated here) and
 * returns a JSON-serializable report.
 */
export function analyzeSession(input, options = {}) {
  const t = resolveThresholds(options.thresholds);
  const {session, warnings} = options.trusted && alreadyNormalized(input) ? {session: input, warnings: []} : normalizeSession(input);
  const events = settleInputs(attributeTransitions(session.events, t.navCommitWindowMs));
  const sessionEnd = options.now ?? maxOf(events.map(e => interval(e)[1]));
  const measuredHz = refreshRateOf(events);
  const refreshHz = measuredHz ?? DEFAULT_REFRESH_HZ;

  const measured = buildVisits(events, sessionEnd).map(visit => visitMetrics(visit, events, t, refreshHz));
  const trials = trialsByVisit(events, measured);
  const experiments = analyzeExperiments(events, measured, trials);
  const visits = measured.map(visit => {
    const trial = trials.get(visit.index) ?? null;
    return {
      ...visit, trial,
      // The analyzer slowed this visit down on purpose. It must not count towards how fast the screen loads.
      load: trial?.arm === 'delayed' ? {...visit.load, status: 'held'} : visit.load,
      render: {...visit.render, wastedMs: visit.trees.length ? wastedPerVisit(visit, session.sources) : null},
    };
  });
  // Visits the analyzer interfered with say nothing about how the app normally behaves.
  const natural = own => own.filter(visit => visit.trial?.arm !== 'delayed');
  const heldBack = new Set(visits.filter(visit => visit.trial?.arm === 'delayed').flatMap(visit => visit.requests));
  const visitsByScreen = new Map();
  for (const visit of visits) visitsByScreen.set(visit.screen, [...(visitsByScreen.get(visit.screen) ?? []), visit]);
  const screens = [...visitsByScreen]
    .map(([screen, own]) => {return {
      ...summarizeScreen(screen, own, t),
      ledger: buildLedger(natural(own), events, session.sources, experiments),
      origins: rankOrigins(natural(own), session.sources),
      heaviest: heaviest(natural(own).flatMap(visit => visit.trees), session.sources, natural(own).length),
      responses: summarizeInputs(own),
      experiments: experiments.filter(run => run.screen === screen),
    }})
    .sort((a, b) => STATUS_RANK[a.overall] - STATUS_RANK[b.overall] || (b.load.cold.p50 ?? b.load.estimated.p50 ?? 0) - (a.load.cold.p50 ?? a.load.estimated.p50 ?? 0));
  const components = summarizeComponents(visits, t);
  const renderCauses = summarizeRenderCauses(visits);
  const endpoints = summarizeEndpoints(events.filter(event => !heldBack.has(event)), t);
  const reducers = summarizeReducers(events);
  const findings = buildFindings({screens, visitsByScreen, components, renderCauses, endpoints, reducers, visits, t});
  const startup = ofKind(events, 'startup').pop() ?? null;
  const trees = ofKind(events, 'tree');

  const countBy = (rows, key, keys) => Object.fromEntries(keys.map(k => [k, rows.filter(row => row[key] === k).length]));
  if (!measuredHz) warnings.push(`Display refresh rate was not measured; frame budget assumes ${DEFAULT_REFRESH_HZ} Hz.`);
  if (session.device?.emulator) warnings.push('Recorded on an emulator or simulator: absolute numbers are not representative of devices.');

  return {
    tool: TOOL,
    session: {
      label: session.label,
      recordings: session.recordings ?? 1,
      createdAt: session.createdAt,
      app: session.app,
      device: session.device,
      build: session.build,
      clock: session.clock,
      events: events.length,
      durationMs: events.length ? sessionEnd - events[0].at : 0,
      lost: session.lost,
      overheadMs: session.overheadMs.length ? {p50: percentile(session.overheadMs, 50), max: maxOf(session.overheadMs)} : null,
    },
    thresholds: t,
    refreshHz,
    refreshMeasured: Boolean(measuredHz),
    health: {
      screens: countBy(screens, 'overall', ['good', 'warn', 'poor', 'unknown']),
      findings: countBy(findings, 'severity', Object.keys(SEVERITY_RANK)),
    },
    coverage: coverage(session, screens, visits),
    screens,
    components,
    renderCauses,
    endpoints,
    reducers,
    spans: summarizeSpans(events),
    findings,
    visits,
    experiments,
    startup,
    sources: session.sources,
    signals: session.signals,
    // What reading React's commits cost the app, as a share of the render time it was reading.
    inspection: trees.length ? {ms: sum(trees.map(tree => tree.inspectMs)), renderMs: sum(trees.map(tree => tree.durationMs))} : null,
    warnings,
    limits: LIMITS,
  };
}
