import {useEffect, useRef} from 'react';

import {isEnabled, isRecording, recordRenderCause, reportScreenMount, reportScreenReady} from './recorder';
import {diffInputs} from './renderDiff';

/**
 * Marks `screen` loaded once `ready` is true, for its load time. Pass the same
 * name your navigation reports (the route name). While the screen stays
 * mounted, coming back to it is recorded as a warm load, kept apart from cold
 * loads in the statistics. Only the first ready per focus counts, so a later
 * refetch or pull-to-refresh is not reported as a load.
 */
export function useScreenReady(screen: string, ready: boolean): void {
  useEffect(() => reportScreenMount(screen), [screen]);
  useEffect(() => {
    if (!ready || !isEnabled()) return undefined;
    return reportScreenReady(screen);
  }, [screen, ready]);
}

/**
 * Records why `name` re-rendered: which of `inputs` (usually its props, plus
 * any state or context values you want checked) changed, and whether the
 * change was only a new object or function identity with an equal value.
 * Renders are compared after commit, so StrictMode's double render is ignored.
 */
export function useWhyRender(name: string, inputs: Record<string, unknown>): void {
  const previous = useRef<Record<string, unknown> | null>(null);
  useEffect(() => {
    const before = previous.current;
    previous.current = inputs;
    // The same object means the same render: StrictMode re-runs mount effects.
    if (!before || before === inputs || !isRecording()) return;
    const {reason, changed} = diffInputs(before, inputs);
    recordRenderCause(name, reason, changed);
  });
}
