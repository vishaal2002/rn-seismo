import './helpers/ts-hooks.mjs';

import assert from 'node:assert/strict';
import {test} from 'node:test';

import {endpoint} from '../core/index.js';

const {defaultRedact} = await import('../src/network.ts');
const {requestKey} = await import('../src/requestKey.ts');

const PRIVATE = [
  'https://api.test/users/48213',
  'https://api.test/orders/3f2504e0-4f89-41d3-9a0c-0305e82c3301/items',
  'https://api.test/accounts/65f1c0ffee65f1c0ffee65f1',
  'https://api.test/profile/did:plc:z72i7hdynmk6r22z27h6tvur/post/3lbqta5lnck2z',
  'https://api.test/profile/did%3Aplc%3Az72i7hdynmk6r22z27h6tvur',
  'https://api.test/invite/sam%40example.com',
  'https://api.test/verify/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJl',
  'https://api.test/reset/Zk3x_91LmQ-7vTq2Rb8Yw4',
];
const SECRETS = /48213|3f2504e0|c0ffee|z72i7h|3lbqta|sam|example\.com|eyJ|Zk3x/;

test('ids, addresses and tokens in a path are not stored', () => {
  for (const url of PRIVATE) {
    assert.doesNotMatch(defaultRedact(url), SECRETS);
    assert.match(defaultRedact(url), /\/id-\d+/);
  }
});

test('query, fragment and credentials are dropped', () => {
  assert.equal(defaultRedact('https://sam:hunter2@api.test/me?token=abc#top'), 'https://api.test/me');
});

test('ordinary paths are left alone', () => {
  for (const url of ['https://api.test/v2/oauth2-authorization-server', 'https://api.test/xrpc/app.bsky.unspecced.getPostThreadV2', 'https://api.test/api/orders/', '/relative/path', 'https://api.test'])
    assert.equal(defaultRedact(url), url);
});

test('different ids stay different, so two records are not reported as a repeated request', () => {
  const [a, b, again] = ['1001', '1002', '1001'].map(id => defaultRedact(`https://api.test/orders/${id}`));
  assert.notEqual(a, b);
  assert.equal(a, again);
  for (const url of [a, b]) {
    assert.equal(endpoint(url), '/orders/:id');
    assert.equal(requestKey('GET', url), 'GET /orders/:id');
  }
});
