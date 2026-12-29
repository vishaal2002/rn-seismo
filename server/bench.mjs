// `seismo bench`: launches the app again and again, runs the same flow each
// time and saves one recording per launch. With two builds it alternates
// between them, so a phone that warms up or a server that slows down affects
// both alike.
import {spawn} from 'node:child_process';
import {mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';

const POLL_MS = 100;
const TIMING = {
  connectTimeoutMs: 30_000,
  /** The app sends events every 500 ms while it records. After this long, the last ones are in. */
  drainMs: 1200,
  drainTimeoutMs: 8000,
  /** Between stopping the app and launching it again. */
  stoppedForMs: 1500,
};
/** This many failures in a row are a broken setup, not bad luck. */
const GIVE_UP_AFTER = 3;
const OUTPUT_LINES = 8;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function until(check, timeoutMs, message) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = check();
    if (found) return found;
    if (Date.now() > deadline) throw new Error(message);
    await sleep(POLL_MS);
  }
}

/** Builds in the order to run them: A B B A, repeated. Over each four rounds both builds run equally early and late. */
export function roundOrder(sides, runs) {
  if (sides.length === 1) return new Array(runs).fill(sides[0]);
  const [a, b] = sides;
  return Array.from({length: runs}, (_, index) => (index % 2 === 0 ? [a, b] : [b, a])).flat();
}

/** Runs the user's own command. Rejects when it fails or takes too long, with the end of what it printed. */
function runFlow(command, env, timeoutMs) {
  return new Promise((resolve, reject) => {
    // Its own process group, so a timeout also ends what the command started.
    const grouped = process.platform !== 'win32';
    const child = spawn(command, {shell: true, env, detached: grouped, stdio: ['ignore', 'pipe', 'pipe']});
    let printed = '';
    const keep = chunk => { printed = (printed + chunk).slice(-4000); };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const end = () => (grouped ? process.kill(-child.pid, 'SIGKILL') : child.kill('SIGKILL'));
    const interrupted = () => { end(); process.exit(130); };
    if (grouped) process.once('SIGINT', interrupted);
    let late = false;
    const timer = setTimeout(() => { late = true; end(); }, timeoutMs);
    child.on('error', reject);
    child.on('close', code => {
      clearTimeout(timer);
      process.removeListener('SIGINT', interrupted);
      const tail = printed.trim().split('\n').slice(-OUTPUT_LINES).join('\n');
      if (late) reject(new Error(`the flow took longer than ${timeoutMs / 1000} s${tail ? `\n${tail}` : ''}`));
      else if (code !== 0) reject(new Error(`the flow ended with code ${code}${tail ? `\n${tail}` : ''}`));
      else resolve();
    });
  });
}

/**
 * `sides` are [{name, build}]; build is a file to install before each round, or
 * null to use what is installed. `link` is the dev server's {current, command}.
 * Saves <out>/<side>/<round>.json for every round that worked and
 * <out>/bench.json about all of them. Returns the rounds. `timing` is shortened
 * by the tests, which have no phone to wait for.
 */
export async function runBench({sides, runs, device, link, flow, waitMs, timeoutMs, out, env = process.env, log = console.log, timing = {}}) {
  for (const {name} of sides) await mkdir(path.join(out, name), {recursive: true});
  const {connectTimeoutMs, drainMs, drainTimeoutMs, stoppedForMs} = {...TIMING, ...timing};
  const order = roundOrder(sides, runs);
  const rounds = [];
  let failuresInARow = 0;
  let warnedLate = false;

  async function round(side, number) {
    await device.stop();
    // Before every round, not only when the build changes: the first launches after an install behave differently, so each round gets the same start.
    if (side.build) await device.install(side.build);
    // Anything a dying process still sends arrives before the new one starts.
    await sleep(stoppedForMs);
    const last = link.current().runId;
    await device.launch();
    const {runId} = await until(() => {
      const now = link.current();
      return now.runId !== last && now;
    }, connectTimeoutMs, 'the app did not connect. Is <Seismo> enabled in this build?');
    if (!link.current().recording) {
      if (!warnedLate) log('The app was not recording at launch, so the first screen is missing. Set autoStart: true in its Seismo config to include it.');
      warnedLate = true;
      link.command('start');
      await until(() => link.current().recording, connectTimeoutMs, 'the app did not start recording');
    }
    await sleep(waitMs);
    if (flow) await runFlow(flow, {...env, ANDROID_SERIAL: device.serial, SEISMO_ROUND: String(number), SEISMO_BUILD: side.name}, timeoutMs);
    const ended = Date.now();
    await until(() => link.current().receivedAt > ended + drainMs, drainTimeoutMs, 'the app stopped sending before the round was over. Did it crash?');
    const now = link.current();
    if (now.runId !== runId) throw new Error('the app restarted during the round');
    const session = link.session();
    if (session.events.length === 0) throw new Error('nothing was recorded');
    return session;
  }

  for (const [index, side] of order.entries()) {
    const number = index + 1;
    const row = {round: number, build: side.name, startedAt: new Date().toISOString(), ...(await device.conditions()), ok: false, reason: null, file: null};
    rounds.push(row);
    try {
      const session = await round(side, number);
      row.file = path.join(side.name, `${number}.json`);
      await writeFile(path.join(out, row.file), JSON.stringify({...session, label: `${side.name}, round ${number}`}));
      row.ok = true;
      failuresInARow = 0;
    } catch (error) {
      row.reason = error.message;
      failuresInARow += 1;
    }
    log(`${String(number).padStart(String(order.length).length)}/${order.length} ${side.name}: ${row.ok ? 'ok' : `failed, ${row.reason}`}`);
    // Written every time, so an interrupted run still says what happened.
    await writeFile(path.join(out, 'bench.json'), `${JSON.stringify({runs, flow: flow ?? null, device: device.serial, rounds}, null, 2)}\n`);
    if (failuresInARow >= GIVE_UP_AFTER) throw new Error(`Stopped after ${GIVE_UP_AFTER} failed rounds in a row. What worked is in ${out}.`);
  }
  await device.stop();
  return rounds;
}

/** What a reader should know before trusting the comparison. */
export function benchNotes(rounds, sides) {
  const notes = [];
  const failed = sides.map(({name}) => rounds.filter(row => row.build === name && !row.ok).length);
  if (failed.some(Boolean)) {
    notes.push(`Failed rounds: ${sides.map(({name}, index) => `${failed[index]} ${name}`).join(', ')}. They are left out${sides.length > 1 && failed[0] !== failed[1] ? ', and not equally often. Find out why before you trust the difference' : ''}.`);
  }
  const hot = rounds.filter(row => row.thermalStatus > 0).length;
  if (hot) notes.push(`The device was slowing itself down because of heat in ${hot} of ${rounds.length} rounds.`);
  return notes;
}
