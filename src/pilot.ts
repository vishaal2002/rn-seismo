// Re-opens the current screen by itself, optionally holding back one request
// on half of the visits chosen at random. If the screen gets ready later by as
// much as the request was held, the load is waiting for that request.
import {activeScreen, isRecording, now, quietForMs, recordTrial, setActiveScreen, subscribe} from './recorder';
import type {NavigationLike, PilotPlan, PilotStatus} from './types';

// Longer than core's settleQuietMs, so a load without a ready marker can still be estimated.
const SETTLED_MS = 1200;
const VISIT_TIMEOUT_MS = 20_000;
const POLL_MS = 60;

let navigation: NavigationLike | null = null;
let hold: {request: string; ms: number} | null = null;
let status: PilotStatus = {state: 'idle'};
let cancelled = false;

/** Follows the focused route. Works with React Navigation's ref and Expo Router's useNavigationContainerRef(). */
export function attachNavigation(ref: NavigationLike): () => void {
  navigation = ref;
  const sync = () => {
    // React Navigation logs an error when a ref is asked anything before its container has mounted.
    const name = ref.isReady() ? ref.getCurrentRoute()?.name : undefined;
    if (name) setActiveScreen(name);
  };
  sync();
  const unsubscribe = ref.addListener('state', sync);
  // `state` does not fire for the initial route; poll until the container has mounted.
  const waiting = setInterval(() => {
    if (!ref.isReady()) return;
    clearInterval(waiting);
    sync();
  }, 50);
  return () => {
    clearInterval(waiting);
    unsubscribe();
    if (navigation === ref) navigation = null;
  };
}

export const pilotStatus = (): PilotStatus => status;
export const pilotAvailable = (): boolean => (navigation?.isReady() && navigation.canGoBack()) ?? false;
export const cancelPilot = (): void => {
  cancelled = true;
};

/** How long to hold this request back right now. `key` is "METHOD /path" with ids collapsed. */
export const holdFor = (key: string): number => (hold?.request === key ? hold.ms : 0);

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

async function until(done: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = now() + timeoutMs;
  while (!done()) {
    if (cancelled || now() > deadline) return false;
    await sleep(POLL_MS);
  }
  return true;
}

/** Pairs of control and delayed visits, each pair in random order, so drift over the run hits both arms equally. */
export function schedule(visits: number, withDelay: boolean, random: () => number = Math.random): Array<'control' | 'delayed'> {
  if (!withDelay) return new Array<'control'>(visits).fill('control');
  const arms: Array<'control' | 'delayed'> = [];
  while (arms.length < visits) arms.push(...(random() < 0.5 ? (['control', 'delayed'] as const) : (['delayed', 'control'] as const)));
  return arms;
}

export async function runPilot(plan: PilotPlan): Promise<void> {
  const nav = navigation;
  const route = nav?.getCurrentRoute();
  if (status.state === 'running') return;
  if (!nav || !route || !isRecording() || !nav.canGoBack()) {
    status = {state: 'failed', reason: !nav ? 'Pass your navigation ref to <Seismo navigation={ref}>.' : 'Open a screen that has a back action first, while recording.'};
    return;
  }
  cancelled = false;
  const screen = route.name;
  const arms = schedule(plan.visits, plan.request != null);
  const experiment = `${screen}-${Math.round(now())}`;
  status = {state: 'running', screen, request: plan.request, done: 0, of: arms.length};
  try {
    for (const [index, arm] of arms.entries()) {
      nav.goBack();
      if (!(await until(() => activeScreen() !== screen, 5000))) throw new Error(`Going back did not leave ${screen}.`);
      await until(() => quietForMs() > 400, 5000);
      hold = arm === 'delayed' && plan.request ? {request: plan.request, ms: plan.delayMs} : null;
      recordTrial({screen, experiment, arm, request: plan.request, delayMs: arm === 'delayed' ? plan.delayMs : 0, index, of: arms.length});
      nav.navigate(route.name, route.params);
      if (!(await until(() => activeScreen() === screen, 5000))) throw new Error(`${screen} did not open again. It may need to be opened from a specific screen.`);
      await until(() => quietForMs() > SETTLED_MS, VISIT_TIMEOUT_MS);
      if (cancelled) break;
      status = {state: 'running', screen, request: plan.request, done: index + 1, of: arms.length};
    }
    status = {state: 'idle'};
  } catch (error) {
    status = {state: 'failed', reason: error instanceof Error ? error.message : 'The run stopped.'};
  } finally {
    hold = null;
  }
}

// A recording that stops mid-run ends the run too.
subscribe(() => {
  if (!isRecording()) cancelled = true;
});
