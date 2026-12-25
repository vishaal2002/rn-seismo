import assert from 'node:assert/strict';
import {test} from 'node:test';

import {mannWhitney, percentile, slope, summarize} from '../core/stats.js';

test('percentile interpolates between ranks like numpy', () => {
  assert.equal(percentile([1, 2, 3, 4], 50), 2.5);
  assert.equal(percentile([10, 20, 30, 40, 50], 95), 48);
  assert.equal(percentile([], 50), null);
});

test('summarize withholds p95 below the sample minimum', () => {
  const small = summarize([1, 2, 3], 10);
  assert.equal(small.p95, null);
  assert.equal(small.max, 3);
  assert.equal(small.n, 3);
  assert.notEqual(summarize(Array.from({length: 10}, (_, i) => i), 10).p95, null);
});

test('Mann-Whitney exact p-value matches the textbook value for full separation', () => {
  const result = mannWhitney([1, 2, 3, 4, 5], [6, 7, 8, 9, 10]);
  assert.equal(result.method, 'exact');
  assert.ok(Math.abs(result.p - 2 / 252) < 1e-12);
});

test('Mann-Whitney finds no difference between identical samples', () => {
  const result = mannWhitney([5, 5, 5, 5], [5, 5, 5, 5]);
  assert.equal(result.p, 1);
});

test('Mann-Whitney normal approximation handles ties', () => {
  const result = mannWhitney([1, 2, 2, 3, 3, 3, 4, 4, 5, 6], [3, 4, 4, 5, 5, 6, 6, 7, 7, 8]);
  assert.equal(result.method, 'normal');
  assert.ok(result.p > 0.001 && result.p < 0.05, `p=${result.p}`);
});

test('slope is least squares', () => {
  assert.equal(slope([{x: 0, y: 1}, {x: 1, y: 3}, {x: 2, y: 5}]), 2);
  assert.equal(slope([{x: 1, y: 1}]), null);
});
