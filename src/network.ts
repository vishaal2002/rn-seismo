// Times requests made through XMLHttpRequest, which React Native's fetch and
// axios use, and through a global fetch that does not, such as Expo's.
import {holdFor} from './pilot';
import {activeScreen, isEnabled, isRecording, now, recordRequest, recordingSession, requestStarted} from './recorder';
import {requestKey} from './requestKey';

type RequestInfo = {method: string; url: string};
type Held = {timer: ReturnType<typeof setTimeout>; release: () => void};

const pending = new WeakMap<object, RequestInfo>();
const held = new WeakMap<object, Held>();
/** Calls to the global fetch that are still running, and whether an XMLHttpRequest was opened for them. */
const fetches = new Set<RequestInfo & {xhr: boolean}>();
/** Unknown until a fetch has completed. True: XMLHttpRequest already covers fetch here. */
let fetchUsesXhr: boolean | null = null;
const ignoredPrefixes = new Set<string>();
let installed = false;
let redact: (url: string) => string = defaultRedact;

// Numbered in the order they are first seen, so two ids stay different without either being stored.
const idLabels = new Map<string, string>();

/**
 * Path segments that name one user, record or session. A username that is a plain word cannot be
 * told apart from any other word; apps with those in their paths need their own `redactUrl`.
 */
function isIdentifier(segment: string): boolean {
  const digits = segment.replace(/\D/g, '').length;
  return (
    digits === segment.length
    || /^did:/i.test(segment)
    || segment.includes('@')
    || /^eyJ[\w-]+\./.test(segment)
    || /^[0-9a-f-]{16,}$/i.test(segment)
    || (digits >= 2 && /^[a-z0-9]{12,}$/i.test(segment))
    || (digits >= 3 && /^[\w-]{20,}$/.test(segment))
  );
}

function hideIdentifier(segment: string): string {
  let text = segment;
  try {
    text = decodeURIComponent(segment);
  } catch {
    // Not valid encoding: judge it as written.
  }
  if (text === '' || !isIdentifier(text)) return segment;
  const label = idLabels.get(text) ?? `id-${idLabels.size + 1}`;
  idLabels.set(text, label);
  return label;
}

/**
 * Drops query string, fragment and any user:password, which often hold tokens or personal data,
 * and replaces ids in the path with labels. The host is kept.
 */
export function defaultRedact(url: string): string {
  const [, origin = '', path = ''] = /^([a-z][\w+.-]*:\/\/[^/?#]*)?([^?#]*)/i.exec(url) ?? [];
  const cut = origin.replace(/\/\/.*@/, '//') + path.split('/').map(hideIdentifier).join('/');
  return cut.length > 200 ? `${cut.slice(0, 197)}...` : cut;
}

/** Requests to URLs starting with `prefix` are not recorded (used for the dashboard's own traffic). */
export function ignoreUrlPrefix(prefix: string): void {
  ignoredPrefixes.add(prefix);
}

export function setUrlRedactor(fn: ((url: string) => string) | undefined): void {
  redact = fn ?? defaultRedact;
}

function storedPath(url: string): string {
  try {
    return redact(url);
  } catch {
    return defaultRedact(url);
  }
}

type Tracked = {holdMs: number; ended: () => void; record: (status: number | null) => void};

/** Null when this request is not to be recorded. */
function track({method, url}: RequestInfo, hasBody: boolean): Tracked | null {
  if (!isEnabled() || !isRecording() || [...ignoredPrefixes].some(prefix => url.startsWith(prefix))) return null;
  const started = now();
  const screen = activeScreen();
  const session = recordingSession();
  const path = storedPath(url);
  const key = requestKey(method, path);
  const plain = !hasBody && !url.includes('?') && !key.includes(':id');
  return {
    holdMs: holdFor(key),
    ended: requestStarted(),
    record: status => {
      if (!isRecording() || recordingSession() !== session) return;
      recordRequest({screen, method, path, durationMs: now() - started, status, plain});
    },
  };
}

export function instrumentNetwork(): void {
  if (installed) return;
  installed = true;
  if (globalThis.XMLHttpRequest) patchXhr(globalThis.XMLHttpRequest.prototype);
  if (typeof globalThis.fetch === 'function') globalThis.fetch = timedFetch(globalThis.fetch);
}

function patchXhr(proto: XMLHttpRequest): void {
  const {open, send, abort} = proto;

  proto.open = function patchedOpen(this: XMLHttpRequest, ...args: unknown[]) {
    const info = {method: String(args[0]).toUpperCase(), url: String(args[1])};
    pending.set(this, info);
    const caller = [...fetches].find(call => !call.xhr && call.url === info.url && call.method === info.method);
    if (caller) caller.xhr = true;
    return Reflect.apply(open, this, args);
  };

  proto.send = function patchedSend(this: XMLHttpRequest, ...args: unknown[]) {
    const info = pending.get(this);
    const passThrough = () => Reflect.apply(send, this, args);
    const request = info ? track(info, args[0] != null) : null;
    if (!request) return passThrough();

    let aborted = false;
    // A request the app cancelled (unmount, AbortController) is neither slow nor failed.
    this.addEventListener('abort', () => {
      aborted = true;
      request.ended();
    });
    this.addEventListener('loadend', () => {
      request.ended();
      if (!aborted) request.record(this.status > 0 ? this.status : null);
    });
    if (request.holdMs === 0) return passThrough();
    held.set(this, {timer: setTimeout(() => {
      held.delete(this);
      passThrough();
    }, request.holdMs), release: passThrough});
    return undefined;
  };

  proto.abort = function patchedAbort(this: XMLHttpRequest) {
    // Aborting before the held send would leave the app without its abort event, so send first.
    const waiting = held.get(this);
    if (waiting) {
      clearTimeout(waiting.timer);
      held.delete(this);
      waiting.release();
    }
    return Reflect.apply(abort, this, []);
  };
}

function timedFetch(original: typeof fetch): typeof fetch {
  return async function fetch(input, init) {
    if (fetchUsesXhr) return original(input, init);
    const from = typeof input === 'object' && 'url' in input ? input : null;
    const call = {method: (init?.method ?? from?.method ?? 'GET').toUpperCase(), url: from?.url ?? String(input), xhr: false};
    const request = track(call, init?.body != null || (from != null && call.method !== 'GET'));
    fetches.add(call);
    let status: number | null = null;
    try {
      // Holding waits until fetch is known not to use XMLHttpRequest, which would hold the request a second time.
      if (request && request.holdMs > 0 && fetchUsesXhr === false) await new Promise<void>(resolve => setTimeout(resolve, request.holdMs));
      const response = await original(input, init);
      status = response.status;
      return response;
    } finally {
      fetches.delete(call);
      fetchUsesXhr ??= call.xhr;
      request?.ended();
      const cancelled = init?.signal?.aborted ?? from?.signal?.aborted ?? false;
      if (!call.xhr && !(status === null && cancelled)) request?.record(status);
    }
  };
}
