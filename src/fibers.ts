// Reads every React commit through the hook React itself reports to
// (`__REACT_DEVTOOLS_GLOBAL_HOOK__.onCommitFiberRoot`), so components are named,
// timed and explained without wrapping anything. Development builds only: React
// keeps per-fiber timings and the list of updating fibers there.
//
// No React Native imports, so the walk is tested in Node against real React.
import {classifyChange} from './renderDiff';
import type {ChangedInput, TreeNode, TreeOrigin, TreeReason} from './types';

type Hook = {memoizedState: unknown; queue: unknown; next: Hook | null};
type ContextDependency = {context: {displayName?: string}; memoizedValue: unknown; next: ContextDependency | null};

/** The parts of React's internal Fiber this file reads. */
export type Fiber = {
  tag: number;
  key: string | null;
  type: unknown;
  flags: number;
  child: Fiber | null;
  sibling: Fiber | null;
  return: Fiber | null;
  alternate: Fiber | null;
  memoizedProps: Record<string, unknown> | null;
  memoizedState: unknown;
  dependencies: {firstContext: ContextDependency | null} | null;
  updateQueue: {memoCache?: unknown} | null;
  actualDuration?: number;
  _debugHookTypes?: string[] | null;
  _debugStack?: {stack?: string} | null;
  _debugOwner?: Fiber | null;
};
type FiberRoot = {current: Fiber; memoizedUpdaters?: Set<Fiber>};
type DevToolsHook = {onCommitFiberRoot?: (...args: unknown[]) => unknown};

export type InspectedCommit = {
  durationMs: number;
  mount: boolean;
  origins: TreeOrigin[];
  nodes: TreeNode[];
  /** Components folded into their parent because the tree reached MAX_NODES. */
  folded: number;
};

const FUNCTION = 0;
const CLASS = 1;
const FORWARD_REF = 11;
const MEMO = 14;
const SIMPLE_MEMO = 15;
const PERFORMED_WORK = 1;

const MAX_NODES = 700;
const MAX_KEYS = 6;
const MAX_ORIGINS = 5;
const MAX_PATH = 6;
// Thin wrappers around one native view. Their time belongs to whoever rendered them.
const NATIVE_WRAPPERS = new Set(['View', 'Text', 'Image', 'TextImpl', 'BaseImage', 'ViewNativeComponent', 'TextNativeComponent']);

function isComponent(fiber: Fiber): boolean {
  return fiber.tag === FUNCTION || fiber.tag === CLASS || fiber.tag === FORWARD_REF || fiber.tag === SIMPLE_MEMO;
}

export function componentName(type: unknown): string {
  let current = type as {displayName?: string; name?: string; render?: unknown; type?: unknown} | null;
  for (let depth = 0; current != null && depth < 4; depth += 1) {
    if (typeof current.displayName === 'string' && current.displayName) return current.displayName;
    if (typeof current === 'function') return (current as {name?: string}).name || 'Anonymous';
    current = (current.render ?? current.type) as typeof current;
  }
  return 'Anonymous';
}

const isReported = (fiber: Fiber): boolean => isComponent(fiber) && !NATIVE_WRAPPERS.has(componentName(fiber.type));

// Hooks React stores as more than one entry in the fiber's hook list.
const HOOK_SLOTS: Record<string, number> = {useSyncExternalStore: 2, useTransition: 2, useActionState: 3, useFormState: 3};
// Hooks that leave no entry there, although React's development hook log names them.
const SLOTLESS = new Set(['useContext', 'use', 'useDebugValue', 'useMemoCache', 'useHostTransitionStatus']);

/** Which hooks hold a different value than in the previous render, e.g. "useState #2". */
function changedHooks(previous: Fiber, next: Fiber): string[] {
  if (next.tag === CLASS) return previous.memoizedState === next.memoizedState ? [] : ['this.state'];
  const names: string[] = [];
  const counts = new Map<string, number>();
  const types = (next._debugHookTypes ?? [])
    .filter(type => !SLOTLESS.has(type))
    .flatMap(type => [type, ...new Array<string | null>((HOOK_SLOTS[type] ?? 1) - 1).fill(null)]);
  let before = previous.memoizedState as Hook | null;
  let after = next.memoizedState as Hook | null;
  for (let index = 0; before && after && typeof after === 'object' && 'next' in after; index += 1) {
    const type = types[index] === undefined ? 'state' : types[index];
    const nth = type ? (counts.get(type) ?? 0) + 1 : 0;
    if (type) counts.set(type, nth);
    // Only hooks with an update queue can schedule a render: useState, useReducer, useSyncExternalStore.
    if (type && after.queue != null && !Object.is(before.memoizedState, after.memoizedState)) names.push(`${type} #${nth}`);
    before = before.next;
    after = after.next;
  }
  return names;
}

