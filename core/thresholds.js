// Every grading boundary the analyzer uses. They are guidelines, not laws:
// override any of them with analyzeSession(session, {thresholds: {...}}) or the
// CLI's --config file. docs/METRICS.md explains where each value comes from.
export const DEFAULT_THRESHOLDS = Object.freeze({
  // Screen load (focus or tap until useScreenReady).
  loadGoodMs: 1000,
  loadPoorMs: 2500,
  tapWindowMs: 1500,
  settleQuietMs: 1000,
  navCommitWindowMs: 100,

  // JS thread pauses and freezes (requestAnimationFrame gaps). One late screen refresh, 33 ms at 60 Hz, is not a pause.
  pauseMs: 50,
  freezeMs: 100,
  freezePoorMs: 300,
  freezeCriticalMs: 1000,

  // React commits. "Frame budget" is 1000 / refresh rate.
  renderPoorMs: 100,

  // Native UI-thread frames.
  droppedWarnPct: 5,
  droppedPoorPct: 15,
  frozenFrameMs: 700,

  // Memory.
  heapGrowthWarnMB: 8,
  heapGrowthPoorMB: 32,
  processGrowthWarnMB: 50,
  processGrowthPoorMB: 150,
  memoryMinWindowMs: 10000,
  ratchetMinVisits: 3,

  // Network.
  requestGoodMs: 500,
  requestPoorMs: 1500,
  requestCriticalMs: 3000,
  waterfallMinCalls: 3,
  waterfallGapMs: 50,

  // State updates.
  reducerSlowMs: 8,
  reducerPoorMs: 16,
  stormDispatches: 10,
  stormWindowMs: 100,

  // Re-render diagnostics.
  avoidableMinRenders: 5,
  avoidableShare: 0.3,
  churnMinUpdates: 8,
  churnUpdatesPerInput: 4,
  remountMin: 3,

  // Renders that changed nothing, per visit.
  wastedMinMs: 16,
  wastedPoorMs: 100,
  ledgerMinMs: 16,

  // Finger to mounted result. The same limits the web uses for Interaction to Next Paint.
  responseGoodMs: 200,
  responsePoorMs: 500,

  // Evidence quality.
  attributionMinShare: 0.5,
  causeMinShare: 0.3,
  minSamplesP95: 10,
  minSamplesCompare: 4,
  compareMinRelative: 0.1,
  compareAlpha: 0.05,
});

export function resolveThresholds(overrides) {
  const result = {...DEFAULT_THRESHOLDS};
  for (const [key, value] of Object.entries(overrides ?? {})) {
    if (!(key in DEFAULT_THRESHOLDS)) throw new Error(`Unknown threshold "${key}".`);
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`Threshold "${key}" must be a number.`);
    result[key] = value;
  }
  return result;
}
