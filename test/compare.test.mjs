import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';

import {analyzeSession, compareReports, compareToMarkdown} from '../core/index.js';
import {nav, ready, session} from './helpers/session.mjs';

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
