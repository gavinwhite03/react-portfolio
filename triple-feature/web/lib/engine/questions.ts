/**
 * Adaptive questions that narrow the ~150-film pool to a final 3. Port of analysis/questions.py (runs in the
 * browser: the pool is small, so every answer is instant).
 */
import { MOODS } from "./moods";
import type { PoolFilm, Tier } from "./types";

export const MIN_OPTION_SIZE = 3;
export const OBVIOUS_SHARE = 0.85;
export const STOP_AT = 12;
export const MAX_QUESTIONS = 7; // includes the sub-genre follow-up

type Test = ((p: PoolFilm, pool: PoolFilm[]) => boolean) | null;
export type Option = { label: string; test: Test };
export type QuestionKey = "watchlist" | "mainstream" | "mood" | "depth" | "runtime" | "era" | "comfort" | "company" | "subtitles" | `sub:${string}`;
export type Question = { key: QuestionKey; text: string; options: Option[] };

const has = (...gs: string[]) => (p: PoolFilm) => p.genres.some((g) => gs.includes(g));
const median = (xs: number[]) => {
  const a = xs.slice().sort((x, y) => x - y);
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
};
// Median splits are relative to the pool at the time of asking; cache per pool array.
const medCache = new WeakMap<PoolFilm[], Record<string, number>>();
const poolMedian = (pool: PoolFilm[], key: "depth" | "fit") => {
  const c = medCache.get(pool) ?? {};
  c[key] ??= median(pool.map((p) => p[key]));
  medCache.set(pool, c);
  return c[key];
};
const ANY: Option = { label: "No preference", test: null };

export const QUESTIONS: Question[] = [
  {
    key: "watchlist",
    text: "Something from your watchlist, or something new?",
    options: [
      { label: "From my watchlist", test: (p) => p.onWatchlist },
      { label: "Something new", test: (p) => !p.onWatchlist },
      { label: "Either", test: null },
    ],
  },
  {
    key: "mainstream",
    text: "Okay with something a little more mainstream?",
    options: [
      { label: "Sure, film bro me", test: null },
      { label: "Keep it off the beaten path", test: (p) => !p.mainstream },
    ],
  },
  {
    key: "mood",
    text: "What genre are you in the mood for?",
    options: [
      ...MOODS.map(({ label, rule }) => ({ label, test: (p: PoolFilm) => rule(p) })),
      { label: "Any genre", test: null },
    ],
  },
  {
    key: "depth",
    text: "Easy watch or something to think about?",
    options: [
      { label: "Easy watch", test: (p, pool) => p.depth <= poolMedian(pool, "depth") },
      { label: "Something to think about", test: (p, pool) => p.depth > poolMedian(pool, "depth") },
      ANY,
    ],
  },
  {
    key: "runtime",
    text: "How much time do you have?",
    options: [
      { label: "Under 1h45", test: (p) => p.runtime < 105 },
      { label: "About 2 hours", test: (p) => p.runtime >= 105 && p.runtime <= 135 },
      { label: "Long is fine", test: (p) => p.runtime > 120 },
      ANY,
    ],
  },
  {
    key: "era",
    text: "Any era?",
    options: [
      { label: "Before 2000", test: (p) => p.year < 2000 },
      { label: "2000s and early 2010s", test: (p) => p.year >= 2000 && p.year <= 2014 },
      { label: "2015 or later", test: (p) => p.year >= 2015 },
      ANY,
    ],
  },
  {
    key: "comfort",
    text: "Stay in your lane or try something a bit different?",
    options: [
      { label: "Stay in my lane", test: (p, pool) => p.fit >= poolMedian(pool, "fit") },
      { label: "Something different", test: (p, pool) => p.fit < poolMedian(pool, "fit") },
      ANY,
    ],
  },
  {
    key: "company",
    text: "Who's watching?",
    options: [
      { label: "Just me", test: null },
      { label: "Date night", test: (p) => has("Romance", "Comedy", "Drama")(p) && !has("Horror", "War")(p) },
      { label: "A group", test: (p) => has("Comedy", "Action", "Adventure", "Animation")(p) && p.popularityZ >= 1.0 },
    ],
  },
  {
    key: "subtitles",
    text: "Are subtitles OK?",
    options: [
      { label: "English only", test: (p) => p.lang === "en" },
      { label: "Subtitles are fine", test: null },
    ],
  },
];
/** Sub-genre follow-ups, one per mood, asked right after that mood is picked. */
export const SUB_QUESTIONS: Question[] = MOODS.map((m) => ({
  key: `sub:${m.key}` as QuestionKey,
  text: m.question,
  options: [...m.subs.map(({ label, rule }) => ({ label, test: (p: PoolFilm) => rule(p) })), ANY],
}));
const SUB_FOR_MOOD = new Map(MOODS.map((m, i) => [m.label, SUB_QUESTIONS[i]]));

export const BY_KEY = Object.fromEntries([...QUESTIONS, ...SUB_QUESTIONS].map((q) => [q.key, q])) as Record<QuestionKey, Question>;

