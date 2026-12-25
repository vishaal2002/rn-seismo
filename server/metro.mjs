// Talks to the Metro server the app was loaded from: turns bundle positions
// into source files, and opens them in the developer's editor.
//
// /ingest accepts posts from the LAN, so nothing here uses a host taken from
// them. Only the port is read from a frame, and only this machine is contacted.
import {readFile} from 'node:fs/promises';

const TIMEOUT_MS = 20_000;
const FRAME = /^(?:at\s+)?(.*?)\s*\(?(https?:\/\/[^\s)]+?):(\d+):(\d+)\)?$/;
const NOT_A_CALL_SITE = /\/node_modules\/(react|react-native)\/.*(jsx|React)|jsx-(dev-)?runtime/;

export function parseFrame(line) {
  const match = FRAME.exec(line.trim());
  if (!match) return null;
  const [, methodName, file, lineNumber, column] = match;
  // Hermes prints 1-based columns; source maps are 0-based.
  return {methodName, file, lineNumber: Number(lineNumber), column: Math.max(0, Number(column) - 1)};
}

function metroPort(frames) {
  try {
    return Number(new URL(frames[0].file).port) || 8081;
  } catch {
    return null;
  }
}

/** Source positions for bundle frames, in order. Null when Metro is not reachable. */
export async function symbolicate(frames) {
  const port = frames.length > 0 ? metroPort(frames) : null;
  if (port == null) return null;
  try {
    const response = await fetch(`http://localhost:${port}/symbolicate`, {
      method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({stack: frames}), signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const {stack} = await response.json();
    return Array.isArray(stack) && stack.length === frames.length ? {port, stack} : null;
  } catch {
    return null;
  }
}

const isLibrary = file => typeof file === 'string' && file.includes('/node_modules/');

/** {name: {used, defined}} of raw stack lines to {name: {used, defined, library}} of source positions. */
export async function resolveSources(raw) {
  const jobs = [];
  for (const [name, row] of Object.entries(raw)) {
    for (const place of ['used', 'defined']) {
      for (const line of Array.isArray(row?.[place]) ? row[place] : []) {
        const frame = parseFrame(String(line));
        if (frame) jobs.push({name, place, frame});
      }
    }
  }
  if (jobs.length === 0) return {port: null, sources: {}};
  const result = await symbolicate(jobs.map(job => job.frame));
  if (!result) return null;
  const sources = {};
  jobs.forEach(({name, place}, index) => {
    const found = result.stack[index];
    if (!found?.file || /^https?:/.test(found.file) || NOT_A_CALL_SITE.test(found.file)) return;
    sources[name] ??= {used: null, defined: null, library: false};
    sources[name][place] ??= {file: found.file, line: found.lineNumber, column: found.column};
  });
  // Without a definition, a component used only inside node_modules is a library's own.
  for (const row of Object.values(sources)) row.library = isLibrary((row.defined ?? row.used)?.file);
  return {port: result.port, sources};
}

/** Opens a file in the editor through Metro, the way the red box does. */
export async function openInEditor(port, {file, line}) {
  const response = await fetch(`http://localhost:${port}/open-stack-frame`, {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({file, lineNumber: line ?? 1}), signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`Metro replied ${response.status}`);
}

/** A few lines of source around a position. */
export async function readExcerpt({file, line}, before = 2, after = 4) {
  const lines = (await readFile(file, 'utf8')).split('\n');
  const from = Math.max(1, line - before);
  return {from, line, lines: lines.slice(from - 1, line + after)};
}
