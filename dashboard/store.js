// The recording on screen, its report, and what the user has picked. Views read
// from here and call the actions; app.js decides when to draw again.
import {analyzeSession, compareReports, mergeSessions, normalizeSession, SESSION_FORMAT, SESSION_VERSION} from '/core/index.js';

const DEVICE_STALE_MS = 6000;

export const live = {online: false, source: 'live', meta: null, sources: {}, events: [], lost: 0, overheadMs: [], label: null, startedAt: null, cpu: 'off', previousEvents: 0};
export const ui = {
  page: 'screen', screen: null, picked: false, visit: null, tree: null,
  /** Fixes switched on in the what-if view, by ledger id. */
  fixes: new Set(), open: null, span: 'load', allVisits: false, held: 300, runs: 12,
};
let file = null;
let baseline = null;
let report = null;
let stale = true;
let listener = () => undefined;

export const onChange = next => { listener = next; };
export const changed = () => listener();

export const deviceLive = () => !file && live.online && live.meta != null && Date.now() - live.meta.receivedAt < DEVICE_STALE_MS;
export const isRecording = () => deviceLive() && live.meta.recording;
export const openedFile = () => file;
export const currentBaseline = () => baseline;

function session() {
  if (file) return file.session;
  const meta = live.meta ?? {};
  return {
    format: SESSION_FORMAT, version: SESSION_VERSION, label: live.label, createdAt: live.startedAt, app: meta.app ?? null, device: meta.device ?? null,
    build: meta.build ?? 'debug', clock: meta.clock ?? 'performance.now', memoryStatus: meta.memoryStatus ?? null, probes: meta.probes ?? [],
    signals: {commits: meta.signals?.commits === true, inputs: meta.signals?.inputs === true, cpu: live.cpu === 'sampling' || live.events.some(event => event.kind === 'cpu') || meta.signals?.cpu === true},
    sources: live.sources, lost: live.lost, overheadMs: live.overheadMs, events: live.events,
  };
}

export function currentReport() {
  if (stale || !report) {
    const now = isRecording() && live.meta.now != null ? live.meta.now + Date.now() - live.meta.receivedAt : undefined;
    report = analyzeSession(session(), {trusted: true, now});
    stale = false;
  }
  return report;
}
export const invalidate = () => { stale = true; };
export const comparison = () => (baseline ? compareReports(baseline.report, currentReport()) : null);

function load(text, name) {
  const {session: loaded, warnings} = normalizeSession(JSON.parse(text));
  return {name: loaded.label ?? name, session: loaded, warnings};
}

/** Several files of the same flow, such as one per app launch, open as one recording. */
async function loadFiles(files) {
  if (files.length === 1) return load(await files[0].text(), files[0].name);
  const name = `${files.length} recordings`;
  const inputs = await Promise.all([...files].map(async one => JSON.parse(await one.text())));
  const {session: loaded, warnings} = mergeSessions(inputs, name);
  return {name, session: loaded, warnings};
}

function resetPicks() {
  Object.assign(ui, {visit: null, tree: null, fixes: new Set(), open: null});
}

export async function openFiles(files) {
  file = await loadFiles(files);
  resetPicks();
  invalidate();
}
async function showSample(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error('The sample recording is missing from this install.');
  file = {...load(await response.text(), 'Sample'), sample: url};
  resetPicks();
  invalidate();
}
export const openSample = () => showSample('/sample');
/** The sample app after its problems were fixed, with the first sample as the baseline. */
export async function compareSample() {
  keepAsBaseline();
  await showSample('/sample-fixed');
}
export function closeFile() {
  file = null;
  resetPicks();
  invalidate();
}
export async function openBaseline(files) {
  const loaded = await loadFiles(files);
  baseline = {name: loaded.name, report: analyzeSession(loaded.session, {trusted: true})};
}
export function keepAsBaseline() {
  baseline = {name: file?.name ?? `Recording from ${new Date().toLocaleTimeString()}`, report: currentReport()};
}
export const dropBaseline = () => { baseline = null; };

/** Reads the live stream. Calls `changed` on anything new. */
export function connect() {
  const stream = new EventSource('/stream');
  stream.onopen = () => { live.online = true; };
  stream.onerror = () => {
    live.online = false;
    changed();
  };
  stream.onmessage = message => {
    const {type, ...payload} = JSON.parse(message.data);
    if (type === 'snapshot') {
      const {previousEvents, startedAt, label, source, cpu, events, sources, overheadMs} = payload;
      Object.assign(live, {previousEvents, startedAt, label, source, cpu, events, sources, overheadMs});
      if (!file) resetPicks();
    }
    if (type === 'sources') live.sources = payload.sources;
    if (type === 'cpu') live.cpu = payload.cpu;
    if (type === 'delta') {
      live.events.push(...payload.events);
      // CPU explanations arrive after the pause they explain.
      if (payload.events.some(event => event.kind === 'cpu')) live.events.sort((a, b) => a.at - b.at);
      if (payload.overheadMs != null) live.overheadMs.push(payload.overheadMs);
    }
    if (type === 'snapshot' || type === 'delta') Object.assign(live, {meta: payload.meta, lost: payload.lost});
    if (!file) invalidate();
    changed();
  };
}

export async function send(body) {
  const response = await fetch('/command', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
  if (!response.ok) throw new Error(await response.text());
}
/** The code at a component or sampled function. Null for files on another machine. */
export async function excerpt(name, place) {
  if (file) return null;
  const response = await fetch(`/source?${new URLSearchParams({name, place})}`);
  return response.ok ? response.json() : null;
}
export async function openInEditor(name, place) {
  const response = await fetch(`/open?${new URLSearchParams({name, place})}`, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: '{}'});
  if (!response.ok) throw new Error(await response.text());
}
