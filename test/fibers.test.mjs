// The commit walk against real React, so a change in React's internals fails here first.
import './helpers/ts-hooks.mjs';

import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {test} from 'node:test';

globalThis.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {supportsFiber: true, inject: () => 1, onCommitFiberRoot() {}, onCommitFiberUnmount() {}};
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const require = createRequire(import.meta.url);
const React = require('react');
const renderer = require('react-test-renderer');
const {inspectCommit, watchCommits} = await import('../src/fibers.ts');

const h = React.createElement;
const commits = [];
watchCommits(root => commits.push(inspectCommit(root)));

function mount(element) {
  let tree;
  renderer.act(() => { tree = renderer.create(element, {unstable_isConcurrent: true}); });
  return tree;
}
function after(run) {
  commits.length = 0;
  renderer.act(run);
  assert.equal(commits.length, 1, 'expected exactly one commit');
  return commits[0];
}
const node = (commit, name) => commit.nodes.find(n => n.name === name);

test('mount: every component is named, timed and grouped', () => {
  const Row = () => h('row');
  const List = () => h('list', null, [1, 2, 3].map(id => h(Row, {key: id})));
  commits.length = 0;
  mount(h(List));
  const [commit] = commits;
  assert.equal(commit.mount, true);
  assert.equal(node(commit, 'List').reason, 'mount');
  assert.equal(node(commit, 'Row').count, 3);
  assert.equal(commit.nodes[node(commit, 'Row').parent].name, 'List');
  assert.ok(commit.durationMs > 0);
});

test('an update names its origin, the hook, and why each child rendered', () => {
  let bump;
  const Same = ({id}) => h('same', {id});
  const NewObject = ({style}) => h('box', style);
  const NewValue = ({n}) => h('value', {n});
  const Skipped = React.memo(() => h('skipped'));
  function Counter() {
    React.useRef(0);
    const [n, setN] = React.useState(0);
    const [other] = React.useState('x');
    bump = () => setN(v => v + 1);
    return h('root', null, h(Same, {id: other}), h(NewObject, {style: {top: 1}}), h(NewValue, {n}), h(Skipped));
  }
  mount(h(Counter));
  const commit = after(() => bump());
  assert.deepEqual(commit.origins, [{name: 'Counter', path: ['Counter'], hooks: ['useState #1'], count: 1}]);
  assert.equal(node(commit, 'Counter').reason, 'state');
  assert.equal(node(commit, 'Same').reason, 'parent');
  assert.deepEqual([node(commit, 'NewObject').reason, node(commit, 'NewObject').changed], ['unstable', [{key: 'style', change: 'identity'}]]);
  assert.equal(node(commit, 'NewValue').reason, 'props');
  assert.equal(node(commit, 'Skipped'), undefined, 'a memoized component that bailed out did not render');
});

test('a memo component defeated by an inline callback is marked memo and unstable', () => {
  let bump;
  const Row = React.memo(function Row() { return h('row'); });
  function Screen() {
    const [, setN] = React.useState(0);
    bump = () => setN(v => v + 1);
    return h('root', null, h(Row, {onPress: () => {}}));
  }
  mount(h(Screen));
  const row = node(after(() => bump()), 'Row');
  assert.deepEqual([row.memo, row.reason, row.changed], [true, 'unstable', [{key: 'onPress', change: 'function'}]]);
});

test('a provider that recreates an equal value is told apart from a real context change', () => {
  const Theme = React.createContext(null);
  Theme.displayName = 'Theme';
  let bump;
  const Leaf = React.memo(function Leaf() { return h('leaf', {c: React.useContext(Theme).color}); });
  function App() {
    const [n, setN] = React.useState(0);
    bump = by => setN(v => v + by);
    return h(Theme.Provider, {value: {color: n >= 10 ? 'dark' : 'light'}}, h(Leaf));
  }
  mount(h(App));
  const wasted = node(after(() => bump(1)), 'Leaf');
  assert.deepEqual([wasted.reason, wasted.changed], ['unstable-context', [{key: 'Theme', change: 'identity'}]]);
  assert.equal(node(after(() => bump(10)), 'Leaf').reason, 'context');
});

test('external store updates name the store hook', () => {
  let value = 0;
  const listeners = new Set();
  const subscribe = fn => { listeners.add(fn); return () => listeners.delete(fn); };
  function Badge() { return h('badge', {n: React.useSyncExternalStore(subscribe, () => value)}); }
  mount(h(Badge));
  const commit = after(() => { value += 1; for (const fn of listeners) fn(); });
  assert.deepEqual(commit.origins[0].hooks, ['useSyncExternalStore #1']);
});

test('hooks after a multi-slot hook keep their own names', () => {
  let bump;
  function Mixed() {
    React.useSyncExternalStore(() => () => {}, () => 1);
    React.useTransition();
    React.useRef(0);
    const [n, setN] = React.useState(0);
    bump = () => setN(v => v + 1);
    return h('mixed', {n});
  }
  mount(h(Mixed));
  assert.deepEqual(after(() => bump()).origins[0].hooks, ['useState #1']);
});

test('only the updated subtree is walked', () => {
  let bump;
  const Heavy = () => h('heavy');
  function Small() { const [n, setN] = React.useState(0); bump = () => setN(v => v + 1); return h('small', {n}); }
  mount(h('app', null, h(Heavy), h(Small)));
  assert.deepEqual(after(() => bump()).nodes.map(n => n.name), ['Small']);
});

test('parent time covers child time', () => {
  let bump;
  const spin = ms => { const end = performance.now() + ms; while (performance.now() < end); };
  const Slow = () => { spin(8); return h('slow'); };
  function Parent() { const [, setN] = React.useState(0); bump = () => setN(v => v + 1); return h('parent', null, h(Slow), h(Slow)); }
  mount(h(Parent));
  const commit = after(() => bump());
  assert.ok(node(commit, 'Slow').ms >= 16 && node(commit, 'Slow').maxMs < node(commit, 'Slow').ms);
  assert.ok(node(commit, 'Parent').ms >= node(commit, 'Slow').ms);
  assert.ok(Math.abs(commit.durationMs - node(commit, 'Parent').ms) < 1);
});
