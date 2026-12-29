import {avoidableMs, reportToMarkdown} from '/core/index.js';

import {blastMap} from './cascade.js';
import {countTo, el, figure, fill, hint, icon, ms, segmented, svg, toast} from './dom.js';
import {ledgerList} from './ledger.js';
import {comparePage, firstRun, qualityPage} from './pages.js';
import {requestPanel} from './requests.js';
import {ruler, unitFor} from './ruler.js';
import {
  closeFile, compareSample, comparison, connect, currentBaseline, currentReport, deviceLive, dropBaseline, isRecording, keepAsBaseline,
  live, onChange, openBaseline, openedFile, openFiles, openSample, send, ui,
} from './store.js';
import {drum, loadText, sparkTrace} from './trace.js';

const REDRAW_MS = 900;
const RECENT_VISITS = 8;
const REPEAT_VISITS = 10;
const MIN_SHOWN_MS = 1;
const RESPONSE_GOOD_MS = 200;
// Already told by the headline, the traces, the ledger or the request list.
const TOLD_ELSEWHERE = new Set(['wasted-renders', 'slow-render', 'slow-load', 'request-waterfall', 'slow-response', 'avoidable-rerenders']);

const bar = document.getElementById('bar');
const rail = document.getElementById('rail');
const main = document.getElementById('main');
const tip = document.getElementById('tip');
/** Live pieces of the screen view that a what-if switch updates in place. */
let parts = null;
/** The screen whose ruler has already been drawn in. Later redraws leave it standing. */
let introduced = null;

const attempt = async job => {
  try {
    await job();
  } catch (error) {
    toast(error.message);
  }
  draw();
};
const command = body => attempt(() => send(body));

// ---------- picking what to show ----------

const isTimed = visit => visit.load.status === 'measured' || visit.load.status === 'estimated';

/** The most ordinary visit: the one whose load is the median. */
function typicalVisit(visits) {
  const timed = visits.filter(visit => isTimed(visit) && !visit.load.warm).sort((a, b) => a.load.readyMs - b.load.readyMs);
  return timed[Math.floor((timed.length - 1) / 2)] ?? visits.findLast(visit => visit.trees.length > 0) ?? visits.at(-1);
}
const visitsOf = (report, screen) => report.visits.filter(visit => visit.screen === screen);

function mostWasteful(visit, sources) {
  const score = tree => avoidableMs(tree.nodes, sources) + tree.durationMs / 1000;
  return visit.trees.reduce((top, tree) => (!top || score(tree) > score(top) ? tree : top), null);
}

function whyNoTest(screen) {
  if (openedFile() || live.source === 'file') return 'Tests need the running app. Go back to the live app to run one.';
  if (!deviceLive()) return 'Connect the app to run a test.';
  if (!isRecording()) return 'Start recording to run a test.';
  if (live.meta.screen !== screen) return `Open ${screen} in the app to run a test.`;
  if (!live.meta.canReopen) return 'Pass your navigation ref to <Seismo navigation={ref}>, and open this screen from another one.';
  return null;
}

// ---------- chrome ----------

function statusText() {
  if (openedFile()) return `File: ${openedFile().name}`;
  if (live.source === 'file') return `File: ${live.label}`;
  if (!live.online) return 'The Seismo server stopped. Start it again and reload.';
  if (!live.meta) return 'Waiting for the app';
  if (!deviceLive()) return 'The app went quiet. It may be paused or closed.';
  const {device, pilot, screen} = live.meta;
  if (pilot?.state === 'running') return `Re-opening ${pilot.screen}, visit ${pilot.done + 1} of ${pilot.of}`;
  return `${device?.model ?? 'App'} on ${screen ?? 'an unknown screen'}`;
}

/** Only a connected app gets a mark beside its name. */
const statusState = () => (deviceLive() ? (isRecording() ? 'recording' : 'live') : null);

