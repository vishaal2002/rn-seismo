import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';

import {analyzeSession} from '../core/index.js';
import {cause, commit, dispatch, frames, gap, heap, nav, ready, request, session} from './helpers/session.mjs';

const sample = name => JSON.parse(readFileSync(new URL(`fixtures/${name}.json`, import.meta.url), 'utf8'));
const rules = report => new Set(report.findings.map(f => f.rule));

test('a screen already open when recording starts gets no invented load time', () => {
  const report = analyzeSession(session([nav(0, 'A', 'recording'), commit(10, 'A', 5), request(1600, 'A', 1500)]));
  assert.equal(report.visits[0].load.status, 'unobserved');
  assert.ok(!rules(report).has('slow-load'));
});

test('warm revisits are kept out of cold-load statistics', () => {
  const report = analyzeSession(session([
    nav(0, 'B'), ready(1500, 'B', 1500),
    nav(3000, 'C'),
    nav(4000, 'B', 'C'), ready(4000, 'B', 0, true),
    nav(5000, 'C', 'B'),
  ]));
  const b = report.screens.find(s => s.screen === 'B');
  assert.equal(b.load.cold.n, 1);
  assert.equal(b.load.cold.p50, 1500);
  assert.equal(b.load.warm.n, 1);
});

test('estimated load waits for requests still in flight', () => {
  const report = analyzeSession(session([nav(0, 'C'), commit(5, 'C', 5), request(2010, 'C', 2000), nav(5000, 'D', 'C')]));
  const load = report.visits[0].load;
  assert.equal(load.status, 'estimated');
  assert.equal(load.readyMs, 2010);
  const finding = report.findings.find(f => f.rule === 'slow-load');
  assert.equal(finding.confidence, 'low');
  assert.match(finding.cause.text, /network/);
});

test('a freeze covered by a render is attributed to it, as an inference', () => {
  const report = analyzeSession(session([nav(0, 'D'), commit(300, 'D', 200), gap(302, 'D', 205)]));
  const freeze = report.findings.find(f => f.rule === 'js-freeze');
  assert.equal(freeze.cause.basis, 'inferred');
  assert.match(freeze.cause.text, /React render/);
  assert.notEqual(freeze.confidence, 'low');
});

test('a freeze with nothing instrumented inside is reported as unidentified', () => {
  const report = analyzeSession(session([nav(0, 'E'), gap(500, 'E', 400)]));
  const freeze = report.findings.find(f => f.rule === 'js-freeze');
  assert.equal(freeze.severity, 'high');
  assert.equal(freeze.confidence, 'low');
  assert.match(freeze.cause.text, /Not identified/);
});

test('re-renders with only new callback identities are flagged as avoidable', () => {
  const events = [nav(0, 'F')];
  for (let i = 1; i <= 6; i += 1) events.push(cause(i * 100, 'F', 'Row', 'identity-only', [{key: 'onPress', change: 'function'}]));
  const report = analyzeSession(session(events));
  const finding = report.findings.find(f => f.rule === 'avoidable-rerenders');
  assert.equal(finding.subject, 'Row');
  assert.ok(finding.recommendations.some(line => line.includes('useCallback')));
});

test('dropped-frame share is weighted by frames, not averaged per window', () => {
  const report = analyzeSession(session([nav(0, 'G'), frames(2000, 'G', 120, 0), frames(4000, 'G', 60, 60)]));
  assert.equal(report.visits[0].frames.droppedPct, 25);
  assert.equal(report.findings.find(f => f.rule === 'frame-drops').severity, 'high');
});

test('garbage-collection sawtooth is not reported as memory growth', () => {
  const saw = [40, 48, 40, 49, 41, 48].map((mb, i) => heap(i * 2400, 'H', mb));
  assert.ok(!rules(analyzeSession(session([nav(0, 'H'), ...saw]))).has('memory-growth'));
  const rising = [40, 45, 50, 55, 60, 65].map((mb, i) => heap(i * 2400, 'H', mb));
  assert.ok(rules(analyzeSession(session([nav(0, 'H'), ...rising]))).has('memory-growth'));
});

test('slow reducers are reported with their action type', () => {
  const report = analyzeSession(session([nav(0, 'I'), dispatch(100, 'I', 'items/loaded', 30)]));
  const finding = report.findings.find(f => f.rule === 'slow-reducer');
  assert.equal(finding.subject, 'items/loaded');
  assert.equal(finding.severity, 'medium');
});

test('the synthetic "before" sample shows each seeded problem and "after" shows none', () => {
  const before = rules(analyzeSession(sample('before')));
  for (const rule of ['slow-load', 'js-freeze', 'slow-render', 'expensive-component', 'avoidable-rerenders', 'remounts', 'frame-drops', 'memory-ratchet', 'request-waterfall', 'duplicate-requests', 'slow-reducer', 'missing-ready-marker']) {
    assert.ok(before.has(rule), `before is missing ${rule}`);
  }
  assert.deepEqual([...rules(analyzeSession(sample('after')))], ['missing-ready-marker']);
});

