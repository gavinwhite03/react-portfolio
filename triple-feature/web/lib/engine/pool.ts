/**
 * Builds the ~150-film session pool for one user. TypeScript port of analysis/cf.py (fold-in, taste centers,
 * features, blend, bookshelf) and analysis/questions.py build_pool.
 *
 *   predicted stars = user mean + w1·svd_cos + w2·knn + w3·item_bias + w4·tmdb_quality (+ intercept)
 *   weights learned per user with ridge regression on out-of-fold features of the user's own ratings.
 */
import { comedyFirst, MOOD_FLOOR, MOODS, SUB_FLOOR, type Traits } from "./moods";
import { normTitle } from "../letterboxd/normalize";
import type { EngineData } from "./data";
import { arraySplit, dot, kmeans, mean, quantile, ridgeCV, shuffle, silhouetteCosine, zscore } from "./math";
import { type RatedFilm, Taste } from "./taste";
import type { PoolFilm, PoolResponse, ProfileStats, Tier, UserFilm } from "./types";

export const NEW_RELEASE_DAYS = 365;
export const POP_BAND_Z: [number, number] = [0.5, 2.0];
export const MIN_PUBLIC_RATING = 3.5;
export const N_DISCOVERY = 80;
export const N_WATCHLIST = 70;
// Just past the discovery band: the films everyone's heard of but not the blockbusters (Citizen Kane, 8 Mile, Lock,
// Stock...). Picked the same way as discoveries, flagged `mainstream`, and only offered if the user says yes.
export const MAINSTREAM_Z_MAX = 2.6;
export const N_MAINSTREAM = 30;
export const DISCOVERY_FIT_QUANTILE = 0.9;
const MIN_RUNTIME = 40;
const FOLDS = 5;
const CENTER_MIN_SIZE = 8;
const FIT_WEIGHT = 0.5;

/** A user film after catalog matching. */
export type MatchedFilm = UserFilm & { tmdb: number | null };

// ---------------------------------------------------------------- matching

export function matchFilms(d: EngineData, films: UserFilm[]): MatchedFilm[] {
  return films.map((f) => {
    if (f.tmdbId && d.filmIndex.has(f.tmdbId)) return { ...f, tmdb: f.tmdbId };
    if (!f.year) return { ...f, tmdb: null };
    const t = normTitle(f.name);
    for (const dy of [0, -1, 1]) {
      const hits = d.titleIndex.get(`${t}|${f.year + dy}`);
      if (hits?.length) {
        const best = hits.reduce((a, b) => (b[0] > a[0] || (b[0] === a[0] && b[1] > a[1]) ? b : a));
        return { ...f, tmdb: best[1] };
      }
    }
    return { ...f, tmdb: null };
  });
}


export function newReleaseIds(d: EngineData, today = new Date()): Set<number> {
  const cutoff = new Date(today.getTime() - NEW_RELEASE_DAYS * 86400e3).toISOString().slice(0, 10);
  const out = new Set<number>();
  d.films.release.forEach((r, i) => {
    if (r && r >= cutoff) out.add(d.films.id[i]);
  });
  return out;
}

// ---------------------------------------------------------------- CF for one training set

type Train = {
  ii: number[]; // CF rows of the user's rated films (unique)
  res: number[]; // residual vs. crowd expectation
  stars: number[]; // the user's stars on those films
  bu: number;
  resByRow: Map<number, number>;
  knnCols: Int32Array; // columns in the kNN table of the user's rated films (-1 if not a column)
  labels: number[]; // taste-center label per rated film
  centers: Float64Array[]; // k x dims (fold-in of each cluster)
  userDir: Float64Array | null; // unit single taste center (rating_balanced)
  ratingMean: number; // mean of all the user's ratings in this set (incl. films not in MovieLens)
};