function theme() {
  const set = document.documentElement.dataset.theme;
  return set ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
}
function flipTheme() {
  const next = theme() === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  localStorage.setItem('seismo-theme', next);
  draw();
}

function saveReport() {
  const url = URL.createObjectURL(new Blob([reportToMarkdown(currentReport())], {type: 'text/markdown'}));
  el('a', {href: url, download: 'seismo-report.md'}).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function drawBar() {
  const recording = isRecording();
  const connected = deviceLive();
  const fileOpen = Boolean(openedFile());
  fill(bar,
    el('a', {class: 'mark', href: '#/'}, 'Seismo'),
    fileOpen
      ? el('button', {type: 'button', class: 'primary', onclick: () => { closeFile(); draw(); }}, icon('arrow-counter-clockwise'), 'Back to live')
      : el('button', {type: 'button', class: `primary${recording ? ' recording' : ''}`, disabled: !connected, title: 'Record or stop (R)', onclick: () => command({command: recording ? 'stop' : 'start'})}, icon(recording ? 'stop' : 'record'), recording ? 'Stop' : 'Record'),
    fileOpen ? null : el('button', {type: 'button', class: 'ghost', disabled: !connected || live.events.length === 0, onclick: () => command({command: 'clear'})}, icon('trash'), 'Clear'),
    el('p', {class: 'status', role: 'status', 'data-state': statusState()}, statusText()),
    el('label', {class: 'button ghost'}, icon('folder-open'), 'Open', el('input', {type: 'file', accept: '.json', multiple: true, class: 'visually-hidden', onchange: event => event.target.files.length && attempt(() => openFiles(event.target.files))})),
    fileOpen ? null : el('a', {class: `button ghost${live.events.length ? '' : ' off'}`, href: live.events.length ? '/session' : null, download: true}, icon('download-simple'), 'Save'),
    el('button', {type: 'button', class: 'ghost', disabled: currentReport().visits.length === 0, onclick: saveReport}, icon('copy'), 'Report'),
    el('button', {type: 'button', class: 'ghost square', 'aria-label': `Switch to ${theme() === 'dark' ? 'light' : 'dark'}`, onclick: flipTheme}, icon(theme() === 'dark' ? 'sun' : 'moon')));
}

const nameOf = screen => (screen.load.cold.p50 ?? screen.load.estimated.p50);

function drawRail(report) {
  const link = (href, active, ...children) => el('a', {href, class: active ? 'active' : null, 'aria-current': active ? 'page' : null}, children);
  fill(rail,
    report.screens.map(screen => {
      const visits = visitsOf(report, screen.screen);
      return link(`#/screen/${encodeURIComponent(screen.screen)}`, ui.page === 'screen' && ui.screen === screen.screen,
        el('span', {class: 'rail-name'}, screen.screen), el('span', {class: 'num'}, nameOf(screen) != null ? ms(nameOf(screen)) : ''),
        sparkTrace(typicalVisit(visits), screen.ledger));
    }),
    el('div', {class: 'rail-end'},
      link('#/compare', ui.page === 'compare', icon('git-diff'), 'Compare recordings'),
      report.visits.length ? link('#/quality', ui.page === 'quality', icon('question'), 'Recording quality') : null));
}

// ---------- the screen view ----------

/** One scale for the ruler and the fix list. The longest fix may exceed the load, since it counts whole visits. */
function lineUnit(screen) {
  const load = screen.load.cold.p50 ?? screen.load.estimated.p50 ?? 0;
  return unitFor(Math.max(load, 2 * Math.max(1, ...screen.ledger.map(row => Math.max(row.savedPerVisitMs, row.loadPerVisitMs)))));
}

function headline(screen, intro) {
  const {cold, estimated} = screen.load;
  const measured = cold.p50 != null;
  const load = cold.p50 ?? estimated.p50;
  const possible = Math.min(load ?? 0, screen.ledger.reduce((sum, row) => sum + row.loadPerVisitMs, 0));
  const wasted = screen.ledger.reduce((sum, row) => sum + row.savedPerVisitMs, 0);
  const shownLoad = el('p', {class: 'figure'}, load == null ? '' : figure(load));
  const after = el('p', {class: 'lead'});
  const unit = lineUnit(screen);
  const scale = load == null ? null : ruler({total: load, unit, intro, parts: screen.ledger.map(row => ({id: row.id, title: row.title, ms: row.loadPerVisitMs}))});
  let shown = load ?? 0;
  const predicted = () => Math.max(0, load - screen.ledger.filter(row => ui.fixes.has(row.id)).reduce((sum, row) => sum + row.loadPerVisitMs, 0));
  const explain = () => {
    const chosen = screen.ledger.filter(row => ui.fixes.has(row.id));
    if (chosen.length) return `with ${chosen.length === 1 ? 'the fix' : `the ${chosen.length} fixes`} you switched on. That is a prediction until you record it.`;
    if (possible >= MIN_SHOWN_MS && load != null) return [measured ? 'to load. ' : 'to load, estimated. ', el('span', {class: 'signal-text'}, `Up to ${ms(possible)} of it can come back.`)];
    if (load != null) return measured ? 'to load. Nothing measurable to win back.' : 'to load, estimated from when it went quiet.';
    return null;
  };
  const node = el('header', {class: 'headline'}, el('h1', {}, screen.screen),
    load == null
      ? el('p', {class: 'lead'}, wasted >= MIN_SHOWN_MS ? el('span', {class: 'signal-text'}, `${ms(wasted)} per visit can come back. `) : null, screen.observedVisits ? 'Load time could not be told from this recording.' : 'It was already open when recording began. Leave it and come back to time its load.')
      : [el('div', {class: 'reading'}, shownLoad, after), scale.node, el('p', {class: 'note'}, `Each line is ${ms(unit)} of the load.`)]);
  fill(after, explain());
  scale?.update(ui.fixes);
  if (ui.fixes.size && load != null) {
    shown = predicted();
    fill(shownLoad, figure(shown));
  }
  return {
    node,
    update() {
      if (load == null) return;
      const next = predicted();
      countTo(shownLoad, shown, next, figure);
      shown = next;
      scale.update(ui.fixes);
      fill(after, explain());
    },
  };
}

function responsePanel(screen) {
  if (screen.responses.length === 0) return null;
  const longest = Math.max(RESPONSE_GOOD_MS * 1.5, ...screen.responses.flatMap(row => row.durations));
  const x = value => 6 + (value / longest) * 288;
  return el('section', {class: 'sheet'}, el('h2', {}, 'How fast it answers'),
    el('ul', {class: 'responses'}, screen.responses.map(row => el('li', {},
      el('b', {}, row.label),
      hint(svg('svg', {class: 'plot', viewBox: '0 0 300 24', role: 'img', 'aria-label': row.durations.map(value => ms(value)).join(', ')},
        svg('path', {class: 'limit', d: `M${x(RESPONSE_GOOD_MS)} 2v20`}), row.durations.map(value => svg('circle', {class: 'dot delayed', cx: x(value), cy: 12, r: 4}))),
      () => [el('b', {}, `Slowest: ${ms(row.worst.durationMs)}`), el('p', {}, `${ms(row.worst.delayMs)} before the handler ran, ${ms(row.worst.handlerMs)} in it, ${ms(row.worst.durationMs - row.worst.delayMs - row.worst.handlerMs)} until the result was on screen.`)]),
      el('span', {class: 'num'}, ms(row.worst.durationMs))))),
    el('p', {class: 'note'}, `From finger to mounted result. The line is ${ms(RESPONSE_GOOD_MS)}, where an answer starts to feel late.`));
}

function otherFindings(report, screen) {
  const rows = report.findings.filter(row => (row.screen === screen.screen || row.screen == null) && !TOLD_ELSEWHERE.has(row.rule)
    && !(row.rule === 'js-freeze' && screen.ledger.some(fix => fix.kind === 'function')));
  if (rows.length === 0) return null;
  return el('section', {class: 'sheet'}, el('h2', {}, 'Also worth a look'), el('div', {class: 'others'}, rows.map(row => el('details', {},
    el('summary', {}, row.title, el('span', {class: 'note'}, `${row.confidence} confidence`)),
    row.evidence.map(text => el('p', {}, text)),
    row.cause ? el('p', {class: 'note'}, `${row.cause.basis === 'measured' ? 'Cause' : 'Likely cause'}: ${row.cause.text}`) : null,
    el('ul', {}, row.recommendations.map(text => el('li', {}, text)))))));
}

function visitTable(visits) {
  return el('details', {class: 'as-table'}, el('summary', {}, 'Read these visits as a table'),
    el('div', {class: 'scroll'}, el('table', {}, el('thead', {}, el('tr', {}, ['Visit', 'Load', 'Rendering', 'Changed nothing', 'JavaScript blocked', 'Requests'].map(text => el('th', {}, text)))),
      el('tbody', {}, visits.map(visit => el('tr', {}, [visit.index + 1, loadText(visit), ms(visit.render.totalMs), ms(visit.render.wastedMs), ms(visit.js.blockedMs), visit.requests.length].map(text => el('td', {}, String(text)))))))));
}

function drawScreen(report, screen) {
  const all = visitsOf(report, screen.screen);
  const selected = all.find(visit => visit.index === ui.visit) ?? typicalVisit(all);
  let recent = ui.allVisits ? all : all.slice(-RECENT_VISITS);
  if (!recent.includes(selected)) recent = [selected, ...recent.slice(1)];
  const tree = selected.trees.find(row => row.at === ui.tree) ?? mostWasteful(selected, report.sources);
  const head = headline(screen, introduced !== screen.screen && !isRecording());
  introduced = screen.screen;
  const drumBox = el('div', {class: 'drum-box'});
  const drawDrum = () => {
    const width = Math.floor(drumBox.clientWidth);
    if (width === 0) return;
    drumBox.replaceChildren(drum({
      visits: recent, ledger: screen.ledger, fixes: ui.fixes, width, span: ui.span, selected: selected.index,
      onVisit: visit => { if (visit !== selected) pick({visit: visit.index, tree: null}); },
      onBlock: (visit, picked) => pick({visit: visit.index, tree: picked?.at ?? null}),
    }));
  };
  const map = tree ? blastMap({
    tree, events: report.eventsNear(tree), sources: report.sources, ledger: screen.ledger, fixes: ui.fixes,
    onPick: id => { ui.open = id; drawLedger(); document.querySelector(`[data-fix="${CSS.escape(id)}"]`)?.scrollIntoView({block: 'nearest'}); },
  }) : null;
  const ledgerBox = el('div');
  const drawLedger = () => ledgerBox.replaceChildren(ledgerList({rows: screen.ledger, unit: lineUnit(screen), fixes: ui.fixes, open: ui.open, screen: screen.screen, report, onToggle: toggle, onOpen: id => { ui.open = id; keepFocus(drawLedger); }}));
  const why = whyNoTest(screen.screen);
  const pilot = deviceLive() ? live.meta.pilot : null;
  const order = selected.trees.indexOf(tree);
  const step = by => pick({visit: selected.index, tree: selected.trees[order + by].at});

  parts = {head, map, drawDrum, drawLedger, ledger: screen.ledger};
  drawLedger();
  fill(main,
    head.node,
    el('div', {class: 'columns'},
      el('div', {class: 'evidence'},
        el('section', {class: 'sheet'},
          el('div', {class: 'section-head'}, el('h2', {}, all.length === 1 ? 'One visit' : `${all.length} visits`),
            el('div', {class: 'actions'},
              segmented('Part of the visit', [['load', 'Load'], ['whole', 'Whole visit']], ui.span, span => pick({span})),
              all.length > RECENT_VISITS ? segmented('Visits shown', [[false, 'Recent'], [true, 'All']], ui.allVisits, allVisits => pick({allVisits})) : null,
              el('button', {type: 'button', class: 'quiet', disabled: Boolean(why) || pilot?.state === 'running', title: why ?? `Leave and re-open the screen ${REPEAT_VISITS} times`, onclick: () => command({pilot: {visits: REPEAT_VISITS, request: null, delayMs: 0}})}, icon('repeat'), `Repeat x${REPEAT_VISITS}`))),
          el('p', {class: 'note'}, 'The ink swells while JavaScript holds the thread, taller the longer it holds. ', el('span', {class: 'signal-text'}, 'This colour'), ' is time you can get back.'),
          drumBox, visitTable(all)),
        map ? el('section', {class: 'sheet'},
          el('div', {class: 'section-head'}, el('h2', {}, 'What one update set off'),
            el('div', {class: 'actions'}, el('span', {class: 'note'}, `Commit ${order + 1} of ${selected.trees.length} in this visit`),
              el('button', {type: 'button', class: 'quiet square', disabled: order <= 0, 'aria-label': 'Previous commit', onclick: () => step(-1)}, icon('caret-left')),
              el('button', {type: 'button', class: 'quiet square', disabled: order >= selected.trees.length - 1, 'aria-label': 'Next commit', onclick: () => step(1)}, icon('caret-right')))),
          map.node) : el('p', {class: 'note'}, report.signals.commits ? 'React committed nothing in this visit.' : 'This recording has no component detail. It needs a development build with <Seismo>.'),
        responsePanel(screen)),
      el('div', {class: 'answers'},
        el('section', {class: 'sheet'}, el('h2', {}, screen.ledger.length ? 'What to fix' : 'Nothing worth fixing'),
          el('p', {class: 'note'}, screen.ledger.length ? 'Time per visit each one can give back. Switch one on to see the screen without it.' : 'No repeated renders, long functions or late requests in this recording.'), ledgerBox),
        el('section', {class: 'sheet'}, el('h2', {}, 'What the load waits for'),
          pilot?.state === 'failed' ? el('p', {class: 'warning'}, pilot.reason) : null,
          requestPanel({visits: all, experiments: screen.experiments, pilot, canTest: !why, why, held: ui.held, onTest: request => command({pilot: {visits: ui.runs, request, delayMs: ui.held}}), onHeld: value => { ui.held = value; }, onCancel: () => command({command: 'cancel-pilot'})})),
        otherFindings(report, screen))));
  drawDrum();
}

/** Switches one fix on or off and lets every view react in place. */
function toggle(id) {
  if (ui.fixes.has(id)) ui.fixes.delete(id);
  else ui.fixes.add(id);
  parts.head.update();
  parts.map?.update(ui.fixes);
  parts.drawDrum();
  document.querySelector(`[data-fix="${CSS.escape(id)}"]`)?.classList.toggle('on', ui.fixes.has(id));
}

/** Redraws, then puts keyboard focus back on the control that caused it. */
function keepFocus(redraw) {
  const nameOfControl = node => node.getAttribute('aria-label') ?? node.textContent;
  const name = main.contains(document.activeElement) ? nameOfControl(document.activeElement) : null;
  redraw();
  if (name) [...main.querySelectorAll('button, [tabindex]')].find(node => nameOfControl(node) === name)?.focus({preventScroll: true});
}

function pick(next) {
  Object.assign(ui, next);
  keepFocus(() => drawMain(currentReport()));
}

function drawMain(report) {
  parts = null;
  tip.hidden = true;
  if (ui.page === 'compare') {
    return main.replaceChildren(comparePage({
      comparison: comparison(), baseline: currentBaseline(), hasReport: report.visits.length > 0,
      onBaseline: files => files.length && attempt(() => openBaseline(files)), onKeep: () => attempt(keepAsBaseline), onDrop: () => attempt(dropBaseline),
      onSample: openedFile()?.sample === '/sample' ? () => attempt(compareSample) : null,
    }));
  }
  if (report.visits.length === 0) {
    return main.replaceChildren(firstRun({connected: deviceLive(), screen: live.meta?.screen, onSample: () => attempt(openSample)}));
  }
  if (ui.page === 'quality') return main.replaceChildren(qualityPage({report, live: openedFile() ? null : live}));
  // Until a screen is picked here, show the one the app is on.
  const follow = !ui.picked && isRecording() ? live.meta.screen : null;
  const screen = report.screens.find(row => row.screen === follow) ?? report.screens.find(row => row.screen === ui.screen) ?? report.screens.find(row => row.ledger.length > 0) ?? report.screens[0];
  if (ui.screen !== screen.screen) Object.assign(ui, {screen: screen.screen, visit: null, tree: null, open: null});
  return drawScreen(report, screen);
}

let drawn = '';
function draw() {
  const report = currentReport();
  report.eventsNear = tree => report.visits.flatMap(visit => (visit.trees.includes(tree) ? [...visit.responses, ...visit.requests, ...visit.gaps] : []));
  const focused = document.activeElement?.closest('[data-fix]')?.dataset.fix;
  drawBar();
  drawMain(report);
  drawRail(report);
  if (focused) document.querySelector(`[data-fix="${CSS.escape(focused)}"] button`)?.focus({preventScroll: true});
  drawn = signature();
}

/** What the page depends on. Polls that bring nothing new must not disturb someone reading. */
const signature = () => JSON.stringify([live.events.length, Object.keys(live.sources).length, live.meta?.pilot, isRecording(), deviceLive(), live.online, live.cpu, live.meta?.screen]);

let waiting = null;
onChange(() => {
  waiting ??= setTimeout(() => {
    waiting = null;
    // A tooltip or a control in use: try again in a moment.
    const busy = !tip.hidden || main.querySelector('select:focus') != null;
    if (busy) waiting = setTimeout(() => { waiting = null; if (signature() !== drawn) draw(); }, REDRAW_MS);
    else if (signature() !== drawn) draw();
  }, live.events.length ? REDRAW_MS : 0);
});

function route() {
  const [page = '', name] = location.hash.replace(/^#\/?/, '').split('/');
  ui.page = page === 'compare' || page === 'quality' ? page : 'screen';
  if (page === 'screen' && name) ui.picked = true;
  const screen = page === 'screen' && name ? decodeURIComponent(name) : ui.screen;
  if (screen !== ui.screen) Object.assign(ui, {screen, visit: null, tree: null, fixes: new Set(), open: null});
  draw();
  main.focus({preventScroll: true});
  scrollTo(0, 0);
}
addEventListener('hashchange', route);
new ResizeObserver(() => parts?.drawDrum()).observe(main);

addEventListener('keydown', event => {
  if (event.metaKey || event.ctrlKey || event.altKey || event.target.matches('input:not([type=checkbox]), select, textarea')) return;
  if (event.key === 'r' && deviceLive() && !openedFile()) void command({command: isRecording() ? 'stop' : 'start'});
  const row = parts?.ledger[Number(event.key) - 1];
  if (row) {
    toggle(row.id);
    const box = document.querySelector(`[data-fix="${CSS.escape(row.id)}"] input`);
    if (box) box.checked = ui.fixes.has(row.id);
  }
});
setInterval(() => { if (signature() !== drawn) onIdle(); }, 3000);
function onIdle() {
  if (tip.hidden) draw();
}

// Another tool can link straight to the sample: /?sample
if (new URLSearchParams(location.search).has('sample')) await openSample().catch(error => toast(error.message));
route();
connect();
