#!/usr/bin/env node
import {once} from 'node:events';
import {mkdir, readFile, readdir, stat, writeFile} from 'node:fs/promises';
import path from 'node:path';

import {analyzeSession, compareReports, compareToMarkdown, mergeSessions, reportToMarkdown, TOOL} from '../core/index.js';
import {androidDevice, androidDevices, platformTools, startAdbReverse} from '../server/adb.mjs';
import {benchNotes, runBench} from '../server/bench.mjs';
import {DEFAULT_PORT, createPerfServer, lanAddresses} from '../server/server.mjs';

const USAGE = `${TOOL.name} ${TOOL.version}

Usage:
  seismo serve   [--port ${DEFAULT_PORT}] [--lan] [--load session.json] [--no-adb]
  seismo demo    [--port ${DEFAULT_PORT}]
  seismo analyze <recording...> [--format md|json] [--out file] [--config file]
  seismo compare <before> <after> [--format md|json] [--out file]
                [--config file] [--fail-on-regression] [--all]
  seismo compare --before <recording...> --after <recording...> [...]
  seismo merge   <recording...> --out file
  seismo bench   --app <application id> --out folder [--runs 10] [--flow command]
                [--before a.apk --after b.apk] [--wait 5] [--timeout 120]
                [--device serial] [--port 8790] [--config file]
                [--fail-on-regression]

serve     Start the dashboard. The app posts to it while you use it.
          --lan lets other machines open the dashboard (the app can always post).
demo      Open the dashboard on a real recording of the example app. No app needed.
analyze   Print the report for a recording.
compare   Compare two recordings. Exits 1 with --fail-on-regression when any
          metric regressed significantly, for CI.
merge     Join recordings of the same flow into one file.
bench     Android. Launch the app --runs times, run --flow each time, and save
          one recording per launch. With two builds, install them in turn
          (A B B A ...), --runs times each, and compare them at the end.
          --flow is any command: a script with adb, or "maestro test flow.yaml".
          Without it, each round is a cold start and --wait seconds.

A recording is a session file, or a folder: every .json file in it is used.
Several recordings on one side count as one, so ten app launches with one
cold start each are ten cold starts.

--config  JSON file: {"thresholds": {"loadGoodMs": 800, ...}}. See docs/METRICS.md.
`;

class UsageError extends Error {}

function parseArgs(argv) {
  const positional = [];
  const flags = {before: [], after: []};
  let files = positional;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith('--')) {
      files.push(arg);
      continue;
    }
    const name = arg.slice(2);
    if (name === 'before' || name === 'after') files = flags[name];
    else if (['lan', 'no-adb', 'fail-on-regression', 'all', 'help'].includes(name)) flags[name] = true;
    else if (['port', 'load', 'format', 'out', 'config', 'app', 'runs', 'flow', 'wait', 'timeout', 'device'].includes(name)) {
      if (argv[index + 1] == null) throw new UsageError(`--${name} needs a value`);
      flags[name] = argv[++index];
    } else {
      throw new UsageError(`Unknown option --${name}`);
    }
  }
  return {positional, flags};
}

async function readJsonFile(file) {
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    throw new UsageError(`Cannot read ${file}: ${error.code ?? error.message}`);
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new UsageError(`${file} is not valid JSON: ${error.message}`);
  }
}

async function options(flags) {
  if (!flags.config) return {};
  const config = await readJsonFile(flags.config);
  return {thresholds: config.thresholds ?? {}};
}

async function output(flags, text) {
  if (flags.out) {
    await writeFile(flags.out, text.endsWith('\n') ? text : `${text}\n`);
    console.error(`Wrote ${flags.out}`);
  } else {
    process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
  }
}

function format(flags) {
  const value = flags.format ?? 'md';
  if (value !== 'md' && value !== 'json') throw new UsageError('--format must be md or json');
  return value;
}

