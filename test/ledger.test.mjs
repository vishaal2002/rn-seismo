import assert from 'node:assert/strict';
import {test} from 'node:test';

import {settleInputs} from '../core/inputs.js';
import {leadCall} from '../core/ledger.js';
import {analyzeSession} from '../core/report.js';
import {attributeTransitions} from '../core/visits.js';

const at = (kind, time, fields, screen = 'Orders') => {return {kind, at: time, screen, ...fields}};
const commit = (time, ms, screen) => at('commit', time, {id: 'screen-tree', phase: 'update', actualDuration: ms, baseDuration: ms, startTime: time - ms}, screen);
const request = (start, end, path, plain) => at('request', end, {method: 'GET', path, durationMs: end - start, status: 200, plain});
const session = events => {return {format: 'rnspa-session', version: 1, build: 'debug', signals: {commits: true, inputs: true, cpu: true}, events}};
const orders = report => report.screens.find(screen => screen.screen === 'Orders');

test('an input that changed nothing ends with its handler, not at the next unrelated mount', () => {
  const [tap] = settleInputs([at('input', 1500, {delayMs: 20, handlerMs: 5, durationMs: 1500}), commit(1490, 40)]);
  assert.deepEqual([tap.durationMs, tap.at, tap.answered], [25, 25, false]);
  const settled = settleInputs([at('input', 120, {delayMs: 20, handlerMs: 5, durationMs: 120}), commit(110, 80)]).find(e => e.kind === 'input');
  assert.deepEqual([settled.durationMs, settled.answered], [120, true]);
});

test('a mount commit and the requests its effects began belong to the screen being opened', () => {
  const moved = attributeTransitions([
    at('navigation', 0, {from: 'recording'}, 'Home'),
    commit(1130, 100, 'Home'),
    at('navigation', 1260, {from: 'Home'}, 'Orders'),
    at('js-gap', 1270, {gapMs: 245}, 'Orders'),
    at('request', 1400, {method: 'GET', path: '/a', durationMs: 260, status: 200}, 'Home'),
    at('request', 1500, {method: 'GET', path: '/poll', durationMs: 900, status: 200}, 'Home'),
  ], 100);
  const screenOf = predicate => moved.find(predicate).screen;
  assert.equal(moved.find(e => e.kind === 'navigation' && e.screen === 'Orders').at, 1030);
  assert.equal(screenOf(e => e.kind === 'commit'), 'Orders');
  assert.equal(screenOf(e => e.path === '/a'), 'Orders');
  assert.equal(screenOf(e => e.path === '/poll'), 'Home', 'began before the transition');
});

test('the named call leads even when an anonymous one wraps it', () => {
  const calls = [{name: '(anonymous)', totalMs: 90}, {name: 'reconcile', totalMs: 88}, {name: 'burn', totalMs: 88}];
  assert.equal(leadCall(calls).name, 'reconcile');
  assert.equal(leadCall([{name: '(anonymous)', totalMs: 90}, {name: 'small', totalMs: 10}]).name, '(anonymous)');
  assert.equal(leadCall([{name: 'load (async)', totalMs: 90}, {name: 'reconcile', totalMs: 88}]).name, 'reconcile');
  assert.equal(leadCall([{name: 'load (async)', totalMs: 90}]).name, 'load (async)');
  assert.equal(leadCall([]), null);
});

const load = extra => [
  at('navigation', 0, {from: 'recording'}, 'Home'),
  at('navigation', 1000, {from: 'Home'}),
  request(1000, 1300, '/order/1', false),
  request(1310, 1700, '/suggestions', extra.plain),
  at('ready', 1710, {sinceFocusMs: 710, warm: false}),
];

test('a last request that carries nothing is offered an earlier start, bounded by what else is loading', () => {
  const [row] = orders(analyzeSession(session(load({plain: true})))).ledger;
  assert.equal(row.id, 'request:GET /suggestions');
  assert.equal(row.savedPerVisitMs, 310, 'would end at 1390 instead of 1700');
  assert.equal(row.evidence, 'modelled');
  assert.deepEqual(orders(analyzeSession(session(load({plain: false})))).ledger, []);
});

test('a sampled function is named in the ledger and in the freeze finding', () => {
  const place = {file: '/app/stock.ts', line: 12, selfMs: 0, totalMs: 130, renderMs: 0, library: false};
  const report = analyzeSession(session([
    ...load({plain: false}),
    at('js-gap', 1900, {gapMs: 150}),
    at('cpu', 1900, {durationMs: 150, sampledMs: 148, renderMs: 10, functions: [], path: [{...place, name: 'reconcile'}]}),
  ]));
  const row = orders(report).ledger.find(r => r.kind === 'function');
  assert.equal(row.subject, 'reconcile');
  assert.equal(row.savedPerVisitMs, 130);
  assert.equal(row.loadPerVisitMs, 0, 'it ran after the screen was ready');
  const freeze = report.findings.find(f => f.rule === 'js-freeze');
  assert.match(freeze.cause.text, /reconcile at stock\.ts:12 was running for 87%/);
  assert.equal(freeze.cause.basis, 'measured');
});

test('visits the experiment slowed down do not count as the screen being slow', () => {
  const events = [at('navigation', 0, {from: 'recording'}, 'Home')];
  ['control', 'delayed', 'delayed', 'control', 'control', 'delayed'].forEach((arm, index) => {
    const start = 1000 + index * 3000;
    const ready = arm === 'delayed' ? 900 : 600;
    events.push(
      at('trial', start - 1, {experiment: 'e', arm, request: 'GET /slow', delayMs: arm === 'delayed' ? 300 : 0, index, of: 6}, 'Home'),
      at('navigation', start, {from: 'Home'}),
      at('request', start + ready - 10, {method: 'GET', path: 'http://h/slow', durationMs: ready - 20, status: 200, plain: false}),
      at('ready', start + ready, {sinceFocusMs: ready, warm: false}),
      at('navigation', start + 2000, {from: 'Orders'}, 'Home'),
    );
    events.at(-5).screen = 'Orders';
  });
  const report = analyzeSession(session(events));
  assert.equal(orders(report).load.cold.n, 3);
  assert.equal(orders(report).load.cold.p50, 600);
  assert.equal(report.experiments[0].verdict, 'blocks');
  assert.equal(report.experiments[0].shift, 300);
});

test('a visit still waiting for its CPU samples does not dilute what a function costs', () => {
  const path = [{name: 'reconcile', file: '/app/a.ts', line: 1, selfMs: 90, totalMs: 90}];
  const visit = (start, extra) => [at('navigation', start - 500, {from: 'Orders'}, 'Home'), at('navigation', start, {from: 'Home'}), at('js-gap', start + 200, {gapMs: 100}), ...extra];
  const sampled = at('cpu', 1200, {durationMs: 100, sampledMs: 96, renderMs: 0, devMs: 0, functions: path, path});
  const events = [...visit(1000, [sampled]), ...visit(3000, []), ...visit(5000, [])];
  const row = orders(analyzeSession(session(events))).ledger.find(r => r.kind === 'function');
  assert.equal(Math.round(row.savedPerVisitMs), 90);
});
