// `seismo bench` against the real dev server, with a stand-in for the phone:
// an "app" that connects over HTTP and sends one batch every 50 ms.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {after, before, test} from 'node:test';
import {fileURLToPath} from 'node:url';

import {benchNotes, roundOrder, runBench} from '../server/bench.mjs';
import {createPerfServer} from '../server/server.mjs';

const root = mkdtempSync(path.join(tmpdir(), 'seismo-bench-'));
const server = createPerfServer({cpu: false});
let url;
before(async () => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  url = `http://127.0.0.1:${server.address().port}/ingest`;
});
after(() => {
  server.closeAllConnections();
  server.close();
  rmSync(root, {recursive: true});
});

/** `behave(launch number)` changes one launch: {connects, crashes, autoStart}. */
function fakePhone(behave = () => ({})) {
  let timer;
  let launches = 0;
  let installed = null;
  const calls = [];
  const stop = async () => { clearInterval(timer); };
  return {
    serial: 'fake', calls, stop,
    async install(file) { installed = file; calls.push(`install ${file}`); },
    async conditions() { return {batteryPct: 80, batteryC: 30, thermalStatus: 0}; },
    async launch() {
      launches += 1;
      const {connects = true, crashes = false, autoStart = true} = behave(launches);
      calls.push('launch');
      if (!connects) return;
      const runId = `run-${Math.random()}`;
      let recording = autoStart;
      let seq = 0;
      const started = Date.now();
      timer = setInterval(async () => {
        if (crashes && Date.now() - started > 200) return clearInterval(timer);
        const events = seq === 0 ? [{kind: 'interaction', at: 1, screen: 'Home', name: `installed ${installed}`}] : [];
        const body = JSON.stringify({runId, session: 1, seq, recording, build: 'release', events: recording ? events : []});
        if (recording) seq += events.length;
        const {commands} = await (await fetch(url, {method: 'POST', headers: {'Content-Type': 'application/json'}, body})).json();
        if (commands.includes('start')) recording = true;
      }, 50);
    },
  };
}

const bench = (name, options) => runBench({sides: [{name: 'before', build: 'a.apk'}, {name: 'after', build: 'b.apk'}], runs: 1, device: fakePhone(), link: server.link, flow: null, waitMs: 0, timeoutMs: 5000, out: path.join(root, name), log: () => undefined, timing: {connectTimeoutMs: 1500, drainMs: 150, drainTimeoutMs: 1000, stoppedForMs: 150}, ...options});
const saved = (name, side) => readdirSync(path.join(root, name, side)).sort();
const read = (...parts) => JSON.parse(readFileSync(path.join(root, ...parts), 'utf8'));

test('both builds run equally early and late', () => {
  assert.deepEqual(roundOrder(['a', 'b'], 4), ['a', 'b', 'b', 'a', 'a', 'b', 'b', 'a']);
  assert.deepEqual(roundOrder(['a'], 3), ['a', 'a', 'a']);
});

test('each round installs its own build and is saved under it', async () => {
  const device = fakePhone();
  const rounds = await bench('pair', {device});
  assert.deepEqual(rounds.map(row => [row.build, row.ok]), [['before', true], ['after', true]]);
  assert.deepEqual(device.calls, ['install a.apk', 'launch', 'install b.apk', 'launch']);
  assert.equal(read('pair', 'before', '1.json').events[0].name, 'installed a.apk');
  assert.equal(read('pair', 'after', '2.json').events[0].name, 'installed b.apk');
  assert.equal(read('pair', 'bench.json').rounds[1].batteryC, 30);
});

test('the flow knows its device, round and build', async () => {
  const file = path.join(root, 'env.txt');
  const flow = `"${process.execPath}" -e "require('fs').appendFileSync(process.argv[1], [process.env.ANDROID_SERIAL, process.env.SEISMO_ROUND, process.env.SEISMO_BUILD].join() + ' ')" "${file}"`;
  await bench('env', {flow});
  assert.equal(readFileSync(file, 'utf8'), 'fake,1,before fake,2,after ');
});

