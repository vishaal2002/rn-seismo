import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';

import {analyzeSession, compareReports, compareToMarkdown} from '../core/index.js';
import {commit, gap, nav, ready, session, touch} from './helpers/session.mjs';

const report = name => analyzeSession(JSON.parse(readFileSync(new URL(`fixtures/${name}.json`, import.meta.url), 'utf8')));
const before = report('before');
const after = report('after');
const row = (cmp, subject, metric) => cmp.rows.find(r => r.subject === subject && r.metric === metric);

test('the fix is detected as a significant improvement', () => {
  const cmp = compareReports(before, after);
  assert.equal(cmp.passed, true);
  const load = row(cmp, 'OrderDetail', 'coldLoad');
  assert.equal(load.verdict, 'improved');
  assert.ok(load.p < 0.05);
  assert.ok(cmp.findings.resolved.some(f => f.rule === 'slow-load'));
});

test('the reverse direction fails as a regression', () => {
  const cmp = compareReports(after, before);
  assert.equal(cmp.passed, false);
  assert.equal(row(cmp, 'OrderDetail', 'coldLoad').verdict, 'regressed');
  assert.ok(cmp.findings.added.length > 0);
});

test('a session compared with itself shows no change', () => {
  const cmp = compareReports(before, before);
  assert.equal(cmp.counts.regressed + cmp.counts.improved + cmp.counts.inconclusive, 0);
});

test('too few samples are never called a regression', () => {
  const slow = analyzeSession(session([nav(0, 'A'), ready(3000, 'A', 3000)]));
  const fast = analyzeSession(session([nav(0, 'A'), ready(300, 'A', 300)]));
  const cmp = compareReports(fast, slow);
  assert.equal(row(cmp, 'A', 'coldLoad').verdict, 'insufficient');
  assert.equal(cmp.passed, true);
});

test('markdown output states the verdict and method', () => {
  const text = compareToMarkdown(compareReports(after, before));
  assert.match(text, /significant regression/);
  assert.match(text, /Mann-Whitney/);
});

test('render time that was never recorded is not measured, not 0 ms', () => {
  const release = analyzeSession(session([nav(0, 'A'), gap(900, 'A', 400), ready(3000, 'A', 3000)], {build: 'release'}));
  assert.equal(release.visits[0].render.totalMs, null);
  assert.equal(release.visits[0].load.breakdown.render, null);
  assert.ok(!compareToMarkdown(compareReports(release, release), {showUnchanged: true}).includes('Render time per visit'));
  const slow = release.findings.find(f => f.rule === 'slow-load');
  assert.match(slow.evidence[1], /Rendering was not measured on its own/);
  assert.doesNotMatch(slow.evidence[1], /0%\), .*0\.00 ms/);
});

test('a visit without renders still counts as 0 ms when the recording has renders', () => {
  const dev = analyzeSession(session([nav(0, 'A'), commit(50, 'A', 20), nav(5000, 'B', 'A'), touch(6000, 'B')]));
  assert.equal(dev.visits.find(v => v.screen === 'A').render.totalMs, 20);
  assert.equal(dev.visits.find(v => v.screen === 'B').render.totalMs, 0);
});
