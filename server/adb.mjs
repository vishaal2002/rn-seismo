// What Seismo needs from adb: forwarding a port, and for `seismo bench`,
// installing, stopping and launching an app on one device.
import {execFile} from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';

const exec = promisify(execFile);
const INSTALL_TIMEOUT_MS = 180_000;
const COMMAND_TIMEOUT_MS = 30_000;

export const platformTools = () => path.join(
  process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT ?? path.join(os.homedir(), os.platform() === 'darwin' ? 'Library/Android/sdk' : 'Android/Sdk'),
  'platform-tools',
);
const adbPath = () => path.join(platformTools(), os.platform() === 'win32' ? 'adb.exe' : 'adb');

async function adb(args, timeout = COMMAND_TIMEOUT_MS) {
  try {
    const {stdout} = await exec(adbPath(), args, {timeout, maxBuffer: 16 * 1024 * 1024});
    return stdout;
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`adb was not found at ${adbPath()}. Set ANDROID_HOME to your Android SDK.`);
    throw new Error(`adb ${args.join(' ')} failed: ${String(error.stderr || error.stdout || error.message).trim().split('\n').pop()}`);
  }
}

/** Serial numbers of devices that are connected and authorized. */
export async function androidDevices() {
  return (await adb(['devices'])).split('\n').slice(1).map(line => line.split('\t')).filter(([, status]) => status?.trim() === 'device').map(([serial]) => serial);
}

const number = (text, pattern) => {
  const value = pattern.exec(text)?.[1];
  return value == null ? null : Number(value);
};

/** One app on one Android device. `app` is its application id. */
export function androidDevice(serial, app) {
  const on = (...args) => adb(['-s', serial, ...args]);
  let activity = null;
  return {
    serial,
    forward: port => on('reverse', `tcp:${port}`, `tcp:${port}`),
    install: file => adb(['-s', serial, 'install', '-r', file], INSTALL_TIMEOUT_MS),
    stop: () => on('shell', 'am', 'force-stop', app),
    async launch() {
      activity ??= (await on('shell', 'cmd', 'package', 'resolve-activity', '--brief', '-c', 'android.intent.category.LAUNCHER', app)).trim().split('\n').pop().trim();
      if (!activity.includes('/')) {
        activity = null;
        throw new Error(`${app} is not installed on ${serial}, or has no launcher screen.`);
      }
      await on('shell', 'am', 'start', '-W', '-n', activity);
    },
    /** What can make one round slower than another for reasons outside the app. */
    async conditions() {
      const [battery, thermal] = await Promise.all(['battery', 'thermalservice'].map(service => on('shell', 'dumpsys', service).catch(() => '')));
      const tenths = number(battery, /^\s*temperature: (\d+)/m);
      return {batteryPct: number(battery, /^\s*level: (\d+)/m), batteryC: tenths == null ? null : tenths / 10, thermalStatus: number(thermal, /Thermal Status: (\d+)/)};
    },
  };
}

/** A USB Android device reaches this machine's localhost only after `adb reverse`. Keeps doing it as devices come and go. */
export function startAdbReverse(port, log = console.log) {
  const reversed = new Set();
  const run = async () => {
    for (const serial of await androidDevices().catch(() => [])) {
      if (reversed.has(serial)) continue;
      await adb(['-s', serial, 'reverse', `tcp:${port}`, `tcp:${port}`]).then(() => {
        reversed.add(serial);
        log(`adb reverse tcp:${port} set for ${serial}`);
      }, () => undefined);
    }
  };
  void run();
  const timer = setInterval(() => void run(), 10_000);
  timer.unref();
  return () => clearInterval(timer);
}
