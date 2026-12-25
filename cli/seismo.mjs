#!/usr/bin/env node
import {readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';

import {analyzeSession, compareReports, compareToMarkdown, reportToMarkdown, TOOL} from '../core/index.js';
import {DEFAULT_PORT, createPerfServer, lanAddresses, startAdbReverse} from '../server/server.mjs';

const USAGE = `${TOOL.name} ${TOOL.version}

Usage:
  seismo serve   [--port ${DEFAULT_PORT}] [--lan] [--load session.json] [--no-adb]
  seismo demo    [--port ${DEFAULT_PORT}]
  seismo analyze <session.json> [--format md|json] [--out file] [--config file]
  seismo compare <before.json> <after.json> [--format md|json] [--out file]
                [--config file] [--fail-on-regression] [--all]

serve     Start the dashboard. The app posts to it while you use it.
          --lan lets other machines open the dashboard (the app can always post).
demo      Open the dashboard on a real recording of the example app. No app needed.
analyze   Print the report for a recording.
compare   Compare two recordings. Exits 1 with --fail-on-regression when any
          metric regressed significantly, for CI.

--config  JSON file: {"thresholds": {"loadGoodMs": 800, ...}}. See docs/METRICS.md.
`;

class UsageError extends Error {}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith('--')) {
      positional.push(arg);
      continue;
    }
    const name = arg.slice(2);
    if (['lan', 'no-adb', 'fail-on-regression', 'all', 'help'].includes(name)) flags[name] = true;
    else if (['port', 'load', 'format', 'out', 'config'].includes(name)) {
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

async function analyzeFile(file, opts) {
  const data = await readJsonFile(file);
  try {
    return analyzeSession(data, opts);
  } catch (error) {
    throw new UsageError(`${file}: ${error.message}`);
  }
}

async function main(argv) {
  const [command, ...rest] = argv;
  if (!command || command === 'help' || command === '--help') {
    process.stdout.write(USAGE);
    return 0;
  }
  const {positional, flags} = parseArgs(rest);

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
    if (positional.length !== 1) throw new UsageError('analyze needs one session file');
    const report = await analyzeFile(positional[0], await options(flags));
    await output(flags, format(flags) === 'json' ? JSON.stringify(report, null, 2) : reportToMarkdown(report));
    return 0;
  }

  if (command === 'compare') {
    if (positional.length !== 2) throw new UsageError('compare needs a before and an after session file');
    const opts = await options(flags);
    const comparison = compareReports(await analyzeFile(positional[0], opts), await analyzeFile(positional[1], opts));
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
