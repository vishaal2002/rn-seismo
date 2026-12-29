// Markdown renderings of a report and a comparison, for PR comments and CI logs.
import {fmtBytes, fmtMs, fmtPct} from './format.js';
import {placeLabel, placeOf} from './ledger.js';

const STATUS = {good: '🟢 good', warn: '🟡 attention', poor: '🔴 poor', unknown: '⚪ not measured', na: 'n/a'};
const SEVERITY = {critical: '🔴 critical', high: '🟠 high', medium: '🟡 medium', low: '⚪ low'};
const VERDICT = {regressed: '🔴 regressed', improved: '🟢 improved', inconclusive: '🟡 inconclusive', insufficient: '⚪ too few samples', unchanged: 'unchanged'};

const EXPERIMENT = {blocks: 'the load waits for it', partly: 'the load partly waits for it', free: 'the load does not wait for it', unclear: 'unclear, run more visits', running: 'not enough visits', untested: 'not tested, the request did not run or could not be held back'};

const cell = value => String(value ?? 'n/a').replace(/\|/g, '\\|').replace(/\n/g, ' ');
const table = (header, rows) => [
  `| ${header.join(' | ')} |`,
  `| ${header.map(() => '---').join(' | ')} |`,
  ...rows.map(row => `| ${row.map(cell).join(' | ')} |`),
].join('\n');

function deviceLine(session) {
  const d = session.device;
  if (!d) return 'Device: unknown';
  return `Device: ${d.model} · ${d.platform} ${d.osVersion}${d.emulator ? ' · emulator' : ''} · ${session.build} build${session.recordings > 1 ? ` · ${session.recordings} recordings` : ''}`;
}

const withN = (summary, field = 'p50') => (summary[field] == null ? 'n/a' : `${fmtMs(summary[field])} (n=${summary.n})`);

export function reportToMarkdown(report, {maxFindings = 15} = {}) {
  const out = [];
  out.push(`# Screen performance report${report.session.label ? `: ${report.session.label}` : ''}`);
  out.push('');
  out.push(`${deviceLine(report.session)} · ${report.session.events} events · ${fmtMs(report.session.durationMs)} recorded · refresh ${Math.round(report.refreshHz)} Hz${report.refreshMeasured ? '' : ' (assumed)'}`);
  out.push('');
  const h = report.health;
  out.push(`**Screens:** ${h.screens.poor} poor · ${h.screens.warn} need attention · ${h.screens.good} good · ${h.screens.unknown} not measured  `);
  out.push(`**Findings:** ${h.findings.critical} critical · ${h.findings.high} high · ${h.findings.medium} medium · ${h.findings.low} low`);
  if (report.warnings.length) {
    out.push('');
    for (const warning of report.warnings) out.push(`> ⚠️ ${warning}`);
  }

  for (const screen of report.screens.filter(s => s.ledger.length > 0)) {
    out.push('', `## What to fix on ${screen.screen}`, '');
    out.push(table(
      ['Fix', 'Saves per visit', 'Of which load', 'Basis', 'Where'],
      screen.ledger.map(row => [row.title, `up to ${fmtMs(row.savedPerVisitMs)}`, fmtMs(row.loadPerVisitMs), row.evidence, row.ownerUnknown ? 'unknown, may be a library' : placeLabel(placeOf(row)?.at) ?? '']),
    ));
    for (const row of screen.ledger) out.push('', `**${row.title}** ${row.how} ${row.why}`);
  }
  if (report.experiments.length) {
    out.push('', '## Experiments', '');
    out.push(table(
      ['Request held back', 'By', 'Screen became later by', '95% interval', 'Result', 'Requests that waited for it'],
      report.experiments.map(run => [run.request, fmtMs(run.delayMs), fmtMs(run.shift), run.low == null ? 'n/a' : `${fmtMs(run.low)} to ${fmtMs(run.high)}`, EXPERIMENT[run.verdict], run.waiting.join(', ')]),
    ));
  }

  out.push('', '## Prioritized findings', '');
  if (report.findings.length === 0) out.push('Nothing crossed a threshold. Check coverage below before concluding the app is fast.');
  for (const f of report.findings.slice(0, maxFindings)) {
    out.push(`### ${f.rank}. ${f.title}`);
    out.push(`${SEVERITY[f.severity]} · confidence ${f.confidence} · ${f.category}${f.occurrences ? ` · ${f.occurrences.affected} of ${f.occurrences.of}` : ''}`);
    out.push('');
    out.push('**Evidence (measured)**');
    for (const line of f.evidence) out.push(`- ${line}`);
    if (f.cause) out.push('', `**Probable cause (${f.cause.basis})** ${f.cause.text}`);
    out.push('', '**Recommendations**');
    for (const line of f.recommendations) out.push(`- ${line}`);
    out.push('', `**Validate the fix** ${f.validation}`, '');
  }
  if (report.findings.length > maxFindings) out.push(`…and ${report.findings.length - maxFindings} more in the JSON report.`, '');

  out.push('## Screens', '');
  out.push(table(
    ['Screen', 'Health', 'Visits', 'Cold load p50', 'Cold load p95', 'Slowest render p50', 'JS blocked p50', 'Worst freeze', 'Dropped frames'],
    report.screens.map(s => [
      s.screen, STATUS[s.overall], s.visits, withN(s.load.cold), s.load.cold.p95 == null ? 'n/a' : fmtMs(s.load.cold.p95),
      withN(s.render.slowest), fmtMs(s.js.blocked.p50), fmtMs(s.js.worstGap.max), s.frames ? fmtPct(s.frames.droppedPct) : 'n/a',
    ]),
  ));

  if (report.components.length) {
    out.push('', '## Components (<Profiled> regions)', '');
    out.push(table(
      ['Component', 'Screens', 'Renders', 'Mounts', 'p50', 'p95', 'Max', 'Total', 'Over budget'],
      report.components.slice(0, 15).map(c => [c.id, c.screens.join(', '), c.renders, c.mounts, fmtMs(c.p50), fmtMs(c.p95), fmtMs(c.max), fmtMs(c.totalMs), c.overBudget]),
    ));
  }
  if (report.renderCauses.length) {
    out.push('', '## Re-render causes (useWhyRender)', '');
    out.push(table(
      ['Component', 'Screen', 'Renders', 'Avoidable', 'No changes', 'Identity only'],
      report.renderCauses.slice(0, 15).map(c => [c.component, c.screen, c.renders, c.avoidable, c.reasons['no-changes'], c.reasons['identity-only']]),
    ));
  }
  if (report.endpoints.length) {
    out.push('', '## Network', '');
    out.push(table(
      ['Endpoint', 'Calls', 'p50', 'p95', 'Max', 'Failed'],
      report.endpoints.slice(0, 15).map(e => [e.key, e.calls, fmtMs(e.p50), fmtMs(e.p95), fmtMs(e.max), e.failed]),
    ));
  }

  out.push('', '## Data coverage', '');
  out.push(table(['Signal', 'Coverage', 'Detail', 'To improve'], report.coverage.map(c => [c.label, c.status, c.value, c.status === 'full' ? '' : c.improve])));
  out.push('', '## Limits', '');
  for (const line of report.limits) out.push(`- ${line}`);
  out.push('');
  return out.join('\n');
}