function makeTrain(d: EngineData, films: MatchedFilm[]): Train {
  const { cf, k } = d;
  const seen = new Set<number>();
  const ii: number[] = [];
  const r: number[] = [];
  for (const f of films) {
    if (f.rating == null || f.tmdb == null || seen.has(f.tmdb)) continue;
    const fi = d.filmIndex.get(f.tmdb);
    if (fi == null) continue;
    seen.add(f.tmdb);
    const row = d.films.cf[fi];
    if (row < 0) continue;
    ii.push(row);
    r.push(f.rating);
  }
  const ratingMean = mean(films.filter((f) => f.rating != null).map((f) => f.rating!));
  const bu = ii.reduce((s, row, j) => s + r[j] - cf.mu - cf.bi[row], 0) / (ii.length + cf.user_reg);
  const res = ii.map((row, j) => r[j] - cf.mu - bu - cf.bi[row]);
  const resByRow = new Map(ii.map((row, j) => [row, res[j]]));
  const knnCols = Int32Array.from(ii, (row) => d.knnColOf[row]);

  // Taste centers: k-means on directions of films rated above expectation, k by silhouette.
  const D = ii.map((row) => Float64Array.from(d.dirs.subarray(row * k, row * k + k)));
  const posIdx = res.map((v, j) => (v > 0 ? j : -1)).filter((j) => j >= 0);
  let best: { sil: number; centers: Float64Array[]; k: number } | null = null;
  for (let kk = 2; kk <= 6; kk++) {
    if (posIdx.length < kk * CENTER_MIN_SIZE) break;
    const Xp = posIdx.map((j) => D[j]);
    const km = kmeans(Xp, kk, 10, 0);
    const sizes = new Array(kk).fill(0);
    km.labels.forEach((l) => sizes[l]++);
    if (Math.min(...sizes) < CENTER_MIN_SIZE) continue;
    const sil = silhouetteCosine(Xp, km.labels, kk);
    if (!best || sil > best.sil) best = { sil, centers: km.centers, k: kk };
  }
  let labels: number[];
  let nCenters = 1;
  if (!best) labels = ii.map(() => 0);
  else {
    nCenters = best.k;
    const cents = best.centers.map((c) => {
      const n = Math.sqrt(c.reduce((s, v) => s + v * v, 0)) || 1;
      return c.map((v) => v / n);
    });
    labels = D.map((x) => {
      let bl = 0;
      let bs = -Infinity;
      cents.forEach((c, ci) => {
        const s = dot(x, 0, c, 0, k);
        if (s > bs) {
          bs = s;
          bl = ci;
        }
      });
      return bl;
    });
  }
  const foldIn = (w: number[], mask: (j: number) => boolean) => {
    const v = new Float64Array(k);
    ii.forEach((row, j) => {
      if (!mask(j)) return;
      for (let t = 0; t < k; t++) v[t] += w[j] * d.V[row * k + t];
    });
    for (let t = 0; t < k; t++) v[t] /= d.sqrtS[t];
    return v;
  };
  const centers = Array.from({ length: nCenters }, (_, c) => foldIn(res, (j) => labels[j] === c));

  // Single taste center, "rating_balanced": weights = stars - the user's mean; each liked cluster counts equally.
  let userDir: Float64Array | null = null;
  if (ii.length >= 2) {
    const sm = mean(r);
    const w = r.map((x) => x - sm);
    const parts: Float64Array[] = [];
    for (let c = 0; c < nCenters; c++) {
      const idx = labels.map((l, j) => (l === c ? j : -1)).filter((j) => j >= 0);
      if (idx.reduce((s, j) => s + w[j], 0) <= 0) continue;
      const v = foldIn(w, (j) => labels[j] === c);
      const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) + 1e-9;
      parts.push(v.map((x) => x / n));
    }
    const v = parts.length ? parts.reduce((a, b) => a.map((x, t) => x + b[t])) : foldIn(w, () => true);
    const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) + 1e-9;
    userDir = v.map((x) => x / n);
  }
  return { ii, res, stars: r, bu, resByRow, knnCols, labels, centers, userDir, ratingMean };
}

