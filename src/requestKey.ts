/** "GET /api/orders/:id". Must match `endpoint` in core/format.js, which names requests in reports. */
export function requestKey(method: string, url: string): string {
  const path = url
    .replace(/^https?:\/\/[^/]+/, '')
    .split('?')[0]!
    .split('/')
    .map(part => (/^[0-9a-f]{24}$/i.test(part) || /^\d+$/.test(part) || /^[0-9a-f-]{36}$/i.test(part) || /^id-\d+$/.test(part) ? ':id' : part))
    .join('/');
  return `${method} ${path}`;
}
