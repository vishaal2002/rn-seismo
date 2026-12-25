#!/usr/bin/env node
// Streams a saved session to a running dashboard as if a device were posting
// it live, at real speed or faster. For working on the dashboard without a phone.
//
//   node examples/replay-device.mjs examples/sessions/before.json [--port 8790] [--speed 4]
import {readFile} from 'node:fs/promises';

const args = process.argv.slice(2);
const file = args.find(arg => !arg.startsWith('--'));
const option = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? fallback : Number(args[index + 1]);
};
if (!file) {
  console.error('usage: replay-device.mjs <session.json> [--port 8790] [--speed 1]');
  process.exit(2);
}
const port = option('port', 8790);
const speed = option('speed', 1);
const session = JSON.parse(await readFile(file, 'utf8'));
const events = [...session.events].sort((a, b) => a.at - b.at);
const first = events[0]?.at ?? 0;
const runId = `replay-${Date.now().toString(36)}`;
const started = Date.now();
let index = 0;

async function post(batch, deviceNow, recording) {
  const response = await fetch(`http://localhost:${port}/ingest`, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({
      protocol: 1, runId, session: 1, device: session.device, app: session.app, build: session.build, clock: session.clock,
      memoryStatus: session.memoryStatus, probes: session.probes, recording,
      screen: [...events.slice(0, index)].reverse().find(e => e.kind === 'navigation')?.screen ?? 'unknown',
      now: deviceNow, lost: 0, overheadMs: 0.3, events: batch,
    }),
  });
  return response.json();
}

while (index < events.length) {
  const deviceNow = first + (Date.now() - started) * speed;
  const batch = [];
  while (index < events.length && events[index].at <= deviceNow) batch.push(events[index++]);
  const reply = await post(batch, deviceNow, true);
  if (reply.commands?.length) console.log('dashboard sent:', reply.commands.join(', '));
  process.stdout.write(`\r${index}/${events.length} events`);
  await new Promise(resolve => setTimeout(resolve, 500));
}
await post([], first + (Date.now() - started) * speed, false);
console.log('\nDone.');