/** Features [svd_cos, knn, item_bias, tmdb_quality] for one film (tmdb id) given a training set. */
function features(d: EngineData, tr: Train, tmdb: number): number[] {
  const { cf, k } = d;
  const fi = d.filmIndex.get(tmdb);
  const bayes = fi != null ? d.films.bayes[fi] : cf.bayes_mean;
  const tq = bayes - cf.tmdb_quality_center;
  const row = fi != null ? d.films.cf[fi] : -1;
  if (row < 0 || tr.ii.length === 0) return [0, 0, 0, tq];
  const svdCos = tr.userDir ? dot(d.dirs, row * k, tr.userDir, 0, k) : 0;
  // item-kNN: the user's residuals on the (up to 30) most similar films they rated (similarity table lookup)
  let sw = 0;
  let swr = 0;
  const kr = d.knnRowOf[row];
  if (kr >= 0) {
    const base = kr * d.cf.knn_cols.length;
    const hits: [number, number][] = [];
    for (let j = 0; j < tr.ii.length; j++) {
      const col = tr.knnCols[j];
      if (col < 0 || tr.ii[j] === row) continue;
      const s = d.knnSim[base + col];
      if (s > 0) hits.push([s, tr.res[j]]);
    }
    if (hits.length > cf.knn_use) hits.sort((a, b) => b[0] - a[0]);
    for (let j = 0; j < Math.min(cf.knn_use, hits.length); j++) {
      const s = hits[j][0] * cf.knn_scale;
      sw += s;
      swr += s * hits[j][1];
    }
  }
  const knn = swr / (sw + 1e-3);
  return [svdCos, knn, cf.bi[row], tq];
}

// ---------------------------------------------------------------- pool

export function tierOf(pz: number): Tier {
  const [lo, hi] = POP_BAND_Z;
  const pos = Math.min(Math.max((pz - lo) / (hi - lo), 0), 1 - 1e-9);
  return pos < 1 / 3 ? "hidden gem" : pos < 2 / 3 ? "middle" : "well-known";
}

type Cand = { row: number; tmdb: number; pred: number; onWatchlist: boolean; shelf: number; fit: number; sims: number[] };

