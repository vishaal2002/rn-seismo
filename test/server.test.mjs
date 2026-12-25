import assert from 'node:assert/strict';
import http from 'node:http';
import {after, before, test} from 'node:test';

import {createPerfServer} from '../server/server.mjs';

let server;
let base;

before(async () => {
  server = createPerfServer({log: () => undefined});
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise(resolve => server.close(resolve)));

const post = (path, body, headers = {'Content-Type': 'application/json'}) =>
  fetch(`${base}${path}`, {method: 'POST', headers, body: JSON.stringify(body)});

test('ingested events come back in the exported session, validated', async () => {
  const response = await post('/ingest', {
    runId: 'run-1', session: 1, device: {platform: 'android', osVersion: '15', model: 'Pixel', emulator: false},
    clock: 'performance.now', recording: true, screen: 'Home', overheadMs: 0.4, lost: 0,
    events: [
      {kind: 'navigation', at: 1, screen: 'Home', from: 'recording'},
      {kind: 'js-gap', at: 5, screen: 'Home', gapMs: 'bad'},
    ],
  });
  assert.deepEqual(await response.json(), {commands: []});
  const session = await (await fetch(`${base}/session`)).json();
  assert.equal(session.format, 'rnspa-session');
  assert.equal(session.events.length, 1);
  assert.equal(session.device.model, 'Pixel');
});

test('commands queued from the dashboard ride back on the next ingest', async () => {
  assert.equal((await post('/command', {command: 'start'})).status, 202);
  assert.equal((await post('/command', {command: 'format-disk'})).status, 400);
  const reply = await (await post('/ingest', {runId: 'run-1', session: 1, events: []})).json();
  assert.deepEqual(reply.commands, ['start']);
});

test('the predecessor app payload is accepted and upgraded', async () => {
  await post('/ingest', {
    runId: 'legacy', session: 3, memory: {status: 'available', source: 'h'}, linkCostMs: 0.2,
    events: [{kind: 'native', at: 9, screen: 'A', probeId: 'p', name: 'UI frame rate', unit: 'fps', value: 58}],
  });
  const session = await (await fetch(`${base}/session`)).json();
  assert.equal(session.events[0].kind, 'frames');
  assert.equal(session.memoryStatus.status, 'available');
});

test('non-JSON posts are refused (blocks cross-site form posts)', async () => {
  const response = await post('/command', {command: 'start'}, {'Content-Type': 'text/plain'});
  assert.equal(response.status, 415);
});

test('dashboard endpoints refuse requests addressed to a foreign host name', async () => {
  const status = await new Promise((resolve, reject) => {
    http.get(`${base}/session`, {headers: {Host: 'attacker.example'}}, response => {
      response.resume();
      resolve(response.statusCode);
    }).on('error', reject);
  });
  assert.equal(status, 403);
});

test('the dashboard and engine modules are served; nothing else is', async () => {
  assert.equal((await fetch(`${base}/`)).status, 200);
  assert.equal((await fetch(`${base}/core/index.js`)).status, 200);
  assert.equal((await fetch(`${base}/core/missing.js`)).status, 404);
  assert.equal((await fetch(`${base}/../package.json`)).status, 404);
});

test('a re-sent batch is not ingested twice', async () => {
  const batch = seq => {return {runId: 'run-dup', session: 1, seq, events: [{kind: 'touch', at: seq, screen: 'A'}, {kind: 'touch', at: seq + 1, screen: 'A'}]}};
  await post('/ingest', batch(0));
  await post('/ingest', batch(0));
  await post('/ingest', batch(2));
  const session = await (await fetch(`${base}/session`)).json();
  assert.equal(session.events.length, 4);
});

test('the run replaced by a reload can still be downloaded', async () => {
  await post('/ingest', {runId: 'run-after-reload', session: 1, events: []});
  const previous = await (await fetch(`${base}/session?run=previous`)).json();
  assert.equal(previous.events.length, 4);
});

test('an experiment is passed on only within its limits', async () => {
  const plan = {visits: 12, delayMs: 300, request: 'GET /a'};
  assert.equal((await post('/command', {pilot: {...plan, visits: 500}})).status, 400);
  assert.equal((await post('/command', {pilot: {...plan, delayMs: -1}})).status, 400);
  assert.equal((await post('/command', {pilot: plan})).status, 202);
  const reply = await (await post('/ingest', {runId: 'pilot', session: 1, events: []})).json();
  assert.deepEqual(reply.commands, [{pilot: plan}]);
});

test('a source file is served only for a component the recording named', async () => {
  assert.equal((await fetch(`${base}/source?name=/etc/passwd`)).status, 404);
  assert.equal((await post('/open?name=Nope', {})).status, 404);
});