function changedContexts(previous: Fiber, next: Fiber): ChangedInput[] {
  const changed: ChangedInput[] = [];
  let before = previous.dependencies?.firstContext ?? null;
  let after = next.dependencies?.firstContext ?? null;
  while (before && after) {
    if (before.context !== after.context) break;
    if (!Object.is(before.memoizedValue, after.memoizedValue)) {
      changed.push({key: after.context.displayName ?? 'Context', change: classifyChange(before.memoizedValue, after.memoizedValue)});
    }
    before = before.next;
    after = after.next;
  }
  return changed;
}

function changedProps(previous: Fiber, next: Fiber): ChangedInput[] {
  const before = previous.memoizedProps ?? {};
  const after = next.memoizedProps ?? {};
  if (before === after) return [];
  const changed: ChangedInput[] = [];
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (!Object.is(before[key], after[key])) changed.push({key, change: classifyChange(before[key], after[key])});
  }
  return changed;
}

type Why = {reason: TreeReason; changed: ChangedInput[]; alone?: boolean};

/**
 * Why a component rendered. State and context come first because they make the
 * render unavoidable whatever its parent does; `props`, `unstable` and
 * `parent` mean it only ran because something above it did.
 */
function explain(previous: Fiber | null, next: Fiber, updaters: Set<Fiber> | undefined): Why {
  if (!previous) return {reason: 'mount', changed: []};
  const hooks = changedHooks(previous, next);
  if (hooks.length > 0) return {reason: 'state', changed: hooks.map(key => ({key, change: 'value'}))};
  const contexts = changedContexts(previous, next);
  if (contexts.length > 0) {
    if (contexts.some(row => row.change === 'value')) return {reason: 'context', changed: contexts};
    // Without the context change React would have skipped it: same props object, or memo with equal props.
    const memo = next.tag === SIMPLE_MEMO || next.return?.tag === MEMO;
    const alone = previous.memoizedProps === next.memoizedProps || (memo && changedProps(previous, next).length === 0);
    return {reason: 'unstable-context', changed: contexts, alone};
  }
  // Scheduled an update that produced the same value, e.g. forceUpdate or a ref-driven counter.
  if (updaters?.has(next) || updaters?.has(previous)) return {reason: 'state', changed: []};
  const props = changedProps(previous, next);
  if (props.length === 0) return {reason: 'parent', changed: []};
  return {reason: props.some(row => row.change === 'value') ? 'props' : 'unstable', changed: props};
}

function componentPath(fiber: Fiber): string[] {
  const path: string[] = [];
  for (let current: Fiber | null = fiber; current && path.length < MAX_PATH; current = current.return) {
    if (isReported(current)) path.unshift(componentName(current.type));
  }
  return path;
}

function describeOrigins(updaters: Set<Fiber> | undefined): TreeOrigin[] {
  const rows = new Map<string, TreeOrigin>();
  for (const updater of updaters ?? []) {
    if (!isComponent(updater)) continue;
    // The updater set may hold either buffer of the pair; the hooks differ between the two in both cases.
    const hooks = updater.alternate ? changedHooks(updater.alternate, updater) : [];
    const path = componentPath(updater);
    const id = `${path.join('>')}|${hooks.join()}`;
    const row = rows.get(id);
    if (row) row.count += 1;
    else rows.set(id, {name: componentName(updater.type), path, hooks: hooks.slice(0, MAX_KEYS), count: 1});
  }
  return [...rows.values()].sort((a, b) => b.count - a.count).slice(0, MAX_ORIGINS);
}

/** For renderers that do not track updaters: the highest components that rendered because of their own state. */
function originsFromTree(nodes: TreeNode[]): TreeOrigin[] {
  const found: TreeOrigin[] = [];
  nodes.forEach(node => {
    if (node.reason !== 'state') return;
    const path = [node.name];
    for (let up = node.parent; up >= 0; up = nodes[up]!.parent) {
      if (nodes[up]!.reason === 'state') return;
      if (path.length < MAX_PATH) path.unshift(nodes[up]!.name);
    }
    found.push({name: node.name, path, hooks: (node.changed ?? []).map(row => row.key), count: node.count});
  });
  return found.slice(0, MAX_ORIGINS);
}

/**
 * Walks only what React worked on in this commit. Siblings with the same name,
 * reason and changed inputs share one node with a count, so a list of 200 rows
 * is one line, not 200.
 */
