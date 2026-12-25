// Small, dependency-free statistics. Percentiles use linear interpolation
// between closest ranks (the same definition as numpy's default and Excel's
// PERCENTILE.INC), so figures match common tooling.

export const sum = values => values.reduce((total, value) => total + value, 0);
// Loops, not Math.max(...values): spreading 100k+ values overflows the call stack.
export function maxOf(values) {
  let best = null;
  for (const value of values) if (best === null || value > best) best = value;
  return best;
}

export function minOf(values) {
  let best = null;
  for (const value of values) if (best === null || value < best) best = value;
  return best;
}

export function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const h = (sorted.length - 1) * (p / 100);
  const low = Math.floor(h);
  const high = Math.ceil(h);
  return sorted[low] + (sorted[high] - sorted[low]) * (h - low);
}

export const median = values => percentile(values, 50);

/**
 * n, p50, p95 and max of a sample. p95 is null below `minP95` samples: with
 * few samples it is just the maximum under another name.
 */
export function summarize(values, minP95 = 10) {
  const clean = values.filter(Number.isFinite);
  return {
    n: clean.length,
    p50: percentile(clean, 50),
    p95: clean.length >= minP95 ? percentile(clean, 95) : null,
    max: maxOf(clean),
    total: sum(clean),
  };
}

/** Least-squares slope of y over x. Null with fewer than two distinct x values. */
export function slope(points) {
  if (points.length < 2) return null;
  const mx = sum(points.map(p => p.x)) / points.length;
  const my = sum(points.map(p => p.y)) / points.length;
  let num = 0;
  let den = 0;
  for (const {x, y} of points) {
    num += (x - mx) * (y - my);
    den += (x - mx) ** 2;
  }
  return den === 0 ? null : num / den;
}

/** Standard normal CDF (Abramowitz & Stegun 7.1.26, |error| < 1.5e-7). */
function normalCdf(z) {
  const t = 1 / (1 + 0.3275911 * (Math.abs(z) / Math.SQRT2));
  const poly = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  const erf = 1 - poly * Math.exp(-(z * z) / 2);
  return z >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
}

function ranks(values) {
  const order = values.map((value, index) => {return {value, index}}).sort((a, b) => a.value - b.value);
  const result = new Array(values.length);
  const tieSizes = [];
  for (let i = 0; i < order.length;) {
    let j = i;
    while (j + 1 < order.length && order[j + 1].value === order[i].value) j += 1;
    const rank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k += 1) result[order[k].index] = rank;
    if (j > i) tieSizes.push(j - i + 1);
    i = j + 1;
  }
  return {ranks: result, tieSizes};
}

// Counts of rank arrangements giving each U, for exact small-sample p-values.
function exactUDistribution(m, n) {
  let table = Array.from({length: n + 1}, () => [1]);
  for (let i = 1; i <= m; i += 1) {
    const next = [[1]];
    for (let j = 1; j <= n; j += 1) {
      const size = i * j + 1;
      const row = new Array(size).fill(0);
      // The largest value is either a B (adds nothing to U) or an A (beats all j Bs).
      const largestIsB = next[j - 1];
      const largestIsA = table[j];
      for (let u = 0; u < size; u += 1) {
        row[u] = (largestIsB[u] ?? 0) + (u - j >= 0 ? (largestIsA[u - j] ?? 0) : 0);
      }
      next.push(row);
    }
    table = next;
  }
  return table[n];
}

/**
 * Two-sided Mann-Whitney U test. Exact when there are no ties and both samples
 * have at most 20 values; otherwise the normal approximation with tie and
 * continuity correction. Returns null when either sample is empty.
 */
export function mannWhitney(a, b) {
  if (a.length === 0 || b.length === 0) return null;
  const {ranks: r, tieSizes} = ranks([...a, ...b]);
  const rankSumA = sum(r.slice(0, a.length));
  const u = rankSumA - (a.length * (a.length + 1)) / 2;
  const total = a.length * b.length;

  if (tieSizes.length === 0 && a.length <= 20 && b.length <= 20) {
    const counts = exactUDistribution(a.length, b.length);
    const all = sum(counts);
    const uInt = Math.round(u);
    const lower = sum(counts.slice(0, uInt + 1)) / all;
    const upper = sum(counts.slice(uInt)) / all;
    return {u, p: Math.min(1, 2 * Math.min(lower, upper)), method: 'exact'};
  }

  const N = a.length + b.length;
  const tieTerm = sum(tieSizes.map(t => t ** 3 - t)) / (N * (N - 1));
  const sigma = Math.sqrt((total / 12) * (N + 1 - tieTerm));
  if (sigma === 0) return {u, p: 1, method: 'normal'};
  const diff = u - total / 2;
  const z = (Math.abs(diff) - 0.5) / sigma;
  return {u, p: Math.min(1, 2 * (1 - normalCdf(Math.max(0, z)))), method: 'normal'};
}
