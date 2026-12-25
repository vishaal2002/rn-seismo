// Classifies why a component rendered again by comparing its inputs with the
// previous render. Pure, so it can be unit tested in Node.
import type {InputChange, RenderReason} from './types';

const MAX_DEPTH = 4;
const MAX_NODES = 500;

type Budget = {nodes: number};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Structural equality, bounded in depth and size. When a bound is hit it
 * answers "not equal": the tool never calls a render avoidable on a guess.
 */
function deepEqual(a: unknown, b: unknown, depth: number, budget: Budget): boolean {
  if (Object.is(a, b)) return true;
  budget.nodes += 1;
  if (depth > MAX_DEPTH || budget.nodes > MAX_NODES) return false;
  if (typeof a !== typeof b || typeof a !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => deepEqual(item, b[index], depth + 1, budget));
  }
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  // React elements are plain objects with $$typeof; their dev-only `_owner`, `_store` and `_debug*` fields differ per render.
  const element = '$$typeof' in a;
  return keys.every(key => Object.hasOwn(b, key) && ((element && key.startsWith('_')) || deepEqual(a[key], b[key], depth + 1, budget)));
}

/** How one input differs between two renders. Call only when Object.is says they differ. */
export function classifyChange(before: unknown, after: unknown): InputChange['change'] {
  if (typeof before === 'function' && typeof after === 'function') return 'function';
  return deepEqual(before, after, 0, {nodes: 0}) ? 'identity' : 'value';
}

export function diffInputs(previous: Record<string, unknown>, next: Record<string, unknown>): {reason: RenderReason; changed: InputChange[]} {
  const changed: InputChange[] = [];
  for (const key of new Set([...Object.keys(previous), ...Object.keys(next)])) {
    const before = previous[key];
    const after = next[key];
    if (Object.is(before, after)) continue;
    changed.push({key, change: classifyChange(before, after)});
  }
  if (changed.length === 0) return {reason: 'no-changes', changed};
  return {reason: changed.every(row => row.change !== 'value') ? 'identity-only' : 'value', changed};
}