export function inspectCommit(root: FiberRoot, onFiber?: (fiber: Fiber) => void): InspectedCommit {
  const updaters = root.memoizedUpdaters;
  const nodes: TreeNode[] = [];
  const childrenOf: Array<Map<string, number>> = [];
  const rootLevel = new Map<string, number>();
  let folded = 0;

  const record = (fiber: Fiber, previous: Fiber | null, parent: number): number => {
    const name = componentName(fiber.type);
    const {reason, changed, alone} = explain(previous, fiber, updaters);
    const memo = fiber.tag === SIMPLE_MEMO || fiber.return?.tag === MEMO;
    const keys = changed.slice(0, MAX_KEYS);
    const id = `${name}|${reason}|${memo ? 1 : 0}${alone ? 1 : 0}|${keys.map(row => `${row.key}:${row.change}`).join()}`;
    const siblings = parent < 0 ? rootLevel : childrenOf[parent]!;
    const existing = siblings.get(id);
    const duration = fiber.actualDuration ?? 0;
    if (existing != null) {
      const node = nodes[existing]!;
      node.count += 1;
      node.ms += duration;
      node.maxMs = Math.max(node.maxMs, duration);
      return existing;
    }
    if (nodes.length >= MAX_NODES) {
      folded += 1;
      return parent;
    }
    const node: TreeNode = {name, parent, reason, count: 1, ms: duration, maxMs: duration};
    if (keys.length > 0) node.changed = keys;
    if (memo) node.memo = true;
    if (alone) node.alone = true;
    // The React Compiler keeps its cache here; such components already memoize what they pass down.
    if (fiber.updateQueue?.memoCache != null) node.compiled = true;
    nodes.push(node);
    childrenOf.push(new Map());
    siblings.set(id, nodes.length - 1);
    return nodes.length - 1;
  };

  const visit = (fiber: Fiber, previous: Fiber | null, parent: number): void => {
    let owner = parent;
    onFiber?.(fiber);
    // React sets PerformedWork only when it called the component, not when it bailed out.
    if (isReported(fiber) && (previous === null || (fiber.flags & PERFORMED_WORK) !== 0)) owner = record(fiber, previous, parent);
    // Same child pointer: React bailed out of everything below.
    if (previous !== null && previous.child === fiber.child) return;
    for (let child = fiber.child; child; child = child.sibling) visit(child, child.alternate, owner);
  };

  const current = root.current;
  const mount = current.alternate == null || current.alternate.child == null;
  visit(current, mount ? null : current.alternate, -1);
  const origins = describeOrigins(updaters);
  return {durationMs: current.actualDuration ?? 0, mount, origins: origins.length > 0 || mount ? origins : originsFromTree(nodes), nodes, folded};
}

const MAX_FRAMES = 4;

/** Bundle positions of the JSX that created this element, innermost first, as React recorded them. */
function creationFrames(fiber: Fiber): string[] {
  const stack = fiber._debugStack?.stack;
  if (typeof stack !== 'string') return [];
  return stack.split('\n').filter(row => /https?:\/\/\S+:\d+:\d+/.test(row)).slice(0, MAX_FRAMES).map(row => row.trim().slice(0, 500));
}

/** Where a component is used (its JSX) and where it is defined. */
export type SourceFrames = {used?: string[]; defined?: string[]};

/**
 * Collects source positions once per component name. An element a component
 * created itself points into that component's own file, which is how the
 * definition is found: the element for <Row/> only says where Row is used.
 */
export function createSourceCollector(found: (name: string, frames: SourceFrames) => void): (fiber: Fiber) => void {
  const used = new Set<string>();
  const defined = new Set<string>();
  return fiber => {
    if (isComponent(fiber)) {
      const name = componentName(fiber.type);
      if (!used.has(name)) {
        used.add(name);
        const frames = creationFrames(fiber);
        if (frames.length > 0) found(name, {used: frames});
      }
    }
    const owner = fiber._debugOwner;
    if (!owner || !isComponent(owner)) return;
    const name = componentName(owner.type);
    if (defined.has(name)) return;
    defined.add(name);
    const frames = creationFrames(fiber);
    if (frames.length > 0) found(name, {defined: frames});
  };
}

/**
 * Calls `onCommit` after every React commit. React looks the function up on the
 * hook each time, so installing after React has loaded works. Returns null when
 * the build has no hook (release builds).
 */
export function watchCommits(onCommit: (root: FiberRoot) => void): (() => void) | null {
  const hook = (globalThis as {__REACT_DEVTOOLS_GLOBAL_HOOK__?: DevToolsHook}).__REACT_DEVTOOLS_GLOBAL_HOOK__;
  if (!hook) return null;
  const original = hook.onCommitFiberRoot;
  const patched = function patchedOnCommit(this: unknown, ...args: unknown[]) {
    const result = typeof original === 'function' ? Reflect.apply(original, this, args) : undefined;
    try {
      onCommit(args[1] as FiberRoot);
    } catch {
      // A React internal this version does not have must never break the app under test.
    }
    return result;
  };
  hook.onCommitFiberRoot = patched;
  return () => {
    if (hook.onCommitFiberRoot === patched) hook.onCommitFiberRoot = original;
  };
}
