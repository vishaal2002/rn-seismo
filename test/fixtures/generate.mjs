#!/usr/bin/env node
// Writes two SYNTHETIC sessions of a fictional shop app: `before.json` has a
// problem for every diagnostic rule, `after.json` the same flow without them.
// They exist for the tests only; the samples in examples/ are real recordings.
// Output is deterministic (seeded), so committed samples can be regenerated exactly.
//
//   node test/fixtures/generate.mjs [outDir]
import {mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const MB = 1024 * 1024;
const SAMPLE_MS = 2000;
const REFRESH_HZ = 60;

function mulberry32(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class Sim {
  constructor(seed) {
    this.rnd = mulberry32(seed);
    this.t = 1000;
    this.nextSample = this.t + SAMPLE_MS;
    this.events = [];
    this.screen = 'Home';
    this.heapFloor = 38 * MB;
    this.pendingDropped = 0;
    this.pendingWorst = 1000 / REFRESH_HZ;
    this.focusAt = this.t;
    this.mounted = new Set();
  }

  j(base, spread = 0.12) {
    return Math.max(0, base * (1 + (this.rnd() * 2 - 1) * spread));
  }

  push(event) {
    this.events.push({screen: this.screen, ...event});
  }

  advance(ms) {
    const target = this.t + ms;
    while (this.nextSample <= target) {
      this.t = this.nextSample;
      const frames = Math.round((SAMPLE_MS / 1000) * REFRESH_HZ) - this.pendingDropped;
      this.push({kind: 'frames', at: this.t, windowMs: SAMPLE_MS, frames, dropped: this.pendingDropped, slow: Math.ceil(this.pendingDropped / 2), worstMs: this.pendingWorst, refreshHz: REFRESH_HZ});
      const heap = this.heapFloor + this.rnd() * 3 * MB;
      this.push({kind: 'memory', at: this.t, scope: 'js-heap', bytes: heap, source: 'HermesInternal.getInstrumentedStats'});
      this.push({kind: 'memory', at: this.t, scope: 'process', bytes: 180 * MB + heap * 1.4, source: 'native probe'});
      this.pendingDropped = this.rnd() < 0.3 ? 1 : 0;
      this.pendingWorst = this.j(18, 0.1);
      this.nextSample += SAMPLE_MS;
    }
    this.t = target;
  }

  tap() {
    this.push({kind: 'touch', at: this.t, x: Math.round(this.j(200, 0.5)), y: Math.round(this.j(400, 0.5))});
    this.advance(this.j(25));
  }

  navigate(screen) {
    const from = this.screen;
    this.screen = screen;
    this.focusAt = this.t;
    this.push({kind: 'navigation', at: this.t, from});
  }

  ready(warm = false) {
    this.push({kind: 'ready', at: this.t, sinceFocusMs: this.t - this.focusAt, warm});
  }

  /** A screen-tree commit plus the <Profiled> regions inside it; a long one blocks the JS thread. */
  commit(phase, ms, regions = []) {
    const start = this.t;
    this.advance(ms);
    this.push({kind: 'commit', at: this.t, id: 'screen-tree', phase, actualDuration: ms, baseDuration: ms * 1.3, startTime: start});
    for (const region of regions) {
      this.push({kind: 'commit', at: this.t, id: region.id, phase: region.phase ?? phase, actualDuration: region.ms, baseDuration: region.ms * 1.2, startTime: start});
    }
    if (ms >= 32) this.push({kind: 'js-gap', at: this.t + 1, gapMs: ms + this.j(6)});
  }

  dispatch(type, ms) {
    this.advance(ms);
    this.push({kind: 'dispatch', at: this.t, type, durationMs: ms});
  }

  /** Requests that start together; time advances to the last response. */
  parallel(calls) {
    const start = this.t;
    const ends = calls.map(([method, url, ms, status = 200]) => {return {method, url, ms, status, at: start + ms}});
    for (const call of ends.sort((a, b) => a.at - b.at)) {
      this.advance(call.at - this.t);
      this.push({kind: 'request', at: call.at, method: call.method, path: call.url, durationMs: call.ms, status: call.status});
    }
  }

  sequential(calls) {
    for (const call of calls) {
      this.parallel([call]);
      this.advance(this.j(8));
    }
  }

  whyRender(component, reason, changed) {
    this.push({kind: 'render-cause', at: this.t, component, reason, changed});
  }

  scroll(ms, droppedPerSecond, worstMs) {
    this.pendingDropped += Math.round((ms / 1000) * droppedPerSecond);
    this.pendingWorst = Math.max(this.pendingWorst, worstMs);
    this.advance(ms);
  }
}

function orderList(sim, fixed, cold) {
  sim.tap();
  sim.navigate('OrderList');
  if (!cold) {
    sim.commit('update', sim.j(6));
    sim.ready(true);
    sim.advance(sim.j(1500));
    return;
  }
  sim.commit('mount', sim.j(fixed ? 22 : 48), [{id: 'OrderList.rows', ms: sim.j(fixed ? 14 : 38)}]);
  const calls = [['GET', 'https://api.example.test/api/orders', sim.j(420)]];
  if (!fixed) calls.push(['GET', 'https://api.example.test/api/orders', sim.j(450)]);
  sim.parallel(calls);
  sim.dispatch('orders/received', sim.j(fixed ? 3 : 21));
  sim.commit('update', sim.j(fixed ? 18 : 64), [{id: 'OrderList.rows', ms: sim.j(fixed ? 12 : 52)}]);
  for (let i = 0; i < (fixed ? 2 : 14); i += 1) {
    sim.whyRender('OrderRow', fixed ? 'value' : 'identity-only', fixed
      ? [{key: 'order', change: 'value'}]
      : [{key: 'onPress', change: 'function'}, {key: 'style', change: 'identity'}]);
  }
  sim.ready();
  sim.advance(sim.j(400));
  sim.tap();
  sim.scroll(sim.j(2500), fixed ? 2 : 14, fixed ? 24 : 120);
}

function orderDetail(sim, fixed) {
  sim.tap();
  sim.navigate('OrderDetail');
  sim.commit('mount', sim.j(fixed ? 20 : 34), [{id: 'OrderDetail.items', ms: sim.j(fixed ? 8 : 12)}]);
  const id = String(1000 + Math.floor(sim.rnd() * 9000));
  const calls = [
    ['GET', `https://api.example.test/api/orders/${id}`, sim.j(380)],
    ['GET', `https://api.example.test/api/orders/${id}/items`, sim.j(340)],
    ['GET', `https://api.example.test/api/customers/${id}`, sim.j(300)],
  ];
  if (fixed) sim.parallel(calls);
  else sim.sequential(calls);
  // The "before" build re-keys the items list on every response, remounting it.
  for (let i = 0; i < (fixed ? 1 : 3); i += 1) {
    sim.commit('update', sim.j(fixed ? 16 : 140), [{id: 'OrderDetail.items', ms: sim.j(fixed ? 11 : 120), phase: fixed ? 'update' : 'mount'}]);
  }
  if (!fixed) sim.heapFloor += 3.2 * MB;
  sim.ready();
  sim.advance(sim.j(3000));
}

function settings(sim) {
  sim.tap();
  sim.navigate('Settings');
  sim.commit('mount', sim.j(12));
  sim.parallel([['GET', 'https://api.example.test/api/me/preferences', sim.j(260)]]);
  sim.commit('update', sim.j(5));
  sim.advance(sim.j(2500));
}

function back(sim, screen) {
  sim.tap();
  sim.navigate(screen);
  sim.commit('update', sim.j(4));
  sim.ready(true);
  sim.advance(sim.j(1200));
}

export function generate({fixed, seed}) {
  const sim = new Sim(seed);
  sim.push({kind: 'navigation', at: sim.t, from: 'recording'});
  sim.advance(800);
  for (let round = 0; round < 6; round += 1) {
    orderList(sim, fixed, true);
    orderDetail(sim, fixed);
    back(sim, 'OrderList');
    back(sim, 'Home');
    if (round % 2 === 0) {
      settings(sim);
      back(sim, 'Home');
    }
  }
  sim.advance(2500);
  return {
    format: 'rnspa-session',
    version: 1,
    label: fixed ? 'after (synthetic sample)' : 'before (synthetic sample)',
    createdAt: fixed ? '2026-01-02T10:00:00.000Z' : '2026-01-01T10:00:00.000Z',
    app: {name: 'Example Shop (synthetic)', version: fixed ? '1.1.0' : '1.0.0'},
    device: {platform: 'android', osVersion: '15', model: 'Synthetic Device', emulator: false},
    build: 'debug',
    clock: 'performance.now',
    memoryStatus: {status: 'available', source: 'HermesInternal.getInstrumentedStats'},
    probes: [],
    lost: 0,
    overheadMs: [0.4, 0.5, 0.6],
    events: sim.events,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const outDir = path.resolve(process.argv[2] ?? path.dirname(fileURLToPath(import.meta.url)));
  await mkdir(outDir, {recursive: true});
  await writeFile(path.join(outDir, 'before.json'), `${JSON.stringify(generate({fixed: false, seed: 7}), null, 1)}\n`);
  await writeFile(path.join(outDir, 'after.json'), `${JSON.stringify(generate({fixed: true, seed: 11}), null, 1)}\n`);
  console.log(`Wrote before.json and after.json to ${outDir}`);
}
