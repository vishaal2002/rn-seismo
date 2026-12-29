import './helpers/ts-hooks.mjs';

import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {test} from 'node:test';

delete globalThis.__REACT_DEVTOOLS_GLOBAL_HOOK__;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const before = globalThis.fetch;
await import('../src/early.ts');
const require = createRequire(import.meta.url);
const React = require('react');
const renderer = require('react-test-renderer');
const {inspectCommit, watchCommits} = await import('../src/fibers.ts');

test('commits are readable in a build without DevTools, and fetch is patched before the app can copy it', () => {
  const commits = [];
  const stop = watchCommits(root => commits.push(inspectCommit(root)));
  assert.equal(typeof stop, 'function');
  const Row = () => null;
  React.act(() => { renderer.create(React.createElement(Row)); });
  assert.equal(commits[0].nodes[0].name, 'Row');
  assert.notEqual(globalThis.fetch, before);
});

test('an existing hook, such as React DevTools, is left in place', async () => {
  const hook = globalThis.__REACT_DEVTOOLS_GLOBAL_HOOK__;
  await import('../src/early.ts?again');
  assert.equal(globalThis.__REACT_DEVTOOLS_GLOBAL_HOOK__, hook);
});
