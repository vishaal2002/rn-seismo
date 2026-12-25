import assert from 'node:assert/strict';
import {test} from 'node:test';

import {normalizeEvents, normalizeSession} from '../core/schema.js';
import {session} from './helpers/session.mjs';

test('invalid events are dropped and counted, not trusted', () => {
  const {events, rejected} = normalizeEvents([
    {kind: 'commit', at: 1, screen: 'A', id: 'x', phase: 'update', actualDuration: -1, baseDuration: 1},
    {kind: 'js-gap', at: Number.NaN, screen: 'A', gapMs: 50},
    {kind: 'nope', at: 1, screen: 'A'},
    {kind: 'js-gap', at: 2, screen: 'A', gapMs: 50},
  ]);
  assert.equal(rejected, 3);
  assert.deepEqual(events, [{kind: 'js-gap', at: 2, screen: 'A', gapMs: 50}]);
});

test('events are sorted by time', () => {
  const {events} = normalizeEvents([{kind: 'touch', at: 5, screen: 'A'}, {kind: 'touch', at: 1, screen: 'A'}]);
  assert.deepEqual(events.map(e => e.at), [1, 5]);
});

test('legacy dashboard exports are upgraded', () => {
  const legacy = {
    runId: 'r', session: 1, lost: 2, linkCosts: [0.3],
    meta: {device: {platform: 'ios', osVersion: '18', model: 'iPhone', emulator: false}, clock: 'performance.now', memory: {status: 'available', source: 'h'}, probes: []},
    events: [
      {kind: 'memory', at: 1, screen: 'A', source: 'h', heapBytes: 1000, allocatedBytes: null},
      {kind: 'native', at: 2, screen: 'A', probeId: 'p', name: 'UI frame rate', unit: 'fps', value: 55},
      {kind: 'native', at: 2, screen: 'A', probeId: 'p', name: 'Dropped frames', unit: 'frames', value: 4},
      {kind: 'native', at: 2, screen: 'A', probeId: 'p', name: 'Display refresh', unit: 'Hz', value: 60},
      {kind: 'native', at: 2, screen: 'A', probeId: 'm', name: 'Process memory (PSS)', unit: 'MB', value: 200},
    ],
  };
  const {session: upgraded, warnings} = normalizeSession(legacy);
  assert.equal(upgraded.lost, 2);
  assert.equal(upgraded.device.model, 'iPhone');
  const frames = upgraded.events.find(e => e.kind === 'frames');
  assert.deepEqual([frames.frames, frames.dropped, frames.refreshHz, frames.windowMs], [110, 4, 60, 2000]);
  assert.equal(upgraded.events.filter(e => e.kind === 'memory').map(e => e.scope).sort().join(), 'js-heap,process');
  assert.ok(warnings.some(w => w.includes('legacy')));
});

test('unknown formats and versions are rejected with a clear message', () => {
  assert.throws(() => normalizeSession({hello: 1}), /Not a session file/);
  assert.throws(() => normalizeSession({...session([]), version: 99}), /Unsupported session version 99/);
});