export const optionSize = (o: Option, pool: PoolFilm[]) => (o.test ? pool.filter((p) => o.test!(p, pool)).length : pool.length);

/** Options that leave enough films ("no preference" always qualifies). */
export const viableOptions = (q: Question, pool: PoolFilm[]) =>
  q.options.filter((o) => o.test === null || optionSize(o, pool) >= MIN_OPTION_SIZE);

/** Entropy of how the pool divides among the real options; 0 if the question is useless or obvious. */
export function splitValue(q: Question, pool: PoolFilm[]): number {
  let real = q.options.filter((o) => o.test).map((o) => optionSize(o, pool)).filter((n) => n >= MIN_OPTION_SIZE);
  if (!real.length) return 0;
  if (real.length === 1) real = [real[0], pool.length - real[0]]; // yes/no style: "this" vs. "the rest"
  if (Math.min(...real) <= 0 || Math.max(...real) >= OBVIOUS_SHARE * pool.length) return 0;
  const total = real.reduce((a, b) => a + b, 0);
  return -real.reduce((s, n) => s + (n / total) * Math.log(n / total), 0);
}

export type Answer = { key: QuestionKey; label: string; left: number };
export type SessionState = { pool: PoolFilm[]; answers: Answer[] };

export function nextQuestion(s: SessionState): Question | null {
  const asked = new Set(s.answers.map((a) => a.key));
  if (!asked.has("watchlist") && splitValue(BY_KEY.watchlist, s.pool) > 0) return BY_KEY.watchlist;
  // Opt-in, so it's asked whenever it would change anything (not left to the entropy pick below)
  if (!asked.has("mainstream") && mainstreamMatters(s.pool)) return BY_KEY.mainstream;
  // A mood answer is followed straight away by its sub-genre question, if at least two sub-genres have films
  const mood = s.answers.find((a) => a.key === "mood");
  const sub = mood && SUB_FOR_MOOD.get(mood.label);
  if (sub && !asked.has(sub.key) && viableOptions(sub, s.pool).filter((o) => o.test).length >= 2) return sub;
  let best: Question | null = null;
  let bestV = 0;
  for (const q of QUESTIONS) {
    if (asked.has(q.key)) continue;
    const v = splitValue(q, s.pool);
    if (v > bestV) {
      bestV = v;
      best = q;
    }
  }
  return best;
}

/** Enough mainstream films to offer, and enough of everything else to fall back on. */
const mainstreamMatters = (pool: PoolFilm[]) => {
  const n = pool.filter((p) => p.mainstream).length;
  return n >= MIN_OPTION_SIZE && pool.length - n >= MIN_OPTION_SIZE;
};

/** Mainstream films are opt-in: offered only if the user said yes to them. */
export const allowsMainstream = (s: SessionState) =>
  s.answers.some((a) => a.key === "mainstream" && a.label === BY_KEY.mainstream.options[0].label);

/** The films the final picks may come from: the narrowed pool, minus mainstream ones unless the user opted in. */
export const pickable = (s: SessionState) => (allowsMainstream(s) ? s.pool : s.pool.filter((p) => !p.mainstream));

export const isDone = (s: SessionState) => s.pool.length <= STOP_AT || s.answers.length >= MAX_QUESTIONS || nextQuestion(s) === null;

export function answer(s: SessionState, key: QuestionKey, label: string): SessionState {
  const opt = BY_KEY[key].options.find((o) => o.label === label)!;
  let pool = s.pool;
  if (opt.test) {
    const kept = pool.filter((p) => opt.test!(p, s.pool));
    if (kept.length >= MIN_OPTION_SIZE) pool = kept;
  }
  return { pool, answers: [...s.answers, { key, label, left: pool.length }] };
}

export type Slot = Tier | "from your watchlist";
export type Pick = PoolFilm & { slot: Slot; borrowedFrom: Tier | null };

const TIER_ORDER: Tier[] = ["hidden gem", "middle", "well-known"];

/**
 * The final 3. Watchlist-only pool: the 3 best-scoring films (popularity doesn't matter, the user already wants them).
 * Otherwise one well-known, one middle, one hidden gem; tiers only constrain new discoveries, a watchlist film can fill
 * any slot, and an empty slot borrows from the nearest tier. `exclude` supports "swap this one". At most `maxAnimated`
 * animated films (see animationCap); `wider` (see widerPools) is where a live-action stand-in comes from when the
 * narrowed pool has none.
 */
