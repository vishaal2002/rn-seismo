import './helpers/ts-hooks.mjs';

import assert from 'node:assert/strict';
import {test} from 'node:test';

// A request that answers 20 ms after it is really sent.
const sent = [];
class FakeXHR extends EventTarget {
  status = 0;
  open(method, url) { this.url = url; }
  send() {
    sent.push({url: this.url, at: performance.now()});
    this.timer = setTimeout(() => {
      this.status = 200;
      this.dispatchEvent(new Event('loadend'));
    }, 20);
  }
  abort() {
    clearTimeout(this.timer);
    this.dispatchEvent(new Event('abort'));
    this.dispatchEvent(new Event('loadend'));
  }
}
globalThis.XMLHttpRequest = FakeXHR;

const recorder = await import('../src/recorder.ts');
const pilot = await import('../src/pilot.ts');
const {instrumentNetwork} = await import('../src/network.ts');
const {endpoint} = await import('../core/format.js');
const {requestKey} = await import('../src/requestKey.ts');

recorder.setEnabled(true);
instrumentNetwork();

const request = (method, url, body) => new Promise(resolve => {
  const xhr = new XMLHttpRequest();
  xhr.addEventListener('loadend', () => resolve(xhr));
  xhr.open(method, url);
  xhr.send(body);
});

/** A two-screen app. Opening Detail loads /a, then /b. */
function fakeNavigation() {
  const stack = [{name: 'Home'}, {name: 'Detail', params: {id: 7}}];
  const listeners = new Set();
  const changed = () => listeners.forEach(listener => listener());
  return {
    opened: [],
    isReady: () => true,
    getCurrentRoute: () => stack.at(-1),
    addListener: (_, listener) => (listeners.add(listener), () => listeners.delete(listener)),
    canGoBack: () => stack.length > 1,
    goBack() { stack.pop(); changed(); },
    navigate(name, params) {
      this.opened.push(params);
      stack.push({name, params});
      changed();
      void request('GET', 'https://api.test/a').then(() => request('GET', 'https://api.test/b'));
    },
  };
}

test('request keys on the device match the names used in reports', () => {
  for (const url of ['https://x.test/orders/42?q=1', 'https://x.test/u/0123456789abcdef01234567', '/plain/path']) {
    assert.equal(requestKey('GET', url), `GET ${endpoint(url)}`);
  }
});

test('only a request that sends nothing is marked plain', async () => {
  recorder.setRecordingState(true);
  await request('GET', 'https://api.test/list');
  await request('GET', 'https://api.test/list?page=2');
  await request('GET', 'https://api.test/list/42');
  await request('POST', 'https://api.test/list', '{"a":1}');
  const plain = recorder.eventsSince(0).events.filter(e => e.kind === 'request').map(e => e.plain);
  assert.deepEqual(plain, [true, false, false, false]);
  recorder.setRecordingState(false);
});

test('arms alternate in pairs, so drift during a run hits both equally', () => {
  for (const random of [() => 0.1, () => 0.9, Math.random]) {
    const arms = pilot.schedule(12, true, random);
    assert.equal(arms.length, 12);
    for (let i = 0; i < 12; i += 2) assert.notEqual(arms[i], arms[i + 1]);
  }
  assert.deepEqual(pilot.schedule(2, false), ['control', 'control']);
});

test('a run re-opens the screen with its params and holds the request back only on delayed visits', async () => {
  const navigation = fakeNavigation();
  const detach = pilot.attachNavigation(navigation);
  recorder.setRecordingState(true);
  const cursor = recorder.eventsSince(0).cursor;
  await pilot.runPilot({visits: 2, request: 'GET /b', delayMs: 150});
  assert.deepEqual(pilot.pilotStatus(), {state: 'idle'});
  assert.deepEqual(navigation.opened, [{id: 7}, {id: 7}]);

  const {events} = recorder.eventsSince(cursor);
  const trials = events.filter(e => e.kind === 'trial');
  assert.deepEqual(trials.map(t => t.arm).sort(), ['control', 'delayed']);
  for (const trial of trials) {
    const b = events.find(e => e.kind === 'request' && e.path.endsWith('/b') && e.at > trial.at);
    // The hold counts as part of the request, as a slow server would.
    if (trial.arm === 'delayed') assert.ok(b.durationMs >= 150, `held for ${b.durationMs}`);
    else assert.ok(b.durationMs < 100, `not held, took ${b.durationMs}`);
  }
  assert.equal(pilot.holdFor('GET /b'), 0);
  detach();
  recorder.setRecordingState(false);
});

test('a run refuses to start on a screen it could not come back to', async () => {
  const navigation = fakeNavigation();
  navigation.goBack();
  const detach = pilot.attachNavigation(navigation);
  recorder.setRecordingState(true);
  await pilot.runPilot({visits: 2, request: null, delayMs: 0});
  assert.equal(pilot.pilotStatus().state, 'failed');
  detach();
  recorder.setRecordingState(false);
});

test('events the dashboard has are released, and not reported as lost', () => {
  recorder.setRecordingState(true);
  recorder.recordJsGap(40);
  const {cursor} = recorder.eventsSince(0);
  recorder.releaseUntil(cursor);
  recorder.recordJsGap(50);
  const after = recorder.eventsSince(cursor);
  assert.deepEqual(after.events.map(e => e.gapMs), [50]);
  assert.equal(after.lost, 0);
  assert.equal(recorder.eventsSince(0).lost, 0);
  recorder.setRecordingState(false);
});
