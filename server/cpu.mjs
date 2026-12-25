// Names the functions behind a freeze. Hermes can sample its own call stack,
// and Metro proxies the debugger connection that turns sampling on, so this
// needs nothing in the app. Without Metro or Hermes the recording still works;
// freezes just stay unnamed.
//
// Hermes stamps samples with the clock behind performance.now(), which is what
// the SDK stamps events with, so the two line up without calibration.
import {setTimeout as sleep} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

import {symbolicate} from './metro.mjs';

const REPLY_TIMEOUT_MS = 8000;
const ATTACH_TIMEOUT_MS = 3000;
// A freshly started app reports to Seismo before Metro lists it as debuggable.
const ATTACH_ATTEMPTS = 6;
const ATTACH_RETRY_MS = 1000;
const MIN_SAMPLES = 3;
const MAX_FUNCTIONS = 8;
const MAX_PATH = 12;
// Everything React does for a render or commit runs under this call. Effects do not.
const RENDER_ENTRY = /^performWorkOnRoot/;
// React records a stack per element in development builds only.
const DEV_ONLY = '[Host Function] createTask';
const OWN_SOURCE = fileURLToPath(new URL('../src/', import.meta.url));
/** A call that holds this share of its caller's time is the reason the caller is slow. */
const DOMINANT_SHARE = 0.5;

/** Opens a debugger connection to the app whose SDK reported `runId`. Null when there is none. */
export async function attachProfiler(port, runId) {
  let targets;
  try {
    const response = await fetch(`http://localhost:${port}/json/list`, {signal: AbortSignal.timeout(ATTACH_TIMEOUT_MS)});
    targets = await response.json();
  } catch {
    return null;
  }
  for (const target of Array.isArray(targets) ? targets : []) {
    // Metro's own address may name another host; only its path and query are used.
    let url;
    try {
      const {pathname, search} = new URL(target.webSocketDebuggerUrl);
      url = `ws://localhost:${port}${pathname}${search}`;
    } catch {
      continue;
    }
    const link = await connect(url, `http://localhost:${port}`);
    if (!link) continue;
    const reply = await link.send('Runtime.evaluate', {expression: 'globalThis.__SEISMO_RUN_ID__', returnByValue: true});
    if (reply?.result?.value === runId) return link;
    link.close();
  }
  return null;
}

function connect(url, origin) {
  return new Promise(resolve => {
    const socket = new WebSocket(url, {headers: {Origin: origin}});
    const waiting = new Map();
    let nextId = 0;
    const settleAll = () => {
      for (const done of waiting.values()) done(null);
      waiting.clear();
      resolve(null);
    };
    socket.onmessage = event => {
      const message = JSON.parse(event.data);
      waiting.get(message.id)?.(message.error ? null : message.result);
    };
    socket.onerror = settleAll;
    socket.onclose = settleAll;
    socket.onopen = () => resolve({
      get open() { return socket.readyState === WebSocket.OPEN; },
      close: () => socket.close(),
      /** The result, or null when the runtime refused, closed or did not answer. */
      send: (method, params = {}) => new Promise(done => {
        if (socket.readyState !== WebSocket.OPEN) return done(null);
        nextId += 1;
        const id = nextId;
        const timer = setTimeout(() => waiting.get(id)?.(null), REPLY_TIMEOUT_MS);
        waiting.set(id, result => {
          clearTimeout(timer);
          waiting.delete(id);
          done(result);
        });
        socket.send(JSON.stringify({id, method, params}));
        return undefined;
      }),
    });
  });
}