function fmtValue(value, unit) {
  if (value == null) return 'n/a';
  if (unit === '%') return fmtPct(value);
  if (unit === 'bytes') return fmtBytes(value);
  return fmtMs(value);
}

export function compareToMarkdown(cmp, {showUnchanged = false} = {}) {
  const out = [];
  out.push(`# Performance comparison: ${cmp.before.label ?? 'before'} → ${cmp.after.label ?? 'after'}`);
  out.push('');
  out.push(`**${cmp.passed ? '✅ No significant regressions' : `❌ ${cmp.counts.regressed} significant regression${cmp.counts.regressed === 1 ? '' : 's'}`}** · ${cmp.counts.improved} improved · ${cmp.counts.inconclusive} inconclusive · ${cmp.counts.insufficient} with too few samples`);
  if (cmp.before.recordings > 1 || cmp.after.recordings > 1) out.push('', `Recordings: ${cmp.before.recordings} before, ${cmp.after.recordings} after.`);
  for (const note of cmp.comparable) out.push(`> ⚠️ ${note}`);
  out.push('');
  const rows = cmp.rows.filter(row => showUnchanged || row.verdict !== 'unchanged');
  if (rows.length) {
    out.push(table(
      ['Verdict', 'Scope', 'Subject', 'Metric', 'Before p50', 'After p50', 'Δ', 'p-value', 'n'],
      rows.map(row => [
        VERDICT[row.verdict], row.scope, row.subject, row.label, fmtValue(row.p50Before, row.unit), fmtValue(row.p50After, row.unit),
        row.delta == null ? 'n/a' : `${row.delta > 0 ? '+' : ''}${fmtValue(row.delta, row.unit)}${row.relative == null ? '' : ` (${row.relative > 0 ? '+' : ''}${fmtPct(row.relative * 100, 0)})`}`,
        row.p == null ? 'n/a' : row.p < 0.001 ? '<0.001' : row.p.toFixed(3), `${row.nBefore} → ${row.nAfter}`,
      ]),
    ));
  } else {
    out.push('No metric changed materially.');
  }
  if (cmp.predictions.length) {
    out.push('', '## Prediction and result');
    for (const row of cmp.predictions) out.push(`- **${row.screen}** loads ${fmtMs(row.measuredMs)} sooner. Predicted: ${fmtMs(row.predictedMs)}, for: ${row.done.join('; ')}.`);
  }
  const {added, resolved} = cmp.findings;
  if (added.length || resolved.length) {
    out.push('', '## Findings');
    for (const f of added) out.push(`- 🆕 ${SEVERITY[f.severity]} ${f.title}`);
    for (const f of resolved) out.push(`- ✅ resolved: ${f.title}`);
  }
  out.push('', '_Regressed/improved require a material change (absolute and relative floors) and p < 0.05 (Mann-Whitney U). "Inconclusive" means a material change that could be noise: record more runs._', '');
  return out.join('\n');
}
