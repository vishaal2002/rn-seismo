import {NativeModules, Platform, TurboModuleRegistry, type TurboModule} from 'react-native';

import {recordFrames, recordMemory, recordNative} from './recorder';
import type {ProbeStatus} from './types';

type FrameWindow = {
  elapsedMs: number;
  frames: number;
  missedFrames: number;
  slowFrames: number;
  worstFrameMs: number;
  refreshRate: number;
};

interface ProbeSpec extends TurboModule {
  sampleFrames(): FrameWindow | null;
  sampleMemoryKb(): number;
  getConstants?: () => {model?: string; emulator?: boolean};
}

export type CustomProbe = {
  id: string;
  label: string;
  /** Called on every sample tick while recording. Return null to skip. */
  read: () => {name: string; unit: string; value: number} | Array<{name: string; unit: string; value: number}> | null;
};

// Below this a window holds too few frames for a rate.
const MIN_WINDOW_MS = 200;
const customProbes = new Map<string, CustomProbe>();
const probeErrors = new Map<string, string>();

function nativeModule(): ProbeSpec | null {
  try {
    return TurboModuleRegistry.get<ProbeSpec>('RNSPAProbe') ?? (NativeModules.RNSPAProbe as ProbeSpec | undefined) ?? null;
  } catch {
    return null;
  }
}

/** Device model and emulator flag from the native module, or what JS can tell without it. */
export function deviceInfo(): {platform: string; osVersion: string; model: string; emulator: boolean} {
  const probe = nativeModule();
  const constants = probe ? (typeof probe.getConstants === 'function' ? probe.getConstants() : (probe as {model?: string; emulator?: boolean})) : {};
  const platformConstants = Platform.constants as {Model?: string; Fingerprint?: string};
  return {
    platform: Platform.OS,
    osVersion: String(Platform.Version),
    model: constants.model ?? platformConstants.Model ?? 'unknown',
    emulator: constants.emulator ?? /generic|emulator|sdk_gphone/i.test(platformConstants.Fingerprint ?? ''),
  };
}

/** Discards the frame window in progress, e.g. one that spans the app being in the background. */
export function resetFrameWindow(): void {
  try {
    nativeModule()?.sampleFrames();
  } catch {
    // The next sample reports the error.
  }
}

/** Extra numeric samples from your own native or JS source, shown as custom samples. */
export function registerProbe(probe: CustomProbe): void {
  if (probe.id && typeof probe.read === 'function') customProbes.set(probe.id, probe);
}

export function sampleProbes(): void {
  const probe = nativeModule();
  if (probe) {
    try {
      const window = probe.sampleFrames();
      if (window && window.elapsedMs >= MIN_WINDOW_MS) {
        recordFrames({
          windowMs: window.elapsedMs,
          frames: window.frames,
          dropped: window.missedFrames,
          slow: window.slowFrames,
          worstMs: window.worstFrameMs,
          refreshHz: window.refreshRate,
        });
      }
      const kb = probe.sampleMemoryKb();
      if (kb >= 0) recordMemory('process', kb * 1024, Platform.OS === 'ios' ? 'phys_footprint' : 'PSS');
      probeErrors.delete('native');
    } catch (error) {
      probeErrors.set('native', error instanceof Error ? error.message.slice(0, 160) : 'probe threw');
    }
  }
  for (const custom of customProbes.values()) {
    try {
      const read = custom.read();
      for (const sample of read == null ? [] : Array.isArray(read) ? read : [read]) {
        recordNative({probeId: custom.id, name: sample.name, unit: sample.unit, value: sample.value});
      }
      probeErrors.delete(custom.id);
    } catch (error) {
      probeErrors.set(custom.id, error instanceof Error ? error.message.slice(0, 160) : 'probe threw');
    }
  }
}

export function probeStatuses(): ProbeStatus[] {
  const native = nativeModule();
  const rows: ProbeStatus[] = [{
    id: 'native',
    label: 'UI-thread frames and process memory',
    state: !native ? 'unavailable' : probeErrors.has('native') ? 'error' : 'ready',
    reason: !native ? 'RNSPAProbe native module is not linked in this build.' : probeErrors.get('native') ?? '',
  }];
  for (const custom of customProbes.values()) {
    rows.push({id: custom.id, label: custom.label, state: probeErrors.has(custom.id) ? 'error' : 'ready', reason: probeErrors.get(custom.id) ?? ''});
  }
  return rows;
}
