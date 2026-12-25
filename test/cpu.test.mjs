import assert from 'node:assert/strict';
import http from 'node:http';
import {test} from 'node:test';

import {createCpuWatcher, explainGaps, readableName, stacksWithin, summarizeStacks} from '../server/cpu.mjs';
import {parseFrame, resolveSources} from '../server/metro.mjs';

const node = (id, functionName, lineNumber, children = [], url = 'http://localhost:1/b.js') => {return {id, children, callFrame: {functionName, lineNumber, columnNumber: 1, url}}};
// 10 ms per sample: 2 idle, 6 in load > parse, 2 rendering.
const profile = {
  startTime: 1_000_000,
  nodes: [node(1, '[root]', 0, [2, 4], '[root]'), node(2, 'load', 10, [3]), node(3, 'parse', 20), node(4, 'performWorkOnRoot', 30, [5]), node(5, 'Row', 40)],
  samples: [1, 1, 3, 3, 3, 3, 3, 3, 5, 5, 1],
  timeDeltas: [0, ...new Array(10).fill(10_000)],
};
const resolve = frame => {return {id: frame.functionName, name: frame.functionName, file: frame.functionName === 'performWorkOnRoot' ? null : '/app/a.ts', line: frame.lineNumber, library: frame.functionName === 'performWorkOnRoot', devOnly: false}};

test('samples are matched to a gap by time and idle samples are left out', () => {
  assert.equal(stacksWithin(profile, 1020, 1100).reduce((total, stack) => total + stack.ms, 0), 80);
  assert.equal(stacksWithin(profile, 1000, 1015), null, 'nothing ran');
  assert.equal(stacksWithin(profile, 5000, 5100), null, 'outside the profile');
});

test('time under React is kept apart, and the call chain covers the rest', () => {
  const {path, renderMs, rows} = summarizeStacks(stacksWithin(profile, 1000, 1110), resolve);
  assert.equal(renderMs, 20);
  assert.deepEqual(path.map(call => [call.name, call.totalMs]), [['load', 60], ['parse', 60]]);
  assert.equal(rows.find(row => row.name === 'parse').selfMs, 60);
  assert.equal(rows.find(row => row.name === 'Row').renderMs, 20);
});

test('recursion does not count a function twice', () => {
  const frames = ['walk', 'walk', 'walk'].map((functionName, lineNumber) => {return {functionName, lineNumber}});
  const {rows} = summarizeStacks([{ms: 5, frames}], resolve);
  assert.deepEqual(rows.map(row => [row.totalMs, row.selfMs]), [[5, 5]]);
});

/** A Metro that maps line n to /app/n.ts, or to a library below 20. */
async function withMetro(run) {
  const seen = [];
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const {stack} = JSON.parse(Buffer.concat(chunks).toString());
    seen.push(...stack);
    response.end(JSON.stringify({stack: stack.map(frame => {return {...frame, file: frame.lineNumber < 20 ? '/app/node_modules/lib/i.js' : `/app/${frame.lineNumber}.ts`, lineNumber: 7, column: 0}})}));
  });
  await new Promise(done => server.listen(0, 'localhost', done));
  try {
    return await run(server.address().port, seen);
  } finally {
    await new Promise(done => server.close(done));
  }
}

test('a gap becomes a cpu event with source positions; library calls never lead the chain', () => withMetro(async port => {
  const local = {...profile, nodes: profile.nodes.map(n => n.id === 1 ? n : {...n, callFrame: {...n.callFrame, url: `http://localhost:${port}/b.js`}})};
  const [event] = await explainGaps(local, [{at: 1100, gapMs: 80, screen: 'Orders'}]);
  assert.deepEqual([event.kind, event.at, event.screen, event.sampledMs], ['cpu', 1100, 'Orders', 80]);
  assert.deepEqual(event.path.map(call => [call.name, call.file, call.line]), [['parse', '/app/20.ts', 7]]);
}));

test('frames are parsed with a 0-based column, and only this machine is asked about them', () => withMetro(async (port, seen) => {
  assert.deepEqual(parseFrame('    at Card (http://10.0.2.2:8081/index.bundle?x=1:120:33)'), {methodName: 'Card', file: 'http://10.0.2.2:8081/index.bundle?x=1', lineNumber: 120, column: 32});
  assert.equal(parseFrame('at native'), null);
  // The host in the frame is not reachable; the answer proves localhost was used.
  const {sources} = await resolveSources({Card: {defined: [`at Card (http://metro.invalid:${port}/b.js:50:3)`]}, Lib: {used: [`at Lib (http://metro.invalid:${port}/b.js:5:3)`]}});
  assert.equal(seen.length, 2);
  assert.deepEqual(sources.Card, {used: null, defined: {file: '/app/50.ts', line: 7, column: 0}, library: false});
  assert.equal(sources.Lib.library, true);
}));

test('the body of an async function gets back the name the developer gave it', () => {
  assert.deepEqual(['?anon_0_load', '?anon_12_', 'load', ''].map(readableName), ['load (async)', '(anonymous)', 'load', '(anonymous)']);
});

test('sampling keeps looking for an app that has just started, and stops looking when recording stops', async () => {
  let asked = 0;
  const metro = http.createServer((_, response) => {
    asked += 1;
    response.end('[]');
  });
  await new Promise(resolve => metro.listen(0, '127.0.0.1', resolve));
  const statuses = [];
  const watcher = createCpuWatcher({onEvents: () => undefined, onStatus: status => statuses.push(status)});
  const started = watcher.start(metro.address().port, 'run');
  while (asked < 2) await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(statuses, []);
  await Promise.all([started, watcher.stop()]);
  const askedAtStop = asked;
  await new Promise(resolve => setTimeout(resolve, 1200));
  assert.deepEqual(statuses, ['unavailable']);
  assert.equal(asked, askedAtStop);
  metro.close();
});
