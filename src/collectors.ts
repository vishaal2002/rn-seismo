import {AppState} from 'react-native';

import {resetFrameWindow, sampleProbes} from './nativeProbe';
import {isRecording, markInteraction, now, recordJsGap, recordMemory} from './recorder';
import type {MemoryStatus} from './types';

type HermesInternal = {getInstrumentedStats?: () => {js_heapSize?: unknown}};

function readHermesHeap(): {ok: true; bytes: number} | {ok: false; reason: string} {
  const hermes = (globalThis as {HermesInternal?: HermesInternal}).HermesInternal;
  if (typeof hermes?.getInstrumentedStats !== 'function') {
    return {ok: false, reason: 'HermesInternal.getInstrumentedStats is absent (not running on Hermes). JS heap is not measured.'};
  }
  try {
    const size = hermes.getInstrumentedStats().js_heapSize;
    return typeof size === 'number' && Number.isFinite(size)
      ? {ok: true, bytes: size}
      : {ok: false, reason: 'Hermes did not report a numeric js_heapSize.'};
  } catch {
    return {ok: false, reason: 'HermesInternal.getInstrumentedStats threw.'};
  }
}

export function memoryStatus(): MemoryStatus {
  const sample = readHermesHeap();
  return sample.ok ? {status: 'available', source: 'HermesInternal.getInstrumentedStats'} : {status: 'unavailable', reason: sample.reason};
}

/**
 * Starts the sampling that runs only while recording: requestAnimationFrame
 * gaps on the JS thread, and periodic memory and native frame samples.
 */
export function startCollectors({sampleIntervalMs, jsGapThresholdMs}: {sampleIntervalMs: number; jsGapThresholdMs: number}): () => void {
  let lastFrame: number | null = null;
  let rafId = 0;
  let active = AppState.currentState === 'active';

  const tick = () => {
    const time = now();
    if (active && lastFrame != null && time - lastFrame >= jsGapThresholdMs) recordJsGap(time - lastFrame);
    lastFrame = active ? time : null;
    rafId = requestAnimationFrame(tick);
  };
  rafId = requestAnimationFrame(tick);

  // Backgrounded apps stop frame callbacks; that pause is not a freeze or a dropped frame.
  const appState = AppState.addEventListener('change', state => {
    active = state === 'active';
    lastFrame = null;
    resetFrameWindow();
    if (isRecording()) markInteraction(`AppState ${state}`);
  });

  const timer = setInterval(() => {
    if (!isRecording() || !active) return;
    const heap = readHermesHeap();
    if (heap.ok) recordMemory('js-heap', heap.bytes, 'HermesInternal.getInstrumentedStats');
    sampleProbes();
  }, sampleIntervalMs);

  return () => {
    cancelAnimationFrame(rafId);
    appState.remove();
    clearInterval(timer);
  };
}