test('every finding carries evidence, recommendations and a validation step', () => {
  for (const finding of analyzeSession(sample('before')).findings) {
    assert.ok(finding.evidence.length > 0, finding.id);
    assert.ok(finding.recommendations.length > 0, finding.id);
    assert.ok(finding.validation, finding.id);
    assert.ok(['critical', 'high', 'medium', 'low'].includes(finding.severity));
    assert.ok(['high', 'medium', 'low'].includes(finding.confidence));
  }
});

test('thresholds can be overridden and typos are rejected', () => {
  const events = [nav(0, 'J'), ready(800, 'J', 800)];
  assert.ok(!rules(analyzeSession(session(events))).has('slow-load'));
  assert.ok(rules(analyzeSession(session(events), {thresholds: {loadGoodMs: 500}})).has('slow-load'));
  assert.throws(() => analyzeSession(session(events), {thresholds: {loadGoodMS: 500}}), /Unknown threshold/);
});

test('an empty session produces an empty, valid report', () => {
  const report = analyzeSession(session([]));
  assert.equal(report.findings.length, 0);
  assert.equal(report.screens.length, 0);
  assert.ok(report.coverage.length > 0);
});

test('a screen\'s mount render, committed before the navigator reports it, belongs to that screen', () => {
  const tree = {kind: 'commit', at: 1430, screen: 'A', id: 'screen-tree', phase: 'mount', actualDuration: 380, baseDuration: 380, startTime: 1050};
  const region = {...tree, id: 'BList', actualDuration: 350};
  const report = analyzeSession(session([nav(0, 'A'), {kind: 'touch', at: 1000, screen: 'A', x: 1, y: 1}, tree, region, nav(1440, 'B', 'A'), ready(1500, 'B', 60)]));
  const a = report.visits.find(v => v.screen === 'A');
  const b = report.visits.find(v => v.screen === 'B');
  assert.equal(a.render.maxMs, null);
  assert.equal(b.render.maxMs, 380);
  assert.equal(report.components.find(c => c.id === 'BList').screens[0], 'B');
  assert.equal(b.load.readyMs, 450);
  assert.ok(!report.findings.some(f => f.screen === 'A' && f.rule === 'slow-render'));
});

test('a ready mark on a screen that was open before recording is not a load time', () => {
  const report = analyzeSession(session([nav(60000, 'A', 'recording'), ready(65000, 'A', 65000)]));
  assert.equal(report.visits[0].load.status, 'unobserved');
  assert.ok(!rules(report).has('slow-load'));
});

test('very large sessions do not overflow the call stack', () => {
  const events = [nav(0, 'A')];
  for (let i = 1; i <= 150000; i += 1) events.push(gap(i * 40, 'A', 33));
  assert.doesNotThrow(() => analyzeSession(session(events)));
});

test('a frame window with zero frames does not produce NaN fps', () => {
  const report = analyzeSession(session([nav(0, 'A'), frames(2000, 'A', 0, 120), nav(3000, 'B', 'A'), nav(4000, 'A', 'B'), frames(6000, 'A', 120, 0)]));
  const screen = report.screens.find(s => s.screen === 'A');
  assert.ok(Number.isFinite(screen.frames.fps));
  assert.equal(screen.frames.fps, 30);
});

test('a short parallel request does not hide a sequential request chain', () => {
  const report = analyzeSession(session([
    nav(0, 'W'), request(300, 'W', 300, '/a'), request(20, 'W', 15, '/analytics'), request(600, 'W', 295, '/b'), request(900, 'W', 295, '/c'), nav(5000, 'X', 'W'),
  ]));
  assert.equal(report.visits[0].network.waterfall.calls, 3);
});

test('a worst gap just under the freeze threshold is graded good', () => {
  const report = analyzeSession(session([nav(0, 'A'), gap(500, 'A', 99.5)]));
  assert.equal(report.screens[0].status.responsiveness, 'good');
});

test('memory that levels off after warming up is not a leak, memory that keeps climbing is', () => {
  const MB = 1024 * 1024;
  const leaks = megabytes => {
    const events = megabytes.flatMap((value, index) => [
      {kind: 'navigation', at: index * 5000 + 1, screen: index % 2 ? 'Orders' : 'Home', from: 'x'},
      {kind: 'memory', at: index * 5000 + 2000, screen: index % 2 ? 'Orders' : 'Home', scope: 'process', bytes: value * MB, source: 'test'},
    ]);
    const report = analyzeSession({format: 'rnspa-session', version: 1, build: 'debug', events});
    return report.findings.filter(finding => finding.rule === 'memory-ratchet').length;
  };
  // The first series is a debug build on an Android emulator without a leak.
  assert.equal(leaks([194, 194, 220, 229, 234, 250, 255, 259, 259, 262, 268, 271, 276]), 0);
  assert.equal(leaks(Array.from({length: 21}, (_, visit) => 194 + visit * 8)), 1);
});
