// Builders for small hand-written sessions, so each test shows the exact events it relies on.
export function session(events, extra = {}) {
  return {format: 'rnspa-session', version: 1, clock: 'performance.now', events, ...extra};
}

export const nav = (at, screen, from = 'Home') => {return {kind: 'navigation', at, screen, from}};
export const touch = (at, screen) => {return {kind: 'touch', at, screen, x: 1, y: 1}};
export const ready = (at, screen, sinceFocusMs, warm = false) => {return {kind: 'ready', at, screen, sinceFocusMs, warm}};
export const commit = (at, screen, actualDuration, phase = 'update', id = 'screen-tree') =>
  {return {kind: 'commit', at, screen, id, phase, actualDuration, baseDuration: actualDuration, startTime: at - actualDuration}};
export const gap = (at, screen, gapMs) => {return {kind: 'js-gap', at, screen, gapMs}};
export const request = (at, screen, durationMs, path = '/api/x', status = 200) =>
  {return {kind: 'request', at, screen, method: 'GET', path, durationMs, status}};
export const heap = (at, screen, mb) => {return {kind: 'memory', at, screen, scope: 'js-heap', bytes: mb * 1024 * 1024, source: 'test'}};
export const frames = (at, screen, count, dropped, worstMs = 20) =>
  {return {kind: 'frames', at, screen, windowMs: 2000, frames: count, dropped, slow: dropped, worstMs, refreshHz: 60}};
export const cause = (at, screen, component, reason, changed = []) => {return {kind: 'render-cause', at, screen, component, reason, changed}};
export const dispatch = (at, screen, type, durationMs) => {return {kind: 'dispatch', at, screen, type, durationMs}};
