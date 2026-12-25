// The list of fixes for a screen. Switching one on previews it everywhere else
// on the page. Opening one shows the code and what to change.
import {placeLabel, placeOf} from '/core/index.js';

import {el, icon, ms, toast} from './dom.js';
import {lines} from './ruler.js';
import {excerpt, openedFile, openInEditor} from './store.js';

const EVIDENCE = {
  replayed: 'Replayed: the recorded commits were run again without these renders.',
  sampled: 'Sampled: Hermes was caught inside this function while the app was stuck.',
  modelled: 'Modelled: the recorded request times, laid out with this request moved.',
};
/** Everything someone, or a coding agent, needs to make the change without this page. */
export async function briefFor(row, screen, report) {
  const target = placeOf(row);
  const code = target ? await excerpt(row.subject, target.place).catch(() => null) : null;
  return [
    `# ${row.title}`,
    '',
    `Screen: ${screen}`,
    target?.at ? `File: ${target.at.file}:${target.at.line}` : null,
    '',
    `Change: ${row.how}`,
    `Evidence: ${row.why}`,
    `Expected: up to ${ms(row.savedPerVisitMs)} less JavaScript or waiting per visit${row.loadPerVisitMs >= 1 ? `, of which ${ms(row.loadPerVisitMs)} is load time` : ''}. ${EVIDENCE[row.evidence]}`,
    '',
    ...(code ? ['```tsx', ...code.lines.map((line, index) => `${String(code.from + index).padStart(4)}  ${line}`), '```', ''] : []),
    'Keep behaviour the same. If the rows below cannot be true for this code, say so instead of forcing the change.',
    row.kind === 'request' ? '- Nothing in the code reads the earlier response to decide whether or how to send this request.' : '- The component gives the same output for equal inputs.',
    '',
    `Check: record the same flow again and compare. Recorded on ${report.session.device?.model ?? 'an unknown device'}, ${report.session.build} build.`,
  ].filter(line => line != null).join('\n');
}

function codeBlock(row) {
  const target = placeOf(row);
  if (!target?.at) return null;
  const box = el('div', {class: 'code'}, el('p', {class: 'mono note'}, placeLabel(target.at)));
  void excerpt(row.subject, target.place).then(code => {
    if (!code) return;
    box.append(el('pre', {}, code.lines.map((line, index) => el('code', {class: code.from + index === code.line ? 'at' : null}, el('i', {}, code.from + index), line || ' ', '\n'))));
  }).catch(() => undefined);
  return box;
}

export function ledgerList({rows, unit, fixes, open, screen, report, onToggle, onOpen}) {
  return el('ol', {class: 'ledger'}, rows.map((row, index) => {
    const on = fixes.has(row.id);
    const expanded = open === row.id;
    const target = placeOf(row);
    const headline = Math.max(row.savedPerVisitMs, row.loadPerVisitMs);
    return el('li', {class: `fix${on ? ' on' : ''}${expanded ? ' open' : ''}`, 'data-fix': row.id},
      el('label', {class: 'switch', title: `Preview this fix (${index + 1})`},
        el('input', {type: 'checkbox', checked: on, 'aria-label': `Preview: ${row.title}`, onchange: () => onToggle(row.id)}), el('span')),
      el('button', {class: 'fix-head', type: 'button', 'aria-expanded': String(expanded), onclick: () => onOpen(expanded ? null : row.id)},
        el('span', {class: 'fix-title'}, row.title), el('span', {class: 'num signal-text'}, ms(headline)), lines(headline, unit),
        el('span', {class: 'note'}, row.evidence, row.confirmed ? ', confirmed by experiment' : '')),
      expanded ? el('div', {class: 'fix-body'},
        el('p', {}, row.how), el('p', {class: 'note'}, row.why), codeBlock(row),
        el('p', {class: 'note'}, EVIDENCE[row.evidence]),
        el('div', {class: 'actions'},
          target?.at && !openedFile() ? el('button', {type: 'button', class: 'quiet', onclick: () => openInEditor(row.subject, target.place).then(() => toast('Opened in your editor.'), error => toast(`Could not open it: ${error.message}`))}, icon('code'), 'Open in editor') : null,
          el('button', {type: 'button', class: 'quiet', onclick: async () => {
            await navigator.clipboard.writeText(await briefFor(row, screen, report));
            toast('Copied. Paste it into your coding agent or a ticket.');
          }}, icon('copy'), 'Copy as task'))) : null);
  }));
}
