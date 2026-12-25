// The same app code under React Native's fetch (built on XMLHttpRequest) and under a native one, as Expo installs.
import './helpers/ts-hooks.mjs';

import assert from 'node:assert/strict';
import {test} from 'node:test';

const sent = [];
class FakeXHR extends EventTarget {
  open(method, url) { this.url = url; }
  send() {
    setTimeout(() => {
      this.status = 200;
      this.dispatchEvent(new Event('loadend'));
    }, 10);
  }
}

const xhrFetch = url => new Promise(resolve => {
  const xhr = new XMLHttpRequest();
  xhr.addEventListener('loadend', () => setTimeout(() => resolve({status: xhr.status}), 0));
  xhr.open('GET', String(url));
  xhr.send();
});

const nativeFetch = async (input, init) => {
  sent.push({url: String(input.url ?? input), at: performance.now()});
  await new Promise(resolve => setTimeout(resolve, 10));
  if (init?.signal?.aborted) throw new Error('aborted');
  if (String(input).endsWith('/down')) throw new Error('no connection');
  return {status: 201};
};

/** Each scenario needs its own copy of the module, because what it learns about fetch lasts for the app's life. */
async function setup(name, fetchLike) {
  class XHR extends FakeXHR {}
  globalThis.XMLHttpRequest = XHR;
  globalThis.fetch = fetchLike;
  const {instrumentNetwork} = await import(`../src/network.ts?${name}`);
  const recorder = await import('../src/recorder.ts');
  recorder.setEnabled(true);
  recorder.setRecordingState(true);
  instrumentNetwork();
  const {cursor} = recorder.eventsSince(0);
  return () => recorder.eventsSince(cursor).events.filter(event => event.kind === 'request');
}

test('a fetch built on XMLHttpRequest is counted once', async () => {
  const requests = await setup('xhr', xhrFetch);
  await Promise.all([fetch('https://api.test/one'), fetch('https://api.test/two')]);
  await fetch('https://api.test/three');
  assert.deepEqual(requests().map(row => row.path), ['https://api.test/one', 'https://api.test/two', 'https://api.test/three']);
});

test('a native fetch is timed, failures included, cancelled calls left out', async () => {
  const requests = await setup('native', nativeFetch);
  const response = await fetch('https://api.test/items?token=secret');
  assert.equal(response.status, 201);
  await fetch({url: 'https://api.test/save', method: 'post'});
  await assert.rejects(fetch('https://api.test/down'), /no connection/);
  const controller = new AbortController();
  const cancelled = fetch('https://api.test/cancelled', {signal: controller.signal});
  controller.abort();
  await assert.rejects(cancelled, /aborted/);
  assert.deepEqual(requests().map(row => [row.method, row.path, row.status, row.plain]), [
    ['GET', 'https://api.test/items', 201, false],
    ['POST', 'https://api.test/save', 201, false],
    ['GET', 'https://api.test/down', null, true],
  ]);
  assert.ok(requests()[0].durationMs >= 9);
});
