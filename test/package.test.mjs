// What an app gets from npm: the files, entry points and versions have to agree.
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {test} from 'node:test';

import {TOOL} from '../core/index.js';

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const {withSeismoProfiling} = createRequire(import.meta.url)('../metro.js');

test('the report names the published version, and the changelog has an entry for it', () => {
  assert.equal(TOOL.version, manifest.version);
  assert.match(readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8'), new RegExp(`^## ${manifest.version.replaceAll('.', '\\.')}`, 'm'));
});

test('every entry point exists and is in the package', () => {
  const targets = Object.values(manifest.exports).flatMap(entry => (typeof entry === 'string' ? [entry] : Object.values(entry)));
  for (const target of targets) {
    // Built by `prepack`, so absent from a fresh checkout.
    if (!target.startsWith('./types/')) assert.ok(existsSync(new URL(`../${target}`, import.meta.url)), target);
    const [top] = target.slice(2).split('/');
    assert.ok(top === 'package.json' || manifest.files.includes(top), `${target} is not in "files"`);
  }
});

test('the profiling renderer replaces the production one, and nothing else', () => {
  const asked = [];
  const context = {resolveRequest: (_, name) => asked.push(name)};
  const {resolver} = withSeismoProfiling({resolver: {sourceExts: ['ts']}}, {enabled: true});
  assert.deepEqual(resolver.sourceExts, ['ts']);
  for (const name of ['../implementations/ReactFabric-prod', '../implementations/ReactNativeRenderer-prod', './my-prod', 'react']) resolver.resolveRequest(context, name, 'android');
  assert.deepEqual(asked, ['../implementations/ReactFabric-profiling', '../implementations/ReactNativeRenderer-profiling', './my-prod', 'react']);
});

test('a resolver the app already has is still used, and nothing changes unless asked', () => {
  const own = (_, name) => name;
  const config = {resolver: {resolveRequest: own}};
  assert.equal(withSeismoProfiling(config, {enabled: true}).resolver.resolveRequest({}, 'x/ReactFabric-prod', 'ios'), 'x/ReactFabric-profiling');
  assert.equal(withSeismoProfiling(config, {enabled: false}), config);
});