export function finalThree(pool: PoolFilm[], exclude: Set<number> = new Set(), maxAnimated = Infinity, wider: PoolFilm[][] = []): Pick[] {
  const byScore = (src: PoolFilm[]) => src.filter((p) => !exclude.has(p.id)).sort((a, b) => b.baseScore - a.baseScore);
  const sorted = byScore(pool);
  const widerSorted = wider.map(byScore);
  const picks: Pick[] = [];
  const used = new Set<number>();
  // Where to look for each slot. Once the animation cap is reached: a live-action film from the narrowed pool, then
  // from the wider pools (undoing one answer at a time), and only then an animated one, since three picks beat two.
  const live = (p: PoolFilm) => !isAnimated(p);
  const any = () => true;
  const passes = (): [PoolFilm[], (p: PoolFilm) => boolean][] =>
    picks.filter(isAnimated).length >= maxAnimated
      ? [[sorted, live], ...widerSorted.map((w): [PoolFilm[], (p: PoolFilm) => boolean] => [w, live]), [sorted, any]]
      : [[sorted, any]];
  if (sorted.length && sorted.every((p) => p.onWatchlist)) {
    for (let k = 0; k < 3; k++) {
      const c = passes().map(([src, ok]) => src.find((p) => ok(p) && !used.has(p.id))).find(Boolean);
      if (!c) break;
      picks.push({ ...c, slot: "from your watchlist", borrowedFrom: null });
      used.add(c.id);
    }
    return picks;
  }
  for (const want of ["well-known", "middle", "hidden gem"] as Tier[]) {
    const order = TIER_ORDER.slice().sort((a, b) => Math.abs(TIER_ORDER.indexOf(a) - TIER_ORDER.indexOf(want)) - Math.abs(TIER_ORDER.indexOf(b) - TIER_ORDER.indexOf(want)));
    slot: for (const [src, ok] of passes()) {
      for (const tier of order) {
        const c = src.find((p) => (p.tier === tier || p.onWatchlist) && !used.has(p.id) && ok(p));
        if (c) {
          picks.push({ ...c, slot: c.onWatchlist ? "from your watchlist" : want, borrowedFrom: c.onWatchlist || tier === want ? null : tier });
          used.add(c.id);
          break slot;
        }
      }
    }
  }
  return picks;
}

export const isAnimated = (p: PoolFilm) => p.genres.includes("Animation");

/**
 * How many animated films the final three (and swaps) may hold: any number if the user chose the Animation mood,
 * otherwise one, so a session that never asked for animation doesn't end up mostly cartoons.
 */
export const animationCap = (s: SessionState) =>
  s.answers.some((a) => a.key === "mood" && a.label === MOODS.find((m) => m.key === "animated")!.label) ? Infinity : 1;

/**
 * The session's earlier, wider pools, narrowest first: the answers replayed on the full pool, leaving off the last one,
 * then the last two, and so on. The first answer (watchlist or new) is always kept, and so is the mainstream opt-in.
 */
export function widerPools(s: SessionState, full: PoolFilm[]): PoolFilm[][] {
  const pools: PoolFilm[][] = [];
  let cur: SessionState = { pool: full, answers: [] };
  for (const a of s.answers.slice(0, -1)) {
    cur = answer(cur, a.key, a.label);
    pools.push(pickable({ pool: cur.pool, answers: s.answers }));
  }
  return pools.reverse();
}

/** True if the user asked for "Something new": then nothing from their watchlist, even in a swap. */
export const wantsNew = (s: SessionState) =>
  s.answers.some((a) => a.key === "watchlist" && a.label === BY_KEY.watchlist.options[1].label);

/**
 * Next-best replacement for one pick, from what's left of the narrowed pool (then the full pool). With `noWatchlist`
 * (the user asked for something new) watchlist films are never offered, including from the full-pool fallback.
 */
export function swapPick(
  picks: Pick[],
  index: number,
  narrowed: PoolFilm[],
  full: PoolFilm[],
  shown: Set<number>,
  noWatchlist = false,
  noMainstream = false,
  maxAnimated = Infinity,
): Pick | null {
  const cur = picks[index];
  // the other picks already use up the animation cap: the replacement has to be live action
  const noAnimated = picks.filter((q, j) => j !== index && isAnimated(q)).length >= maxAnimated;
  for (const source of [narrowed, full]) {
    const c = source
      .filter((p) => !shown.has(p.id) && !picks.some((q) => q.id === p.id) && !(noWatchlist && p.onWatchlist) && !(noMainstream && p.mainstream) && !(noAnimated && isAnimated(p)))
      .sort((a, b) => b.baseScore - a.baseScore)
      .find((p) => (cur.slot === "from your watchlist" ? p.onWatchlist : p.tier === cur.slot || p.onWatchlist));
    if (c) return { ...c, slot: c.onWatchlist ? "from your watchlist" : cur.slot, borrowedFrom: null };
  }
  return null;
}

/**
 * Share "because you loved" films out across the picks on screen: each pick shows up to 3 of its candidates,
 * using only ones no earlier pick is already citing. A pick whose only matches are taken shows none (its copy
 * leans on the premise and cast instead): repeating one favorite across picks reads as lazy.
 */
export function spreadBecause<T extends PoolFilm>(picks: T[], perPick = 3): T[] {
  const used = new Set<string>();
  return picks.map((p) => {
    const chosen = p.because.filter((b) => !used.has(b.title)).slice(0, perPick);
    chosen.forEach((b) => used.add(b.title));
    return { ...p, because: chosen };
  });
}