/** Files named directly, and those inside folders, with run-2 before run-10. */
async function recordingFiles(places) {
  const files = await Promise.all(places.map(async place => {
    const info = await stat(place).catch(error => { throw new UsageError(`Cannot read ${place}: ${error.code ?? error.message}`); });
    if (!info.isDirectory()) return [place];
    const names = (await readdir(place)).filter(name => name.endsWith('.json')).sort((a, b) => a.localeCompare(b, 'en', {numeric: true}));
    if (names.length === 0) throw new UsageError(`${place} has no recordings (.json files).`);
    return names.map(name => path.join(place, name));
  }));
  return files.flat();
}

async function readRecordings(places) {
  const inputs = await Promise.all((await recordingFiles(places)).map(readJsonFile));
  if (inputs.length === 1) return inputs[0];
  try {
    const {session, warnings} = mergeSessions(inputs, places.length === 1 ? path.basename(path.resolve(places[0])) : null);
    for (const warning of warnings) console.error(`${places.join(' ')}: ${warning}`);
    return session;
  } catch (error) {
    throw new UsageError(`${places.join(' ')}: ${error.message}`);
  }
}

async function analyzeRecordings(places, opts) {
  const input = await readRecordings(places);
  try {
    return analyzeSession(input, opts);
  } catch (error) {
    throw new UsageError(`${places.join(' ')}: ${error.message}`);
  }
}

function wholeNumber(flags, name, fallback, least) {
  const value = flags[name] == null ? fallback : Number(flags[name]);
  if (!Number.isInteger(value) || value < least) throw new UsageError(`--${name} must be a whole number of at least ${least}`);
  return value;
}

async function chooseDevice(wanted) {
  const serials = await androidDevices().catch(error => { throw new UsageError(error.message); });
  if (wanted && !serials.includes(wanted)) throw new UsageError(`${wanted} is not connected.${serials.length ? ` Connected: ${serials.join(', ')}` : ''}`);
  if (!wanted && serials.length !== 1) throw new UsageError(serials.length ? `Several devices are connected. Pick one with --device: ${serials.join(', ')}` : 'No Android device or emulator is connected.');
  return wanted ?? serials[0];
}