export function buildPool(d: EngineData, userFilms: UserFilm[], today = new Date(), seed = 0): PoolResponse {
  const { cf, k } = d;
  const matched = matchFilms(d, userFilms);
  const fresh = newReleaseIds(d, today);
  // Training policy: new releases are dropped from the user's history (and never recommended).
  const train = matched.filter((f) => f.tmdb == null || !fresh.has(f.tmdb));
  const rated = train.filter((f) => f.rating != null && f.tmdb != null);
  if (rated.length < 10) throw new Error("Need at least 10 rated films that match our catalog.");

  // ---- out-of-fold blend weights
  const order = shuffle(rated, seed);
  const X: number[][] = [];
  const y: number[] = [];
  for (const fold of arraySplit(order, FOLDS)) {
    const held = new Set(fold);
    const tr = makeTrain(d, train.filter((f) => !held.has(f)));
    for (const f of fold) {
      X.push(features(d, tr, f.tmdb!));
      y.push(f.rating! - tr.ratingMean);
    }
  }
  const model = ridgeCV(X, y);
  const full = makeTrain(d, train);

  // ---- candidates: enough MovieLens ratings, not watched, not new, not a short
  const watched = new Set(matched.filter((f) => f.watched && f.tmdb != null).map((f) => f.tmdb!));
  const wl = new Set(matched.filter((f) => f.watchlist && f.tmdb != null).map((f) => f.tmdb!));
  const unitCenters = full.centers.map((c) => {
    const n = Math.sqrt(c.reduce((s, v) => s + v * v, 0)) + 1e-9;
    return c.map((v) => v / n);
  });
  const cands: Cand[] = [];
  for (let row = 0; row < d.nItems; row++) {
    const tmdb = cf.tmdb[row];
    if (cf.n[row] < cf.min_ml_ratings || (cf.runtime[row] ?? 0) < MIN_RUNTIME) continue;
    if (watched.has(tmdb) || fresh.has(tmdb)) continue;
    const pred = Math.min(5, Math.max(0.5, full.ratingMean + model.predict(features(d, full, tmdb))));
    const sims = unitCenters.map((c) => dot(d.dirs, row * k, c, 0, k));
    let shelf = 0;
    sims.forEach((s, i) => {
      if (s > sims[shelf]) shelf = i;
    });
    cands.push({ row, tmdb, pred, onWatchlist: wl.has(tmdb), shelf, fit: sims[shelf], sims });
  }
  const inBand = (c: Cand) => cf.pz[c.row] >= POP_BAND_Z[0] && cf.pz[c.row] <= POP_BAND_Z[1];

  // ---- bookshelf: one shelf per taste center, on-theme films above the user's floor for that kind of film
  const band = cands.filter(inBand);
  const thresholds = unitCenters.map((_, c) => quantile(band.map((x) => x.sims[c]), DISCOVERY_FIT_QUANTILE));
  const overall = mean(full.stars);
  // Fills up to n films round-robin across groups (shelf x tier), best-scoring first within each group
  const shelve = (films: Cand[], n: number) => {
    const byGroup = new Map<string, { c: Cand; score: number }[]>();
    for (let s = 0; s < unitCenters.length; s++) {
      const mine = full.stars.filter((_, j) => full.labels[j] === s);
      const floor = Math.min(mine.length ? mean(mine) : overall, overall);
      const shelf = films.filter((c) => c.shelf === s && c.fit >= thresholds[s] && c.pred >= floor);
      const zp = zscore(shelf.map((c) => c.pred));
      const zf = zscore(shelf.map((c) => c.fit));
      shelf.forEach((c, i) => {
        if (c.onWatchlist || cf.public[c.row] < MIN_PUBLIC_RATING) return;
        const key = `${s}|${tierOf(cf.pz[c.row])}`;
        const g = byGroup.get(key) ?? [];
        g.push({ c, score: zp[i] + FIT_WEIGHT * zf[i] });
        byGroup.set(key, g);
      });
    }
    const groups = [...byGroup.keys()].sort().map((key) => byGroup.get(key)!.sort((a, b) => b.score - a.score));
    const out: Cand[] = [];
    for (let depth = 0; out.length < n && groups.some((g) => g.length > depth); depth++)
      for (const g of groups) if (g.length > depth && out.length < n) out.push(g[depth].c);
    return out;
  };
  const disc = shelve(band, N_DISCOVERY);
  // the slightly more mainstream films, judged against the same on-theme bar as the discoveries
  const disc2 = shelve(
    cands.filter((c) => cf.pz[c.row] > POP_BAND_Z[1] && cf.pz[c.row] <= MAINSTREAM_Z_MAX),
    N_MAINSTREAM,
  );

  // ---- watchlist: every eligible watchlist film, no popularity band (the user already chose them)
  const wlPicks = cands
    .filter((c) => c.onWatchlist && cf.public[c.row] >= MIN_PUBLIC_RATING)
    .sort((a, b) => b.pred - a.pred)
    .slice(0, N_WATCHLIST);

  const chosen = [...disc, ...disc2, ...wlPicks];

  // ---- mood floor: every mood and sub-genre option needs a few films behind it, even ones the taste centers
  // miss (someone who rarely logs rom-coms still gets a rom-com option). Counts new discoveries only, so the
  // options survive "something new". Tops up with the best predicted films that still clear the user's average.
  const traits = (c: Cand): Traits => ({
    genres: (d.films.g[d.filmIndex.get(c.tmdb)!] ?? []).map((g) => d.films.genres[g]),
    cert: cf.cert[c.row],
    microgenre: cf.microgenre[c.row],
    depth: cf.depth[c.row] ?? 0,
    lang: cf.lang[c.row],
  });
  const inChosen = new Set(chosen.map((c) => c.row));
  // Any popularity (not just the discovery band): superhero films, say, are all very well known
  const byPred = cands.filter((c) => !c.onWatchlist && cf.public[c.row] >= MIN_PUBLIC_RATING && c.pred >= overall).sort((a, b) => b.pred - a.pred);
  const floor = (fits: (t: Traits) => boolean, min: number) => {
    let have = chosen.filter((c) => !c.onWatchlist && fits(traits(c))).length;
    for (const c of byPred) {
      if (have >= min) break;
      if (inChosen.has(c.row) || !fits(traits(c))) continue;
      chosen.push(c);
      inChosen.add(c.row);
      have++;
    }
  };
  for (const m of MOODS) {
    floor(m.rule, MOOD_FLOOR);
    for (const sub of m.subs) floor((t) => m.rule(t) && sub.rule(t), SUB_FLOOR);
  }

  const zp = zscore(chosen.map((c) => c.pred));
  const zf = zscore(chosen.map((c) => c.fit));
  const genres = d.films.genres;
  // The user's rated catalog films, once each (all of them, new releases included: this is about what they love)
  const seenFi = new Set<number>();
  const ratedFilms: RatedFilm[] = [];
  for (const f of matched) {
    if (f.rating == null || f.tmdb == null) continue;
    const fi = d.filmIndex.get(f.tmdb);
    if (fi == null || seenFi.has(fi)) continue;
    seenFi.add(fi);
    ratedFilms.push({ fi, rating: f.rating, rewatches: f.rewatches });
  }
  const taste = new Taste(d, ratedFilms);
  const pool: PoolFilm[] = chosen.map((c, i) => {
    const fi = d.filmIndex.get(c.tmdb)!;
    const cast = (d.films.cast[fi] ?? []).slice(0, 5);
    return {
      id: c.tmdb,
      title: d.films.title[fi],
      year: d.films.year[fi],
      runtime: cf.runtime[c.row] ?? 0,
      genres: d.films.g[fi].map((g) => genres[g]),
      directors: cf.directors[c.row] ?? [],
      lang: cf.lang[c.row] ?? "",
      voteAvg: cf.vote_avg[c.row] ?? 0,
      publicRating: cf.public[c.row],
      mlRatings: cf.n[c.row],
      popularityZ: cf.pz[c.row],
      tier: tierOf(cf.pz[c.row]),
      onWatchlist: c.onWatchlist,
      mainstream: !c.onWatchlist && cf.pz[c.row] > POP_BAND_Z[1],
      shelf: c.shelf,
      fit: c.fit,
      predicted: c.pred,
      microgenre: cf.microgenre[c.row] ?? "",
      depth: cf.depth[c.row] ?? 0,
      baseScore: zp[i] + FIT_WEIGHT * zf[i],
      poster: cf.poster[c.row] ?? "",
      backdrop: cf.backdrop[c.row] ?? "",
      overview: cf.overview[c.row] ?? "",
      tagline: cf.tagline[c.row] ?? "",
      writers: cf.writers[c.row] ?? [],
      countries: cf.countries[c.row] ?? [],
      cert: cf.cert[c.row] ?? "",
      cast: cast.map((a) => d.films.people[a]),
      because: becauseYouLoved(d, full, c.row),
      favActors: taste.favoriteActors(cast).slice(0, 2),
      pair: taste.bestPair(d.films.cast[fi] ?? []),
    };
  });
  return { pool, stats: profileStats(d, matched, full), insights: taste.insights(Date.now() % 100000) };
}

