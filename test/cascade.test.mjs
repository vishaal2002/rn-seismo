import assert from 'node:assert/strict';
import {test} from 'node:test';

import {avoidableMs, fixId, heaviest, replay, savedMs, selfTimes} from '../core/cascade.js';
import {analyzeExperiments, medianShift} from '../core/experiments.js';

const n = (name, parent, reason, ms, extra = {}) => {return {name, parent, reason, ms, count: 1, maxMs: ms, changed: [], memo: false, alone: false, compiled: false, ...extra}};
const fixes = (...ids) => new Set(ids);

// Screen(state) > Summary(parent), List(unstable) > Row(parent) > Clock(state)
const tree = [
  n('Screen', -1, 'state', 100),
  n('Summary', 0, 'parent', 20),
  n('List', 0, 'unstable', 70, {changed: [{key: 'style', change: 'identity'}]}),
  n('Row', 2, 'parent', 60),
  n('Clock', 3, 'state', 5),
];

test('self time excludes children', () => {
  assert.deepEqual(selfTimes(tree), [10, 20, 10, 55, 5]);
});

test('a fix removes the subtree but keeps renders that have their own reason', () => {
  assert.deepEqual(replay(tree, fixes('stable-props:List')), [true, true, false, false, true]);
  assert.equal(savedMs(tree, fixes('stable-props:List')), 65);
});

test('overlapping fixes are not counted twice', () => {
  assert.equal(savedMs(tree, fixes('memo:Row')), 55);
  assert.equal(savedMs(tree, fixes('memo:Row', 'stable-props:List')), 65);
  assert.equal(avoidableMs(tree), 85);
});

test('memo cannot stop a component whose props really changed', () => {
  assert.equal(savedMs([n('A', -1, 'state', 10), n('B', 0, 'props', 8)], fixes('memo:B', 'stable-props:B')), 0);
});

test('a stable context only helps a consumer that nothing else re-rendered', () => {
  const consumer = alone => [n('A', -1, 'state', 10), n('B', 0, 'unstable-context', 8, {alone, changed: [{key: 'Theme', change: 'identity'}]})];
  assert.equal(savedMs(consumer(true), fixes('stable-context:Theme')), 8);
  assert.equal(savedMs(consumer(false), fixes('stable-context:Theme')), 0);
  assert.equal(savedMs(consumer(false), fixes('stable-context:Theme', 'memo:B')), 8);
  assert.equal(savedMs(consumer(true), fixes('stable-context:Other')), 0);
});

test('library time is charged to the app component that rendered it', () => {
  const nodes = [n('Screen', -1, 'mount', 50), n('FlatList', 0, 'mount', 40), n('Cell', 1, 'mount', 30)];
  const sources = {FlatList: {library: true}};
  assert.deepEqual(heaviest([{nodes}], sources).map(r => [r.name, r.ms]), [['Cell', 30], ['Screen', 20]]);
  assert.equal(fixId('memo', 'Row'), 'memo:Row');
});

const trials = (readyDelayed, startShift, heldMs = 400) => {
  const events = [];
  const visits = [];
  ['control', 'delayed', 'delayed', 'control', 'control', 'delayed', 'delayed', 'control'].forEach((arm, i) => {
    const start = i * 10_000 + 100;
    const late = arm === 'delayed';
    events.push({kind: 'trial', at: start - 5, screen: 'S', experiment: 'x', arm, request: 'GET /a', delayMs: late ? 400 : 0});
    if (heldMs != null) {
      const durationMs = 80 + (late ? heldMs : 0);
      events.push({kind: 'request', at: start + 20 + durationMs, screen: 'S', method: 'GET', path: 'http://h/a', durationMs, status: 200});
    }
    const next = start + 200 + (late ? startShift : 0) + i;
    events.push({kind: 'request', at: next + 50, screen: 'S', method: 'GET', path: 'http://h/b/12', durationMs: 50, status: 200});
    visits.push({index: i, screen: 'S', start, until: start + 9000, load: {status: 'measured', readyMs: 600 + i * 3 + (late ? readyDelayed : 0)}});
  });
  return analyzeExperiments(events, visits)[0];
};

test('a request the screen waits for is found, and so is the one that waits for it', () => {
  const result = trials(400, 400);
  assert.equal(result.verdict, 'blocks');
  assert.deepEqual(result.waiting, ['GET /b/:id']);
  assert.ok(result.low <= result.shift && result.shift <= result.high);
});

test('a request with room to spare is reported as free, with its slack', () => {
  const result = trials(0, 0);
  assert.equal(result.verdict, 'free');
  assert.deepEqual(result.waiting, []);
  assert.ok(result.slackMs > 380);
});

test('no verdict when the recording does not show that the request was held back', () => {
  assert.equal(trials(0, 0, null).verdict, 'untested');
  assert.equal(trials(0, 0, 0).verdict, 'untested');
});

test('the bootstrap interval is reproducible', () => {
  assert.deepEqual(medianShift([1, 2, 3, 4], [5, 6, 7, 9]), medianShift([1, 2, 3, 4], [5, 6, 7, 9]));
});