test('a failed flow is reported with what it printed, and its recording is not used', async () => {
  const flow = `"${process.execPath}" -e "console.log('no button'); process.exit(Number(process.env.SEISMO_ROUND === '1'))"`;
  const [first, second] = await bench('flow', {flow});
  assert.match(first.reason, /ended with code 1\nno button/);
  assert.equal(second.ok, true);
  assert.deepEqual([saved('flow', 'before'), saved('flow', 'after')], [[], ['2.json']]);
});

test('a flow that hangs is ended', async () => {
  const [first] = await bench('hang', {sides: [{name: 'recordings', build: null}], flow: `"${process.execPath}" -e "setTimeout(() => {}, 60000)"`, timeoutMs: 300});
  assert.match(first.reason, /longer than 0\.3 s/);
});

test('an app that dies during the round does not count', async () => {
  const [first] = await bench('crash', {sides: [{name: 'recordings', build: null}], device: fakePhone(() => ({crashes: true})), waitMs: 400});
  assert.match(first.reason, /Did it crash/);
});

test('an app that never connects ends the bench after three tries, and keeps what worked', async () => {
  const device = fakePhone(launch => ({connects: launch === 1}));
  await assert.rejects(bench('silent', {device, runs: 3, timing: {connectTimeoutMs: 200, drainMs: 100, drainTimeoutMs: 1000, stoppedForMs: 100}}), /3 failed rounds in a row/);
  assert.deepEqual(read('silent', 'bench.json').rounds.map(row => row.ok), [true, false, false, false]);
  assert.match(read('silent', 'bench.json').rounds[1].reason, /did not connect/);
  assert.deepEqual(saved('silent', 'before'), ['1.json']);
});

test('an app that waits for the dashboard is told to record, and the user hears what is missing', async () => {
  const lines = [];
  const [first] = await bench('late', {sides: [{name: 'recordings', build: null}], device: fakePhone(() => ({autoStart: false})), log: line => lines.push(line)});
  assert.equal(first.ok, true);
  assert.match(lines[0], /autoStart: true/);
});

test('unequal failures and heat are pointed out', () => {
  const sides = [{name: 'before'}, {name: 'after'}];
  const row = (build, ok, thermalStatus = 0) => ({build, ok, thermalStatus});
  assert.deepEqual(benchNotes([row('before', true), row('after', true)], sides), []);
  const [failures, heat] = benchNotes([row('before', true), row('after', false, 2)], sides);
  assert.match(failures, /0 before, 1 after.*not equally often/);
  assert.match(heat, /heat in 1 of 2/);
});

test('mistakes on the command line are caught before anything is installed', () => {
  const cli = fileURLToPath(new URL('../cli/seismo.mjs', import.meta.url));
  const full = path.join(root, 'full');
  const run = (...args) => spawnSync(process.execPath, [cli, 'bench', ...args], {encoding: 'utf8', cwd: root});
  spawnSync('mkdir', [full]);
  writeFileSync(path.join(full, 'old.json'), '{}');
  for (const [args, message] of [
    [['--out', 'o'], /needs --app and --out/],
    [['--app', 'com.x;reboot', '--out', 'o'], /not an application id/],
    [['--app', 'com.x', '--out', 'o', '--before', 'a.apk'], /one build for --before and one for --after/],
    [['--app', 'com.x', '--out', 'o', '--before', 'a.apk', '--after', 'b.apk'], /Cannot read a\.apk/],
    [['--app', 'com.x', '--out', 'o', '--runs', '0'], /--runs must be/],
    [['--app', 'com.x', '--out', full], /is not empty/],
  ]) {
    const result = run(...args);
    assert.equal(result.status, 2, args.join(' '));
    assert.match(result.stderr, message);
  }
  assert.ok(!existsSync(path.join(root, 'o', 'bench.json')));
});
