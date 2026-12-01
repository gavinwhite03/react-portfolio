/** Small numeric helpers: seeded RNG, k-means, silhouette, ridge regression with leave-one-out alpha selection. */

export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle<T>(xs: T[], seed: number): T[] {
  const rnd = mulberry32(seed);
  const a = xs.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** numpy.array_split: k nearly equal consecutive chunks (the first n % k get one extra). */
export function arraySplit<T>(xs: T[], k: number): T[][] {
  const out: T[][] = [];
  const base = Math.floor(xs.length / k);
  const extra = xs.length % k;
  let start = 0;
  for (let i = 0; i < k; i++) {
    const size = base + (i < extra ? 1 : 0);
    out.push(xs.slice(start, start + size));
    start += size;
  }
  return out;
}

export const mean = (v: ArrayLike<number>) => {
  let s = 0;
  for (let i = 0; i < v.length; i++) s += v[i];
  return v.length ? s / v.length : NaN;
};

/** Sample standard deviation (ddof = 1, like pandas). */
export const std = (v: ArrayLike<number>) => {
  const m = mean(v);
  let s = 0;
  for (let i = 0; i < v.length; i++) s += (v[i] - m) ** 2;
  return v.length > 1 ? Math.sqrt(s / (v.length - 1)) : NaN;
};

export const zscore = (v: number[]) => {
  const m = mean(v);
  const sd = std(v);
  return v.map((x) => (x - m) / ((Number.isFinite(sd) ? sd : 0) + 1e-9));
};

/** numpy.quantile with linear interpolation. */
export function quantile(values: number[], q: number): number {
  if (!values.length) return NaN;
  const a = values.slice().sort((x, y) => x - y);
  const pos = (a.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return a[lo] + (a[hi] - a[lo]) * (pos - lo);
}

export function dot(a: ArrayLike<number>, ai: number, b: ArrayLike<number>, bi: number, k: number) {
  let s = 0;
  for (let j = 0; j < k; j++) s += a[ai + j] * b[bi + j];
  return s;
}

/** Euclidean k-means (k-means++ init, Lloyd iterations, best of nInit). Rows of X are length d. */
export function kmeans(X: Float64Array[], k: number, nInit = 10, seed = 0, maxIter = 300) {
  const rnd = mulberry32(seed + 1);
  const n = X.length;
  const d = X[0].length;
  const dist2 = (a: Float64Array, b: Float64Array) => {
    let s = 0;
    for (let j = 0; j < d; j++) s += (a[j] - b[j]) ** 2;
    return s;
  };
  let best: { labels: Int32Array; centers: Float64Array[]; inertia: number } | null = null;
  for (let run = 0; run < nInit; run++) {
    // k-means++
    const centers: Float64Array[] = [Float64Array.from(X[Math.floor(rnd() * n)])];
    const dmin = X.map((x) => dist2(x, centers[0]));
    while (centers.length < k) {
      const total = dmin.reduce((a, b) => a + b, 0);
      let r = rnd() * total;
      let pick = 0;
      for (; pick < n - 1; pick++) {
        r -= dmin[pick];
        if (r <= 0) break;
      }
      centers.push(Float64Array.from(X[pick]));
      for (let i = 0; i < n; i++) dmin[i] = Math.min(dmin[i], dist2(X[i], centers[centers.length - 1]));
    }
    const labels = new Int32Array(n).fill(-1);
    let inertia = 0;
    for (let it = 0; it < maxIter; it++) {
      let changed = false;
      inertia = 0;
      for (let i = 0; i < n; i++) {
        let bl = 0;
        let bd = Infinity;
        for (let c = 0; c < k; c++) {
          const dd = dist2(X[i], centers[c]);
          if (dd < bd) {
            bd = dd;
            bl = c;
          }
        }
        inertia += bd;
        if (labels[i] !== bl) {
          labels[i] = bl;
          changed = true;
        }
      }
      if (!changed) break;
      for (let c = 0; c < k; c++) {
        const sum = new Float64Array(d);
        let cnt = 0;
        for (let i = 0; i < n; i++)
          if (labels[i] === c) {
            cnt++;
            for (let j = 0; j < d; j++) sum[j] += X[i][j];
          }
        if (cnt) centers[c] = sum.map((v) => v / cnt);
      }
    }
    if (!best || inertia < best.inertia) best = { labels: labels.slice(), centers, inertia };
  }
  return best!;
}

/** Mean silhouette score with cosine distance. */
export function silhouetteCosine(X: Float64Array[], labels: Int32Array, k: number): number {
  const n = X.length;
  const norms = X.map((x) => Math.sqrt(x.reduce((a, v) => a + v * v, 0)) + 1e-12);
  const size = new Array(k).fill(0);
  for (const l of labels) size[l]++;
  let total = 0;
  for (let i = 0; i < n; i++) {
    const sums = new Array(k).fill(0);
    for (let j = 0; j < n; j++) {
      if (i === j) continue;
      let s = 0;
      for (let t = 0; t < X[i].length; t++) s += X[i][t] * X[j][t];
      sums[labels[j]] += 1 - s / (norms[i] * norms[j]);
    }
    const own = labels[i];
    if (size[own] <= 1) continue; // silhouette 0 for singletons
    const a = sums[own] / (size[own] - 1);
    let b = Infinity;
    for (let c = 0; c < k; c++) if (c !== own && size[c]) b = Math.min(b, sums[c] / size[c]);
    total += (b - a) / Math.max(a, b);
  }
  return total / n;
}

function solve(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    const piv = M[c][c] || 1e-12;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / piv;
      for (let j = c; j <= n; j++) M[r][j] -= f * M[c][j];
    }
  }
  return M.map((row, i) => row[n] / (M[i][i] || 1e-12));
}