/** The stacks sampled inside [from, to] (ms), outermost call first. Null when sampling did not cover it. */
export function stacksWithin(profile, from, to) {
  const nodes = new Map(profile.nodes.map(node => [node.id, node]));
  const parents = new Map(profile.nodes.flatMap(node => (node.children ?? []).map(child => [child, node.id])));
  const stacks = [];
  let at = profile.startTime / 1000;
  profile.samples.forEach((id, index) => {
    at += profile.timeDeltas[index] / 1000;
    const next = at + (profile.timeDeltas[index + 1] ?? 0) / 1000;
    const ms = Math.min(next, to) - Math.max(at, from);
    if (ms <= 0) return;
    const frames = [];
    for (let up = id; up != null; up = parents.get(up)) {
      const frame = nodes.get(up)?.callFrame;
      // The root alone means the engine was not running JavaScript.
      if (frame && frame.functionName !== '[root]') frames.unshift(frame);
    }
    if (frames.length > 0) stacks.push({ms, frames});
  });
  return stacks.length >= MIN_SAMPLES ? stacks : null;
}

/** Hermes names the body of an async function `?anon_0_load` when the function itself is called `load`. */
export function readableName(functionName) {
  const [, asyncName] = /^\?anon_\d+_(.*)$/.exec(functionName) ?? [];
  if (asyncName) return `${asyncName} (async)`;
  return functionName && asyncName === undefined ? functionName : '(anonymous)';
}

const positionOf = frame => `${frame.url}:${frame.lineNumber}:${frame.columnNumber}`;
const isOwn = file => file.startsWith(OWN_SOURCE);

async function resolveFrames(stacks) {
  const wanted = new Map();
  for (const {frames} of stacks) for (const frame of frames) if (/^https?:/.test(frame.url)) wanted.set(positionOf(frame), frame);
  const result = await symbolicate([...wanted.values()].map(frame => {
    return {methodName: frame.functionName, file: frame.url, lineNumber: frame.lineNumber, column: Math.max(0, frame.columnNumber - 1)};
  }));
  const places = new Map([...wanted.keys()].map((key, index) => [key, result?.stack[index]]));
  return frame => {
    const place = places.get(positionOf(frame));
    const file = place?.file && !/^https?:/.test(place.file) ? place.file : null;
    const name = readableName(frame.functionName);
    return {
      // Hermes reports the line being run, not where the function starts, so one function has many positions.
      id: name === '(anonymous)' ? `${file}:${place?.lineNumber}` : `${file}:${name}`,
      name, file, line: file ? place.lineNumber : null,
      // Host functions and engine internals have no file, so they are never the app's code.
      library: !file || file.includes('/node_modules/') || isOwn(file),
      devOnly: name === DEV_ONLY || Boolean(file && isOwn(file)),
    };
  };
}

/** Functions by time, and the chain of the app's calls behind most of the time spent outside React rendering. */
export function summarizeStacks(stacks, resolve) {
  const rows = new Map();
  const root = {children: new Map(), ms: 0};
  let renderMs = 0;
  let devMs = 0;
  for (const {ms, frames} of stacks) {
    const calls = frames.map(resolve);
    const rendering = calls.some(call => call.library && RENDER_ENTRY.test(call.name));
    if (rendering) renderMs += ms;
    if (calls.some(call => call.devOnly)) devMs += ms;
    calls.forEach((call, index) => {
      const row = rows.get(call.id) ?? {...call, selfMs: 0, totalMs: 0, renderMs: 0, lines: new Map()};
      rows.set(call.id, row);
      if (index === calls.length - 1) row.selfMs += ms;
      // A recursive call is already inside its outer call.
      if (calls.findIndex(other => other.id === call.id) !== index) return;
      row.totalMs += ms;
      if (rendering) row.renderMs += ms;
      row.lines.set(call.line, (row.lines.get(call.line) ?? 0) + ms);
    });
    if (rendering) continue;
    let level = root;
    root.ms += ms;
    for (const call of calls.filter(row => !row.library)) {
      if (!level.children.has(call.id)) level.children.set(call.id, {id: call.id, children: new Map(), ms: 0});
      level = level.children.get(call.id);
      level.ms += ms;
    }
  }
  for (const row of rows.values()) row.line = [...row.lines].reduce((best, entry) => (entry[1] > best[1] ? entry : best))[0];
  const path = [];
  for (let level = root; level.children.size > 0 && path.length < MAX_PATH;) {
    const heaviest = [...level.children.values()].reduce((best, child) => (child.ms > best.ms ? child : best));
    if (heaviest.ms < level.ms * DOMINANT_SHARE) break;
    path.push({...rows.get(heaviest.id), totalMs: heaviest.ms});
    level = heaviest;
  }
  return {rows: [...rows.values()], path, renderMs, devMs};
}

