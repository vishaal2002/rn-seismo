// Dev server: receives events from the app (POST /ingest), streams them to the
// dashboard (GET /stream, server-sent events), relays start/stop/clear back to
// the app, and serves the dashboard plus the analysis engine. No dependencies.
//
// Only /ingest is reachable from other machines (a phone on Wi-Fi must post to
// it). Everything that reads data or controls recording answers loopback
// clients only, unless started with allowLan.
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {readFile} from 'node:fs/promises';

import {SESSION_FORMAT, SESSION_VERSION, normalizeEvents, normalizeSession} from '../core/index.js';
import {createCpuWatcher} from './cpu.mjs';
import {openInEditor, readExcerpt, resolveSources} from './metro.mjs';

export const DEFAULT_PORT = 8790;
const MAX_EVENTS = 200_000;
const MAX_BODY_BYTES = 10 * 1024 * 1024;
const MAX_OVERHEAD_SAMPLES = 2000;
const COMMANDS = new Set(['start', 'stop', 'clear', 'cancel-pilot']);
const MAX_VISITS = 40;
const MAX_HOLD_MS = 5000;
const DASHBOARD_DIR = new URL('../dashboard/', import.meta.url);
const CORE_DIR = new URL('../core/', import.meta.url);
const ASSET = /^\/((?:vendor\/)?[a-z][\w-]*\.(html|css|js|svg|woff2))$/;
const TYPES = {html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', svg: 'image/svg+xml', woff2: 'font/woff2'};
const SAMPLES = {'/sample': 'before.json', '/sample-fixed': 'after.json'};
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

function emptyState() {
  return {source: 'live', runId: null, session: null, meta: null, events: [], lost: 0, rejected: 0, overheadMs: [], startedAt: null, label: null, nextSeq: null, sources: {}, metroPort: null, cpu: 'off'};
}

/** Builds a v1 session document from server state. */
export function toSession(state) {
  const meta = state.meta ?? {};
  return {
    format: SESSION_FORMAT,
    version: SESSION_VERSION,
    label: state.label,
    createdAt: state.startedAt,
    app: meta.app ?? null,
    device: meta.device ?? null,
    build: meta.build ?? 'debug',
    clock: meta.clock ?? 'performance.now',
    memoryStatus: meta.memoryStatus ?? null,
    probes: meta.probes ?? [],
    signals: meta.signals ? {...meta.signals, cpu: state.cpu === 'sampling' || state.events.some(event => event.kind === 'cpu')} : null,
    sources: state.sources,
    lost: state.lost,
    overheadMs: state.overheadMs,
    events: state.events,
  };
}

export function createPerfServer({allowLan = false, loadSession = null, cpu = true, log = console.log} = {}) {
  let state = emptyState();
  // The run a JS reload or new recording replaced, kept so it can still be saved (e.g. just before a crash).
  let previous = null;
  let commands = [];
  const clients = new Set();

  if (loadSession) {
    const {session, warnings} = normalizeSession(loadSession.data);
    state = {
      ...emptyState(), source: 'file', label: session.label ?? loadSession.name, startedAt: session.createdAt,
      meta: {device: session.device, app: session.app, build: session.build, clock: session.clock, memoryStatus: session.memoryStatus, probes: session.probes, signals: session.signals},
      sources: session.sources, events: session.events, lost: session.lost, overheadMs: session.overheadMs,
    };
    for (const warning of warnings) log(`Loaded session: ${warning}`);
  }

  const send = (client, payload) => client.write(`data: ${JSON.stringify(payload)}\n\n`);
  const broadcast = payload => { for (const client of clients) send(client, payload); };
  const snapshot = () => {return {type: 'snapshot', source: state.source, label: state.label, startedAt: state.startedAt, meta: state.meta, sources: state.sources, cpu: state.cpu, events: state.events, lost: state.lost, rejected: state.rejected, overheadMs: state.overheadMs, previousEvents: previous?.events.length ?? 0}};

  // The recording being sampled. Explanations arrive after the fact, possibly once another recording has begun.
  let sampled = null;
  const watcher = createCpuWatcher({
    onEvents(raw) {
      const target = sampled;
      if (!target) return;
      const {events} = normalizeEvents(raw);
      target.events.push(...events);
      target.events.sort((a, b) => a.at - b.at);
      if (target === state) broadcast({type: 'delta', meta: state.meta, events, lost: state.lost, rejected: state.rejected, overheadMs: null});
    },
    onStatus(status) {
      if (!sampled) return;
      sampled.cpu = status;
      if (sampled === state) broadcast({type: 'cpu', cpu: status});
    },
  });

  function followRecording() {
    const {recording, clock} = state.meta;
    if (sampled && (sampled !== state || !recording)) {
      void watcher.stop().then(() => { sampled = null; });
      return;
    }
    if (!sampled && cpu && recording && state.metroPort != null && clock !== 'Date.now' && state.cpu !== 'unavailable') {
      sampled = state;
      void watcher.start(state.metroPort, state.runId);
    }
  }

  function ingest(body) {
    if (!body || typeof body !== 'object' || typeof body.runId !== 'string') throw new Error('ingest body needs a runId');
    const isNewRun = state.source !== 'live' || body.runId !== state.runId || body.session !== state.session;
    if (isNewRun) {
      if (state.events.length > 0) previous = state;
      state = {...emptyState(), runId: body.runId, session: body.session, startedAt: new Date().toISOString()};
    }
    // A batch the device re-sent after a timeout carries events this server already has.
    let raw = Array.isArray(body.events) ? body.events : [];
    const resent = typeof body.seq === 'number' && state.nextSeq != null && body.seq < state.nextSeq;
    if (typeof body.seq === 'number') {
      if (resent) raw = raw.slice(state.nextSeq - body.seq);
      state.nextSeq = Math.max(state.nextSeq ?? 0, body.seq + (Array.isArray(body.events) ? body.events.length : 0));
    }
    const {events, rejected} = normalizeEvents(raw);
    // The predecessor app link sent `memory` and `linkCostMs`; accept both shapes.
    const overhead = body.overheadMs ?? body.linkCostMs;
    state.meta = {
      device: body.device ?? null,
      app: body.app ?? null,
      build: typeof body.build === 'string' ? body.build : 'debug',
      clock: body.clock,
      memoryStatus: body.memoryStatus ?? body.memory ?? null,
      probes: Array.isArray(body.probes) ? body.probes : [],
      signals: {commits: body.signals?.commits === true, inputs: body.signals?.inputs === true},
      pilot: body.pilot ?? {state: 'idle'},
      canReopen: body.canReopen === true,
      recording: body.recording === true,
      screen: typeof body.screen === 'string' ? body.screen : null,
      now: typeof body.now === 'number' ? body.now : null,
      receivedAt: Date.now(),
    };
    if (Number.isInteger(body.metroPort) && body.metroPort > 0 && body.metroPort < 65536) state.metroPort = body.metroPort;
    if (!resent) state.lost += typeof body.lost === 'number' && body.lost > 0 ? body.lost : 0;
    state.rejected += rejected;
    if (typeof overhead === 'number' && Number.isFinite(overhead)) state.overheadMs.push(overhead);
    if (state.overheadMs.length > MAX_OVERHEAD_SAMPLES) state.overheadMs.splice(0, state.overheadMs.length / 2);
    for (const event of events) state.events.push(event);
    if (state.events.length > MAX_EVENTS) state.lost += state.events.splice(0, state.events.length - MAX_EVENTS).length;

    followRecording();
    if (sampled === state) watcher.note(events);
    if (isNewRun) broadcast(snapshot());
    else broadcast({type: 'delta', meta: state.meta, events, lost: state.lost, rejected: state.rejected, overheadMs: typeof overhead === 'number' ? overhead : null});
    if (body.frames && typeof body.frames === 'object' && Object.keys(body.frames).length > 0) void addSources(state, body.frames);
    const pending = commands;
    commands = [];
    return pending;
  }

  async function addSources(target, frames) {
    const resolved = await resolveSources(frames);
    if (!resolved) return;
    target.metroPort = resolved.port ?? target.metroPort;
    for (const [name, row] of Object.entries(resolved.sources)) {
      const known = target.sources[name];
      target.sources[name] = {used: row.used ?? known?.used ?? null, defined: row.defined ?? known?.defined ?? null, library: row.defined ? row.library : known?.library ?? row.library};
    }
    if (target === state) broadcast({type: 'sources', sources: state.sources});
  }

  /** Only positions Metro resolved for this recording can be opened or read, never a path a client sends. */
  function knownPlace(url) {
    const name = url.searchParams.get('name') ?? '';
    if (url.searchParams.get('place') === 'sampled') {
      return state.events.filter(event => event.kind === 'cpu').flatMap(event => event.path).find(call => call.name === name && call.file) ?? null;
    }
    const row = Object.hasOwn(state.sources, name) ? state.sources[name] : null;
    return row?.[url.searchParams.get('place') === 'used' ? 'used' : 'defined'] ?? row?.defined ?? row?.used ?? null;
  }

  function pilotCommand(plan) {
    const visits = Number(plan?.visits);
    const delayMs = Number(plan?.delayMs ?? 0);
    if (!Number.isInteger(visits) || visits < 1 || visits > MAX_VISITS || !(delayMs >= 0 && delayMs <= MAX_HOLD_MS)) return null;
    return {pilot: {visits, delayMs, request: typeof plan.request === 'string' ? plan.request : null}};
  }

  async function readJson(request) {
    if (!String(request.headers['content-type'] ?? '').startsWith('application/json')) {
      const error = new Error('expected Content-Type: application/json');
      error.status = 415;
      throw error;
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        const error = new Error('body too large');
        error.status = 413;
        throw error;
      }
      chunks.push(chunk);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }

  function localOnly(request) {
    if (allowLan) return true;
    const hostname = String(request.headers.host ?? '').replace(/:\d+$/, '');
    // The Host check stops DNS rebinding: a web page cannot read localhost through a domain it controls.
    return LOOPBACK.has(request.socket.remoteAddress) && LOCAL_HOSTNAMES.has(hostname);
  }

  const reply = (response, status, type, body, extra = {}) => {
    response.writeHead(status, {'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra});
    response.end(body);
  };

  const server = http.createServer(async (request, response) => {
    const {pathname} = new URL(request.url ?? '/', 'http://localhost');
    try {
      if (request.method === 'POST' && pathname === '/ingest') {
        const pending = ingest(await readJson(request));
        return reply(response, 200, 'application/json', JSON.stringify({commands: pending}));
      }
      if (!localOnly(request)) return reply(response, 403, 'text/plain', 'The dashboard only answers this machine. Start with --lan to allow other machines.');

      if (request.method === 'POST' && pathname === '/command') {
        const {command, pilot} = await readJson(request);
        if (pilot) {
          const run = pilotCommand(pilot);
          if (!run) return reply(response, 400, 'text/plain', `visits must be 1 to ${MAX_VISITS} and delayMs 0 to ${MAX_HOLD_MS}`);
          commands.push(run);
          return reply(response, 202, 'application/json', '{}');
        }
        if (!COMMANDS.has(command)) return reply(response, 400, 'text/plain', 'unknown command');
        commands.push(command);
        return reply(response, 202, 'application/json', '{}');
      }
      if (pathname === '/source' || pathname === '/open') {
        const place = knownPlace(new URL(request.url, 'http://localhost'));
        if (!place) return reply(response, 404, 'text/plain', 'no source position for this component');
        if (pathname === '/source') return reply(response, 200, 'application/json', JSON.stringify(await readExcerpt(place)));
        if (request.method !== 'POST' || state.metroPort == null) return reply(response, 409, 'text/plain', 'Metro is not connected');
        await readJson(request); // Refuses anything but JSON, which a cross-site form cannot send.
        await openInEditor(state.metroPort, place);
        return reply(response, 202, 'application/json', '{}');
      }
      if (pathname === '/stream') {
        response.writeHead(200, {'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive'});
        clients.add(response);
        send(response, snapshot());
        request.on('close', () => clients.delete(response));
        return undefined;
      }
      if (pathname === '/session') {
        const source = new URL(request.url ?? '/', 'http://localhost').searchParams.get('run') === 'previous' ? previous : state;
        if (!source) return reply(response, 404, 'text/plain', 'no previous run');
        const name = `seismo-${(source.startedAt ?? new Date().toISOString()).replace(/[:.]/g, '-')}.json`;
        return reply(response, 200, 'application/json', JSON.stringify(toSession(source)), {'Content-Disposition': `attachment; filename="${name}"`});
      }
      const core = /^\/core\/([\w-]+\.js)$/.exec(pathname);
      if (core) return reply(response, 200, 'text/javascript; charset=utf-8', await readFile(new URL(core[1], CORE_DIR)));
      if (SAMPLES[pathname]) return reply(response, 200, 'application/json', await readFile(new URL(`../examples/sessions/${SAMPLES[pathname]}`, import.meta.url)));
      const asset = ASSET.exec(pathname === '/' ? '/index.html' : pathname);
      if (asset) return reply(response, 200, TYPES[asset[2]], await readFile(new URL(asset[1], DASHBOARD_DIR)));
      return reply(response, 404, 'text/plain', 'not found');
    } catch (error) {
      if (error?.code === 'ENOENT') return reply(response, 404, 'text/plain', 'not found');
      return reply(response, error?.status ?? 400, 'text/plain', String(error?.message ?? error));
    }
  });

  const keepAlive = setInterval(() => { for (const client of clients) client.write(': keep-alive\n\n'); }, 15_000);
  keepAlive.unref();
  server.on('close', () => {
    clearInterval(keepAlive);
    void watcher.stop();
    for (const client of clients) client.end();
  });
  return server;
}

/** A USB Android device reaches this machine's localhost only after `adb reverse`. */
export function startAdbReverse(port, log = console.log) {
  const adb = path.join(
    process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT ?? path.join(os.homedir(), os.platform() === 'darwin' ? 'Library/Android/sdk' : 'Android/Sdk'),
    'platform-tools',
    os.platform() === 'win32' ? 'adb.exe' : 'adb',
  );
  const reversed = new Set();
  const run = () => execFile(adb, ['devices'], (error, stdout) => {
    if (error) return;
    for (const line of stdout.split('\n').slice(1)) {
      const [serial, status] = line.split('\t');
      if (status?.trim() !== 'device' || reversed.has(serial)) continue;
      execFile(adb, ['-s', serial, 'reverse', `tcp:${port}`, `tcp:${port}`], reverseError => {
        if (reverseError) return;
        reversed.add(serial);
        log(`adb reverse tcp:${port} set for ${serial}`);
      });
    }
  });
  run();
  const timer = setInterval(run, 10_000);
  timer.unref();
  return () => clearInterval(timer);
}

export function lanAddresses(port) {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter(address => address?.family === 'IPv4' && !address.internal)
    .map(address => `http://${address.address}:${port}`);
}
