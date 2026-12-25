import './helpers/ts-hooks.mjs';

import assert from 'node:assert/strict';
import {test} from 'node:test';

const recorder = await import('../src/recorder.ts');
const {diffInputs} = await import('../src/renderDiff.ts');
const {instrumentReducer} = await import('../src/state.ts');

const kinds = events => events.map(e => (e.kind === 'ready' ? `ready:${e.screen}:${e.warm ? 'warm' : 'cold'}` : `${e.kind}:${e.screen}`));

test('nothing is recorded while the analyzer is disabled', () => {
  recorder.setRecordingState(true);
  recorder.setActiveScreen('Home');
  assert.equal(recorder.isRecording(), false);
  assert.equal(recorder.eventsSince(0).events.length, 0);
});

test('cold, warm and early ready marks', () => {
  recorder.setEnabled(true);
  recorder.setActiveScreen('Home');
  recorder.setRecordingState(true);
  const start = recorder.eventsSince(0).cursor;

  recorder.setActiveScreen('List');
  const unmountList = recorder.reportScreenReady('List');
  recorder.setActiveScreen('Detail');
  recorder.setActiveScreen('List');
  unmountList();
  recorder.setActiveScreen('Detail');
  recorder.setActiveScreen('List');
  recorder.reportScreenReady('Cached');
  recorder.setActiveScreen('Cached');

  assert.deepEqual(kinds(recorder.eventsSince(start).events), [
    'navigation:List', 'ready:List:cold',
    'navigation:Detail',
    'navigation:List', 'ready:List:warm',
    'navigation:Detail',
    'navigation:List',
    'navigation:Cached', 'ready:Cached:cold',
  ]);
});

test('starting a recording marks the open screen as not observed', () => {
  recorder.setRecordingState(false);
  recorder.setRecordingState(true);
  const [first] = recorder.eventsSince(0).events;
  assert.deepEqual([first.kind, first.from, first.screen], ['navigation', 'recording', 'Cached']);
});

test('the ring buffer reports overwritten events as lost', () => {
  recorder.setRecordingState(false);
  recorder.setEnabled(true, 100);
  recorder.setRecordingState(true);
  const cursor = recorder.eventsSince(0).cursor;
  for (let i = 0; i < 150; i += 1) recorder.recordJsGap(40);
  const batch = recorder.eventsSince(cursor);
  assert.equal(batch.events.length, 100);
  assert.equal(batch.lost, 50);
});

test('instrumented reducers and trace() record durations', () => {
  const cursor = recorder.eventsSince(0).cursor;
  const reducer = instrumentReducer((state = 0, action) => (action.type === 'inc' ? state + 1 : state));
  assert.equal(reducer(1, {type: 'inc'}), 2);
  assert.equal(recorder.trace('work', () => 42), 42);
  const events = recorder.eventsSince(cursor).events;
  assert.deepEqual(events.map(e => e.kind), ['dispatch', 'span']);
  assert.equal(events[0].type, 'inc');
});

test('render diff classifies why a component rendered', () => {
  const style = {padding: 4};
  const onPress = () => undefined;
  assert.deepEqual(diffInputs({style, onPress}, {style, onPress}), {reason: 'no-changes', changed: []});
  assert.deepEqual(diffInputs({onPress}, {onPress: () => undefined}), {reason: 'identity-only', changed: [{key: 'onPress', change: 'function'}]});
  assert.deepEqual(diffInputs({style}, {style: {padding: 4}}), {reason: 'identity-only', changed: [{key: 'style', change: 'identity'}]});
  assert.deepEqual(diffInputs({style, id: 1}, {style: {padding: 4}, id: 2}).reason, 'value');
});

test('render diff ignores React element bookkeeping but not props', () => {
  const element = (title, owner) => {return {$$typeof: Symbol.for('react.element'), type: 'Text', key: null, props: {children: title}, _owner: owner, _store: {}}};
  assert.equal(diffInputs({icon: element('a', {})}, {icon: element('a', {other: true})}).reason, 'identity-only');
  assert.equal(diffInputs({icon: element('a', {})}, {icon: element('b', {})}).reason, 'value');
});

test('render diff answers "changed" when a comparison is too large to finish', () => {
  const big = () => {return {rows: Array.from({length: 1000}, (_, i) => {return {i}})}};
  assert.equal(diffInputs({data: big()}, {data: big()}).reason, 'value');
});

test('only the first ready per focus counts; a refetch is not a load', () => {
  recorder.setRecordingState(false);
  recorder.setEnabled(true);
  recorder.setRecordingState(true);
  recorder.setActiveScreen('Feed');
  const cursor = recorder.eventsSince(0).cursor;
  const first = recorder.reportScreenReady('Feed');
  first();
  recorder.reportScreenReady('Feed');
  assert.deepEqual(kinds(recorder.eventsSince(cursor).events), ['ready:Feed:cold']);
});

test('a new instance of a mounted screen loads cold, not warm', () => {
  recorder.setActiveScreen('Profile');
  recorder.reportScreenReady('Profile');
  recorder.setActiveScreen('Followers');
  const cursor = recorder.eventsSince(0).cursor;
  recorder.reportScreenMount('Profile');
  recorder.setActiveScreen('Profile');
  assert.deepEqual(kinds(recorder.eventsSince(cursor).events), ['navigation:Profile']);
});

test('eventsSince reports the sequence number of its first event', () => {
  const before = recorder.eventsSince(0).cursor;
  recorder.recordJsGap(40);
  const batch = recorder.eventsSince(before);
  assert.equal(batch.first, before);
  assert.equal(batch.events.length, 1);
});

test('network: completed requests are recorded, cancelled ones are not', async () => {
  class FakeXHR {
    listeners = {};
    status = 0;
    open() {}
    send() {}
    addEventListener(type, listener) {
      (this.listeners[type] ??= []).push(listener);
    }
    fire(type) {
      for (const listener of this.listeners[type] ?? []) listener();
    }
  }
  globalThis.XMLHttpRequest = FakeXHR;
  const {instrumentNetwork} = await import('../src/network.ts');
  instrumentNetwork();
  const cursor = recorder.eventsSince(0).cursor;

  const done = new FakeXHR();
  done.open('get', 'https://api.test/items?token=secret');
  done.send();
  done.status = 200;
  done.fire('loadend');

  const cancelled = new FakeXHR();
  cancelled.open('GET', 'https://api.test/slow');
  cancelled.send();
  cancelled.fire('abort');
  cancelled.fire('loadend');

  const requests = recorder.eventsSince(cursor).events.filter(e => e.kind === 'request');
  assert.equal(requests.length, 1);
  assert.deepEqual([requests[0].method, requests[0].path, requests[0].status], ['GET', 'https://api.test/items', 200]);
});
