import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';
import {fileURLToPath} from 'node:url';

import {analyzeSession, compareReports, mergeSessions} from '../core/index.js';
import {nav, ready, request, session, touch} from './helpers/session.mjs';

/** One launch: tap, request sent `sent` ms later, answered after `server` ms, ready 20 ms after that. */
const launch = ({sent = 300, server = 400, start = 5000, ...extra} = {}) => session([
  nav(start, 'List', 'recording'), touch(start + 1000, 'List'), nav(start + 1010, 'Detail', 'List'),
  request(start + 1000 + sent + server, 'Detail', server, '/detail'), ready(start + 1020 + sent + server, 'Detail', 10 + sent + server),
], {build: 'release', signals: {commits: false, inputs: true, cpu: false}, ...extra});
const detail = report => report.visits.filter(visit => visit.screen === 'Detail');

test('each launch stays its own visit, whatever its clock said', () => {
  const {session: joined, warnings} = mergeSessions([launch(), launch({start: 0, sent: 100}), launch({start: 90_000})]);
  const visits = detail(analyzeSession(joined));
  assert.deepEqual(visits.map(visit => visit.load.tapToReadyMs), [720, 520, 720]);
  assert.deepEqual([joined.recordings, warnings], [3, []]);
  assert.ok(joined.events.every((event, index) => index === 0 || event.at >= joined.events[index - 1].at));
});

test('joining gives the same numbers as the launches on their own', () => {
  const launches = [launch(), launch({sent: 150}), launch({server: 900})];
  const apart = launches.flatMap(one => detail(analyzeSession(one)).map(visit => visit.load.phases));
  assert.deepEqual(detail(analyzeSession(mergeSessions(launches).session)).map(visit => visit.load.phases), apart);
  assert.deepEqual(apart[1], {beforeRequest: 150, request: 400, afterRequest: 20});
});

test('a recording that starts in the middle of a screen does not continue the one before', () => {
  const {session: joined} = mergeSessions([launch(), session([request(500, 'Detail', 100, '/poll')], {build: 'release'})]);
  const visits = detail(analyzeSession(joined));
  assert.deepEqual(visits.map(visit => [visit.observed, visit.network.count]), [[true, 1], [false, 1]]);
});

test('different builds or devices are refused, and a signal needs every recording', () => {
  assert.throws(() => mergeSessions([launch(), launch({build: 'debug'})]), /not alike/);
  const {session: joined} = mergeSessions([launch(), launch({signals: {commits: false, inputs: false, cpu: false}})]);
  assert.equal(joined.signals.inputs, false);
  assert.throws(() => mergeSessions([session([])]), /None of the recordings/);
});

const many = options => analyzeSession(mergeSessions([0, 5, 10, 15, 20].map(extra => launch({...options, sent: options.sent + extra}))).session);
const row = (comparison, metric) => comparison.rows.find(one => one.subject === 'Detail' && one.metric === metric);

test('the part of the load that changed is named, and explains without counting', () => {
  const comparison = compareReports(many({sent: 300, server: 400}), many({sent: 40, server: 400}));
  assert.equal(row(comparison, 'beforeRequest').verdict, 'improved');
  assert.equal(row(comparison, 'inRequest').verdict, 'unchanged');
  assert.equal(comparison.counts.improved, comparison.rows.filter(one => one.verdict === 'improved' && !one.partOf).length);
});

test('a part that got slower does not fail a comparison whose load did not', () => {
  const comparison = compareReports(many({sent: 40, server: 400}), many({sent: 300, server: 140}));
  assert.equal(row(comparison, 'beforeRequest').verdict, 'regressed');
  assert.equal(row(comparison, 'tapToReady').verdict, 'unchanged');
  assert.equal(comparison.passed, true);
});

const folder = mkdtempSync(path.join(tmpdir(), 'seismo-'));
after(() => rmSync(folder, {recursive: true}));
const cli = fileURLToPath(new URL('../cli/seismo.mjs', import.meta.url));
const run = (...args) => spawnSync(process.execPath, [cli, ...args], {encoding: 'utf8', cwd: folder});

test('the command line takes folders, lists and mistakes', () => {
  const names = [1, 2, 10].map(number => `run-${number}.json`);
  names.forEach((name, index) => writeFileSync(path.join(folder, name), JSON.stringify(launch({sent: 100 * (index + 1)}))));
  const report = JSON.parse(run('analyze', '.', '--format', 'json').stdout);
  assert.deepEqual(detail(report).map(visit => visit.load.phases.beforeRequest), [100, 200, 300], 'run-10 comes after run-2');
  assert.match(run('compare', '--before', ...names, '--after', names[0], names[1]).stdout, /Recordings: 3 before, 2 after/);
  assert.equal(run('merge', ...names, '--out', 'joined.txt').status, 0);
  assert.equal(JSON.parse(readFileSync(path.join(folder, 'joined.txt'), 'utf8')).recordings, 3);
  for (const args of [['compare', '--before', names[0]], ['compare', names[0], '--after', names[1]], ['analyze', '--before', names[0]], ['merge', names[0]], ['analyze', 'missing/']]) {
    assert.equal(run(...args).status, 2, args.join(' '));
  }
});
