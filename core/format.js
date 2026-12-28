export function fmtMs(value) {
  if (value == null || !Number.isFinite(value)) return 'n/a';
  const sign = value < 0 ? '−' : '';
  const abs = Math.abs(value);
  if (abs >= 10000) return `${sign}${(abs / 1000).toFixed(1)} s`;
  if (abs >= 1000) return `${sign}${(abs / 1000).toFixed(2)} s`;
  if (abs >= 100) return `${sign}${Math.round(abs)} ms`;
  if (abs >= 10) return `${sign}${abs.toFixed(1)} ms`;
  return `${sign}${abs.toFixed(2)} ms`;
}

export function fmtBytes(value) {
  if (value == null || !Number.isFinite(value)) return 'n/a';
  const sign = value < 0 ? '−' : '';
  const abs = Math.abs(value);
  if (abs < 1024) return `${sign}${Math.round(abs)} B`;
  if (abs < 1024 * 1024) return `${sign}${(abs / 1024).toFixed(1)} KB`;
  return `${sign}${(abs / (1024 * 1024)).toFixed(1)} MB`;
}

export function fmtPct(value, digits = 1) {
  if (value == null || !Number.isFinite(value)) return 'n/a';
  return `${value < 0 ? '−' : ''}${Math.abs(value).toFixed(digits)}%`;
}

export const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** Path without host or query, with id-like segments collapsed so one endpoint groups together. */
export function endpoint(path) {
  return String(path)
    .replace(/^https?:\/\/[^/]+/, '')
    .split('?')[0]
    .split('/')
    .map(part => (/^[0-9a-f]{24}$/i.test(part) || /^\d+$/.test(part) || /^[0-9a-f-]{36}$/i.test(part) || /^id-\d+$/.test(part) ? ':id' : part))
    .join('/');
}
