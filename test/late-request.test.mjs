// The late-request rule on the timings of a real app, before and after the fix it asks for:
// a release build on a phone, with every name, path and device detail replaced.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';

import {analyzeSession, compareReports} from '../core/index.js';
import {gap, nav, ready, request, session, touch} from './helpers/session.mjs';

const read = name => analyzeSession(JSON.parse(readFileSync(new URL(`fixtures/late-request-${name}.json`, import.meta.url), 'utf8')));
const fixes = (report, screen = 'Detail') => report.screens.find(row => row.screen === screen).ledger;

test('the request that waited for the screen to render is found in a release build', () => {
  const [row, ...rest] = fixes(read('before'));
  assert.equal(row.id, 'early-request:GET /detail');
  assert.equal(rest.length, 0);
  assert.ok(row.savedPerVisitMs > 180 && row.savedPerVisitMs < 280, `${row.savedPerVisitMs}`);
});

test('it is gone once the request is sent from the tap, and the prediction is checked against the result', () => {
  const after = read('after');
  assert.deepEqual(fixes(after), []);
  const [row] = compareReports(read('before'), after).predictions;
  assert.equal(row.done.length, 1);
  // The server also happened to answer faster in the second set, so the load gained more than the request's delay.
  assert.ok(row.measuredMs >= row.predictedMs, `predicted ${row.predictedMs}, measured ${row.measuredMs}`);
});

/** Tap at 1000, screen opens at 1040 inside a 300 ms pause that ends at 1310. */
const load = (...extra) => session([nav(0, 'List', 'recording'), touch(1000, 'List'), nav(1040, 'Detail', 'List'), gap(1310, 'Detail', 300), ...extra]);

test('the saving stops where the pause ends, because the screen still has to render', () => {
  // Sent at 1310, answered at 1410. Sent at the tap it would be back by 1100, but the thread is busy until 1310.
  const [row] = fixes(analyzeSession(load(request(1410, 'Detail', 100, '/detail'), ready(1420, 'Detail', 380))));
  assert.equal(row.savedPerVisitMs, 100);
});

test('a request that follows another answer, or is sent well after the pause, is not blamed on the pause', () => {
  const follows = load(request(1305, 'Detail', 200, '/first'), request(1910, 'Detail', 600, '/detail'), ready(1920, 'Detail', 880));
  assert.deepEqual(fixes(analyzeSession(follows)), []);
  const later = load(request(2000, 'Detail', 600, '/detail'), ready(2010, 'Detail', 970));
  assert.deepEqual(fixes(analyzeSession(later)), []);
});

test('another slow request limits what sending this one sooner can give back', () => {
  const report = analyzeSession(load(request(1850, 'Detail', 540, '/slow'), request(1910, 'Detail', 600, '/detail'), ready(1920, 'Detail', 880)));
  assert.equal(fixes(report).find(row => row.subject === 'GET /detail')?.savedPerVisitMs, 60);
});