const publicRow = ({name, file, line, selfMs, totalMs, renderMs, library}) => {
  return {name, file, line, selfMs, totalMs, renderMs, library};
};

/** Names what ran inside each gap, as `cpu` events. */
export async function explainGaps(profile, gaps) {
  const covered = gaps
    .map(gap => {return {gap, stacks: stacksWithin(profile, gap.at - gap.gapMs, gap.at)}})
    .filter(row => row.stacks);
  if (covered.length === 0) return [];
  const resolve = await resolveFrames(covered.flatMap(row => row.stacks));
  return covered.map(({gap, stacks}) => {
    const {rows, path, renderMs, devMs} = summarizeStacks(stacks, resolve);
    const mine = rows.filter(row => !row.library).sort((a, b) => b.totalMs - a.totalMs).slice(0, MAX_FUNCTIONS);
    const theirs = rows.filter(row => row.library).sort((a, b) => b.selfMs - a.selfMs).slice(0, MAX_FUNCTIONS);
    return {
      kind: 'cpu', at: gap.at, screen: gap.screen, durationMs: gap.gapMs,
      sampledMs: stacks.reduce((total, stack) => total + stack.ms, 0), renderMs, devMs,
      functions: [...mine, ...theirs].map(publicRow), path: path.map(publicRow),
    };
  });
}

const ROLL_AFTER_QUIET_MS = 2500;
const MAX_PROFILE_MS = 60_000;

/**
 * Samples the app while it records. Each time the app goes quiet after a
 * freeze, the samples so far are read and turned into `cpu` events. Reading
 * them blocks the app for some milliseconds, so it never happens mid-flow.
 */
export function createCpuWatcher({onEvents, onStatus, minGapMs = 50}) {
  let link = null;
  let gaps = [];
  let startedAt = 0;
  let timer = null;
  let wanted = false;
  let work = Promise.resolve();

  const enqueue = job => {
    work = work.then(job).catch(() => undefined);
    return work;
  };
  const begin = async () => {
    startedAt = Date.now();
    return link ? link.send('Profiler.start') : null;
  };

  async function collect(restart) {
    if (!link) return;
    const reply = await link.send('Profiler.stop');
    const pending = gaps;
    gaps = [];
    if (restart) await begin();
    if (!reply?.profile || pending.length === 0) return;
    onEvents(await explainGaps(reply.profile, pending));
  }

  return {
    start(port, runId) {
      wanted = true;
      return enqueue(async () => {
        for (let attempt = 0; wanted && !link && attempt < ATTACH_ATTEMPTS; attempt += 1) {
          if (attempt > 0) await sleep(ATTACH_RETRY_MS);
          link = await attachProfiler(port, runId);
          if (link && !(await begin())) {
            link.close();
            link = null;
          }
        }
        onStatus(link ? 'sampling' : 'unavailable');
      });
    },
    note(events) {
      if (!link) return;
      gaps.push(...events.filter(event => event.kind === 'js-gap' && event.gapMs >= minGapMs));
      const busy = events.some(event => event.kind === 'js-gap' || event.kind === 'commit' || event.kind === 'tree' || event.kind === 'request');
      if (!busy && timer) return;
      clearTimeout(timer);
      timer = null;
      if (gaps.length > 0 || Date.now() - startedAt > MAX_PROFILE_MS) timer = setTimeout(() => enqueue(() => collect(true)), ROLL_AFTER_QUIET_MS);
    },
    stop() {
      wanted = false;
      return enqueue(async () => {
        clearTimeout(timer);
        timer = null;
        await collect(false);
        link?.close();
        link = null;
        gaps = [];
      });
    },
  };
}