/** Ridge regression with intercept; alpha chosen by leave-one-out error (like sklearn RidgeCV). */
export function ridgeCV(X: number[][], y: number[], alphas = logspace(-2, 3, 20)) {
  const n = X.length;
  const p = X[0].length;
  const xm = Array.from({ length: p }, (_, j) => mean(X.map((r) => r[j])));
  const ym = mean(y);
  const Xc = X.map((r) => r.map((v, j) => v - xm[j]));
  const yc = y.map((v) => v - ym);
  const XtX = Array.from({ length: p }, (_, a) =>
    Array.from({ length: p }, (_, b) => Xc.reduce((s, r) => s + r[a] * r[b], 0)),
  );
  const Xty = Array.from({ length: p }, (_, a) => Xc.reduce((s, r, i) => s + r[a] * yc[i], 0));
  let best = { alpha: alphas[0], err: Infinity, coef: new Array(p).fill(0) };
  for (const alpha of alphas) {
    const A = XtX.map((row, i) => row.map((v, j) => v + (i === j ? alpha : 0)));
    const coef = solve(A, Xty);
    // hat diagonal h_ii = x_i' A^-1 x_i (+ 1/n for the intercept)
    let err = 0;
    for (let i = 0; i < n; i++) {
      const z = solve(A, Xc[i]);
      const h = Xc[i].reduce((s, v, j) => s + v * z[j], 0) + 1 / n;
      const r = yc[i] - Xc[i].reduce((s, v, j) => s + v * coef[j], 0);
      err += (r / (1 - h)) ** 2;
    }
    if (err < best.err) best = { alpha, err, coef };
  }
  const intercept = ym - best.coef.reduce((s, w, j) => s + w * xm[j], 0);
  return { coef: best.coef, intercept, alpha: best.alpha, predict: (x: number[]) => intercept + x.reduce((s, v, j) => s + v * best.coef[j], 0) };
}

export function logspace(a: number, b: number, n: number) {
  return Array.from({ length: n }, (_, i) => 10 ** (a + ((b - a) * i) / (n - 1)));
}