async function bench(flags) {
  const {app, out, flow} = flags;
  if (!app || !out) throw new UsageError('bench needs --app and --out');
  // It becomes part of a command that runs on the device.
  if (!/^[A-Za-z][\w]*(\.[A-Za-z][\w]*)+$/.test(app)) throw new UsageError(`"${app}" is not an application id, such as com.example.shop`);
  const {before, after} = flags;
  if (before.length !== after.length || before.length > 1) throw new UsageError('bench takes one build for --before and one for --after, or neither');
  for (const build of [...before, ...after]) if (!(await stat(build).catch(() => null))?.isFile()) throw new UsageError(`Cannot read ${build}`);
  const sides = before.length ? [{name: 'before', build: before[0]}, {name: 'after', build: after[0]}] : [{name: 'recordings', build: null}];
  const runs = wholeNumber(flags, 'runs', 10, 1);
  const waitMs = wholeNumber(flags, 'wait', 5, 0) * 1000;
  const timeoutMs = wholeNumber(flags, 'timeout', 120, 1) * 1000;
  const port = wholeNumber(flags, 'port', DEFAULT_PORT, 1);
  const opts = await options(flags);
  await mkdir(out, {recursive: true});
  if ((await readdir(out)).length > 0) throw new UsageError(`${out} is not empty. Give each bench its own folder, so rounds from different days are not mixed.`);
  const device = androidDevice(await chooseDevice(flags.device), app);

  // No CPU sampling: reading a profile pauses the app that is being measured.
  const server = createPerfServer({cpu: false});
  server.listen(port, '0.0.0.0');
  await Promise.race([once(server, 'listening'), once(server, 'error').then(([error]) => { throw error; })]).catch(error => {
    throw new UsageError(error.code === 'EADDRINUSE' ? `Port ${port} is in use. Stop \`seismo serve\` first.` : error.message);
  });
  try {
    await device.forward(port);
    const env = {...process.env, PATH: `${process.env.PATH ?? ''}${path.delimiter}${platformTools()}`};
    const rounds = await runBench({sides, runs, device, link: server.link, flow, waitMs, timeoutMs, out, env, log: line => console.error(line)});
    for (const note of benchNotes(rounds, sides)) console.error(note);
    const folders = sides.map(({name}) => path.join(out, name));
    const missing = sides.find(({name}) => !rounds.some(row => row.build === name && row.ok));
    if (missing) throw new UsageError(`No round of "${missing.name}" worked, so there is nothing to report.`);
    if (sides.length === 1) {
      await writeFile(path.join(out, 'report.md'), reportToMarkdown(await analyzeRecordings(folders, opts)));
      console.log(`Report: ${path.join(out, 'report.md')}`);
      return 0;
    }
    const comparison = compareReports(await analyzeRecordings([folders[0]], opts), await analyzeRecordings([folders[1]], opts));
    const text = compareToMarkdown(comparison, {showUnchanged: flags.all});
    await writeFile(path.join(out, 'report.md'), text);
    process.stdout.write(text);
    return flags['fail-on-regression'] && !comparison.passed ? 1 : 0;
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

async function main(argv) {
  const [command, ...rest] = argv;
  if (!command || command === 'help' || command === '--help') {
    process.stdout.write(USAGE);
    return 0;
  }
  const {positional, flags} = parseArgs(rest);
  const sided = flags.before.length > 0 || flags.after.length > 0;
  if (sided && command !== 'compare' && command !== 'bench') throw new UsageError('--before and --after belong to compare and bench');

  if (command === 'serve' || command === 'demo') {
    const port = flags.port ? Number(flags.port) : DEFAULT_PORT;
    if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new UsageError('--port must be a port number');
    const loadSession = flags.load ? {name: path.basename(flags.load), data: await readJsonFile(flags.load)} : null;
    const server = createPerfServer({allowLan: Boolean(flags.lan), loadSession});
    server.on('error', error => {
      console.error(error.code === 'EADDRINUSE' ? `Port ${port} is in use. Is the dashboard already running? Try --port.` : error.message);
      process.exit(2);
    });
    server.listen(port, '0.0.0.0', () => {
      console.log(`Dashboard: http://localhost:${port}${command === 'demo' ? '/?sample' : ''}`);
      if (command === 'demo') return;
      const lan = lanAddresses(port);
      if (lan.length) console.log(`App can post from the LAN to: ${lan.join('  ')}${flags.lan ? ' (dashboard open to the LAN)' : ''}`);
      console.log(loadSession ? `Showing ${loadSession.name}. A connecting app replaces it.` : 'Waiting for a dev build of the app to connect...');
      if (!flags['no-adb']) startAdbReverse(port);
    });
    return null;
  }

  if (command === 'analyze') {
    if (positional.length === 0) throw new UsageError('analyze needs a recording');
    const report = await analyzeRecordings(positional, await options(flags));
    await output(flags, format(flags) === 'json' ? JSON.stringify(report, null, 2) : reportToMarkdown(report));
    return 0;
  }

  if (command === 'bench') {
    if (positional.length > 0) throw new UsageError(`bench does not take "${positional[0]}"`);
    return bench(flags);
  }

  if (command === 'merge') {
    if (positional.length === 0 || !flags.out) throw new UsageError('merge needs recordings and --out');
    await output(flags, JSON.stringify(await readRecordings(positional)));
    return 0;
  }

  if (command === 'compare') {
    if (sided ? positional.length > 0 || !flags.before.length || !flags.after.length : positional.length !== 2) {
      throw new UsageError('compare needs two recordings or folders, or --before <recording...> --after <recording...>');
    }
    const [before, after] = sided ? [flags.before, flags.after] : positional.map(place => [place]);
    const opts = await options(flags);
    const comparison = compareReports(await analyzeRecordings(before, opts), await analyzeRecordings(after, opts));
    await output(flags, format(flags) === 'json' ? JSON.stringify(comparison, null, 2) : compareToMarkdown(comparison, {showUnchanged: flags.all}));
    return flags['fail-on-regression'] && !comparison.passed ? 1 : 0;
  }

  throw new UsageError(`Unknown command "${command}"`);
}

try {
  const code = await main(process.argv.slice(2));
  if (code != null) process.exitCode = code;
} catch (error) {
  if (error instanceof UsageError) {
    console.error(`seismo: ${error.message}\n\n${USAGE}`);
    process.exitCode = 2;
  } else {
    throw error;
  }
}