/**
 * The user's best-loved films that are most like this one. Three signals, so the match is both "people who
 * rate like you" and on-theme:
 *   item-kNN similarity (how alike MovieLens users rate the two films, scaled to the best match),
 *   closeness in taste space (SVD directions), and genre overlap (Jaccard) as a multiplier.
 * A film is only eligible if it's in the same genre territory (see sameTerritory), so a war film is never
 * explained by a romance or a comedy even if the same people happen to like both.
 */
function becauseYouLoved(d: EngineData, tr: Train, row: number, n = 6) {
  const { k } = d;
  const lovedMin = Math.max(4, mean(tr.stars) + 0.5);
  const kr = d.knnRowOf[row];
  const base = kr >= 0 ? kr * d.cf.knn_cols.length : -1;
  const fiT = d.filmOfRow[row];
  const gT = new Set(d.films.g[fiT]);
  const genre = (i: number) => d.films.genres[i];
  const cands: { j: number; knn: number; cos: number; g: number }[] = [];
  for (let j = 0; j < tr.ii.length; j++) {
    if (tr.stars[j] < lovedMin || tr.ii[j] === row) continue;
    const col = tr.knnCols[j];
    // Lift, not raw similarity: a film everyone has seen (Love Actually, La La Land) is "similar" to almost
    // everything, so divide by how similar it is to films on average.
    const knn = base >= 0 && col >= 0 ? d.knnSim[base + col] / Math.sqrt(d.knnColMean[col] + 1) : 0;
    const cos = dot(d.dirs, row * k, d.dirs, tr.ii[j] * k, k);
    const g = d.films.g[d.filmOfRow[tr.ii[j]]];
    if (!sameTerritory([...gT].map(genre), g.map(genre))) continue;
    const inter = g.filter((x) => gT.has(x)).length;
    cands.push({ j, knn, cos, g: inter / (gT.size + g.length - inter || 1) });
  }
  const maxKnn = Math.max(1e-9, ...cands.map((c) => c.knn));
  return cands
    .map((c) => ({ j: c.j, s: (c.knn / maxKnn + Math.max(c.cos, 0)) * (0.4 + c.g) }))
    .sort((a, b) => b.s - a.s)
    .slice(0, n)
    .map(({ j }) => {
      const fi = d.filmOfRow[tr.ii[j]];
      return { title: d.films.title[fi], year: d.films.year[fi], rating: tr.stars[j] };
    });
}

