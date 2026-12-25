// The shipped samples are real recordings of example/App.tsx, before and after
// example/fixes.patch. What was planted there is what the analysis must say.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

import {analyzeSession, compareReports} from '../core/index.js';

const read = name => analyzeSession(JSON.parse(readFileSync(new URL(`../examples/sessions/${name}.json`, import.meta.url), 'utf8')));
const before = read('before');
const after = read('after');
const detail = report => report.screens.find(screen => screen.screen === 'OrderDetail');

test('all four planted problems are found, and nothing else is on the list', () => {
  const rows = detail(before).ledger;
  assert.deepEqual(rows.map(row => row.id.split('@')[0]).sort(), [
    'function:reconcileInventory', 'memo:OrderSummary', 'request:GET /suggestions', 'stable-props:ItemRow',
  ]);
  const freeze = rows.find(row => row.kind === 'function');
  assert.ok(Math.abs(freeze.savedPerVisitMs - 90) < 10, 'the planted 90 ms is measured as such');
});

test('the experiments tell the request the screen waits for from the one it does not', () => {
  const verdicts = Object.fromEntries(before.experiments.map(run => [run.request, run.verdict]));
  assert.deepEqual(verdicts, {'GET /suggestions': 'blocks', 'GET /banner': 'free'});
});

test('with the fixes applied the list is empty', () => {
  assert.deepEqual(detail(after).ledger, []);
});

test('the predicted saving came true', () => {
  const [row] = compareReports(before, after).predictions;
  assert.equal(row.done.length, 4);
  assert.ok(Math.abs(row.predictedMs - row.measuredMs) < row.measuredMs * 0.1, `predicted ${row.predictedMs}, measured ${row.measuredMs}`);
});

test('a comparison without CPU samples does not claim a slow function was fixed', () => {
  const blind = {...after, signals: {...after.signals, cpu: false}};
  const [row] = compareReports(before, blind).predictions;
  assert.ok(!row.done.some(title => title.includes('reconcileInventory')));
});

test('the fixes still apply to the example app', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  execFileSync('patch', ['-p1', '--dry-run', '--silent', '-i', 'example/fixes.patch'], {cwd: root});
});

test('visits slowed down by an experiment do not count as normal behaviour', () => {
  const banner = before.endpoints.find(row => row.key === 'GET /banner');
  const held = before.visits.filter(visit => visit.trial?.arm === 'delayed' && visit.trial.request === 'GET /banner').length;
  assert.ok(held >= 5);
  assert.equal(banner.durations.length, before.visits.filter(visit => visit.screen === 'OrderDetail').length - before.visits.filter(visit => visit.trial?.arm === 'delayed').length);
  const load = compareReports(before, after).rows.find(row => row.subject === 'OrderDetail' && row.metric === 'jsBlocked');
  assert.equal(load.nBefore, 13);
});
