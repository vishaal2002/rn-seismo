// How long the app took to answer each tap or key.
import {interval, ofKind, treeCommits} from './visits.js';

/** A commit starting this soon after the handler returned is the handler's result. */
const ANSWER_WINDOW_MS = 50;

/**
 * React Native ends an input's duration at the next native mount. When the
 * handler changed nothing on screen, that mount belongs to something later and
 * the wait for it is idle time, so the input ends with its handler instead.
 */
export function settleInputs(events) {
  const inputs = ofKind(events, 'input');
  if (inputs.length === 0) return events;
  const commits = treeCommits(events);
  const settled = new Map(inputs.map(input => {
    const [start] = interval(input);
    const handled = start + input.delayMs + input.handlerMs;
    const answer = commits.find(commit => {
      const [began] = interval(commit);
      return began >= start + input.delayMs - 1 && began <= handled + ANSWER_WINDOW_MS;
    });
    const durationMs = Math.min(input.durationMs, Math.max(input.delayMs + input.handlerMs, answer ? answer.at + ANSWER_WINDOW_MS - start : 0));
    return [input, {...input, at: start + durationMs, durationMs, answered: Boolean(answer)}];
  }));
  return events.map(event => settled.get(event) ?? event).sort((a, b) => a.at - b.at);
}

/** Inputs of one screen grouped by what was tapped, slowest first. Keys count as typing. */
export function summarizeInputs(visits) {
  const rows = new Map();
  for (const visit of visits) {
    for (const input of visit.responses) {
      const label = input.target ?? (input.name.startsWith('key') || input.name === 'input' ? 'Typing' : 'Tap');
      const row = rows.get(label) ?? {label, durations: [], worst: null};
      row.durations.push(input.durationMs);
      if (!row.worst || input.durationMs > row.worst.durationMs) row.worst = {...input, visit: visit.index};
      rows.set(label, row);
    }
  }
  return [...rows.values()].sort((a, b) => b.worst.durationMs - a.worst.durationMs);
}