// ---------------------------------------------------------------- stats for the recap pages

function profileStats(d: EngineData, matched: MatchedFilm[], full: Train): ProfileStats {
  const inCat = matched.filter((f) => f.tmdb != null && d.filmIndex.has(f.tmdb));
  const rated = matched.filter((f) => f.rating != null);
  const ratedCat = inCat.filter((f) => f.rating != null);
  const avg = rated.length ? mean(rated.map((f) => f.rating!)) : null;

  // Top director: count x average rating among rated films with a known director (MovieLens candidates carry
  // directors; for others we only know genres), min 3 films.
  const byDir = new Map<string, number[]>();
  const decades = new Map<number, number>();
  let runtimeSum = 0;
  let runtimeN = 0;
  let contrarian: ProfileStats["contrarian"] = null;
  let gap = 0;
  for (const f of ratedCat) {
    const fi = d.filmIndex.get(f.tmdb!)!;
    const row = d.films.cf[fi];
    const year = d.films.year[fi];
    if (year && f.rating! >= 4) decades.set(Math.floor(year / 10) * 10, (decades.get(Math.floor(year / 10) * 10) ?? 0) + 1);
    if (row >= 0) {
      for (const dn of d.cf.directors[row] ?? []) byDir.set(dn, [...(byDir.get(dn) ?? []), f.rating!]);
      const rt = d.cf.runtime[row];
      if (rt) {
        runtimeSum += rt;
        runtimeN++;
      }
      const pub = d.cf.public[row];
      if (d.cf.n[row] >= 1000 && pub - f.rating! > gap) {
        gap = pub - f.rating!;
        contrarian = { title: d.films.title[fi], year, rating: f.rating!, publicRating: Math.round(pub * 10) / 10 };
      }
    }
  }
  let topDirector: ProfileStats["topDirector"] = null;
  for (const [name, rs] of byDir) {
    if (rs.length < 3) continue;
    const score = rs.length * mean(rs);
    if (!topDirector || score > topDirector.films * topDirector.avg) topDirector = { name, films: rs.length, avg: Math.round(mean(rs) * 10) / 10 };
  }
  const hi = [...decades.values()].reduce((a, b) => a + b, 0);
  const topDec = [...decades.entries()].sort((a, b) => b[1] - a[1])[0];
  return {
    films: matched.length,
    matched: inCat.length,
    rated: rated.length,
    avgRating: avg == null ? null : Math.round(avg * 100) / 100,
    watchlist: matched.filter((f) => f.watchlist).length,
    tasteCenters: full.centers.length,
    topDirector,
    topDecade: topDec ? { decade: topDec[0], share: Math.round((topDec[1] / hi) * 100) / 100 } : null,
    avgRuntime: runtimeN ? Math.round(runtimeSum / runtimeN) : null,
    contrarian: gap >= 1.5 ? contrarian : null,
  };
}

const BROAD = new Set(["Drama"]); // too common to make two films alike on its own
// Must agree: a different kind of film (format) or a different register (tone). A comedy never explains a
// serious crime drama, even though both are tagged Crime.
// Comedy goes by the main genre, not any tag: Pulp Fiction is tagged Comedy, but Horrible Bosses doesn't explain it.
const FORMAT = ["Animation", "Documentary", "Horror"];

/**
 * Are two films in the same genre territory? They must agree on format and tone (animated, documentary, horror:
 * all-or-nothing; comedy: whether it's the main genre), share
 * at least one defining genre (Drama only counts when it's all the target has), and overlap by Jaccard >= 0.2.
 */
export function sameTerritory(target: string[], other: string[]): boolean {
  for (const f of FORMAT) if (target.includes(f) !== other.includes(f)) return false;
  if (comedyFirst(target) !== comedyFirst(other)) return false;
  const core = target.filter((g) => !BROAD.has(g));
  const defining = core.length ? core : target;
  if (!defining.some((g) => other.includes(g))) return false;
  const inter = target.filter((g) => other.includes(g)).length;
  return inter / (new Set([...target, ...other]).size || 1) >= 0.2;
}
