import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';

const cli = fileURLToPath(new URL('../cli/seismo.mjs', import.meta.url));
const sample = name => fileURLToPath(new URL(`fixtures/${name}.json`, import.meta.url));
const run = (...args) => spawnSync(process.execPath, [cli, ...args], {encoding: 'utf8'});

test('analyze prints a markdown report', () => {
  const result = run('analyze', sample('before'));
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /# Screen performance report/);
  assert.match(result.stdout, /OrderDetail takes/);
});

test('analyze --format json prints a parseable report', () => {
  const result = run('analyze', sample('after'), '--format', 'json');
  assert.equal(JSON.parse(result.stdout).tool.name, 'seismo');
});

test('compare exits 1 on a significant regression only with --fail-on-regression', () => {
  assert.equal(run('compare', sample('after'), sample('before')).status, 0);
  assert.equal(run('compare', sample('after'), sample('before'), '--fail-on-regression').status, 1);
  assert.equal(run('compare', sample('before'), sample('after'), '--fail-on-regression').status, 0);
});

test('bad input exits 2 with a message', () => {
  const missing = run('analyze', 'does-not-exist.json');
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /Cannot read/);
  assert.equal(run('analyze', sample('before'), '--format', 'xml').status, 2);
  assert.equal(run('frobnicate').status, 2);
});
