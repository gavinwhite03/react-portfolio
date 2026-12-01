/**
 * What the user's own history says about people and films: favorite actors and directors, actor pairs, and
 * genre-aware recap insights. Everything is computed from the user's rated films that match the catalog.
 */
import { normTitle } from "../letterboxd/normalize";
import type { EngineData } from "./data";
import { mean, shuffle } from "./math";
import type { Insight, InsightGroup } from "./types";

export type RatedFilm = { fi: number; rating: number; rewatches: number };

/** Mood answers map to these genre groups (same genres as the mood question in questions.ts). */
export const GROUPS: Record<Exclude<InsightGroup, "all">, { genres: string[]; all?: string[]; noun: string }> = {
  laugh: { genres: ["Comedy"], noun: "comedies" },
  romcom: { genres: ["Comedy"], all: ["Comedy", "Romance"], noun: "rom-coms" },
  feel: { genres: ["Drama", "Romance"], noun: "dramas" },
  edge: { genres: ["Thriller", "Crime", "Mystery", "Horror"], noun: "thrillers" },
  adventure: { genres: ["Action", "Adventure", "Science Fiction", "Fantasy"], noun: "adventures" },
  animated: { genres: ["Animation"], noun: "animated films" },
  true: { genres: ["History", "War", "Documentary"], noun: "true stories" },
};

type Stat = { n: number; sum: number; films: RatedFilm[] };
const add = (m: Map<string, Stat>, key: string, f: RatedFilm) => {
  const s = m.get(key) ?? { n: 0, sum: 0, films: [] };
  s.n++;
  s.sum += f.rating;
  s.films.push(f);
  m.set(key, s);
};
const best = (s: Stat) => s.films.slice().sort((a, b) => b.rating - a.rating)[0];
const r1 = (x: number) => Math.round(x * 10) / 10;
const stars = (x: number) => `${Number.isInteger(x) ? x : x.toFixed(1)}★`;

export class Taste {
  readonly actors = new Map<string, Stat>();
  readonly pairs = new Map<string, Stat>();
  readonly userMean: number;

  constructor(
    private d: EngineData,
    readonly rated: RatedFilm[],
  ) {
    this.userMean = mean(rated.map((f) => f.rating));
    for (const f of rated) {
      const cast = d.films.cast[f.fi] ?? [];
      for (const a of cast) add(this.actors, String(a), f);
      for (let i = 0; i < cast.length; i++)
        for (let j = i + 1; j < cast.length; j++) add(this.pairs, pairKey(cast[i], cast[j]), f);
    }
  }

  private loved = (s: Stat) => s.n >= 2 && s.sum / s.n >= Math.max(this.userMean + 0.25, 3.5);
  /**
   * Distinct franchises among a stat's films. Two films count as the same franchise if they share a TMDB
   * collection OR their titles start with the same word (catches sequels TMDB doesn't group, e.g. "Kung Fu Panda 3"),
   * so we take the smaller of the two distinct counts.
   */
  private franchises = (s: Stat) => {
    const cols = new Set(s.films.map((f) => (this.d.films.col[f.fi] >= 0 ? `c${this.d.films.col[f.fi]}` : `f${f.fi}`)));
    const words = new Set(s.films.map((f) => normTitle(this.d.films.title[f.fi]).split(" ")[0]));
    return Math.min(cols.size, words.size);
  };
  title = (fi: number) => this.d.films.title[fi].replace(/\.+$/, "");
  /** Best-rated films first, one per franchise, so "together in X and Y" names two different films. */
  private showcase = (s: Stat, n: number) => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const f of s.films.slice().sort((x, y) => y.rating - x.rating)) {
      const col = this.d.films.col[f.fi];
      const keys = [normTitle(this.d.films.title[f.fi]).split(" ")[0], col >= 0 ? `c${col}` : ""].filter(Boolean);
      if (keys.some((k) => seen.has(k))) continue;
      keys.forEach((k) => seen.add(k));
      out.push(this.title(f.fi));
      if (out.length >= n) break;
    }
    return out;
  };

  /** Favorite actors among a film's cast, strongest first. */
  favoriteActors(cast: number[]) {
    return cast
      .map((a) => ({ a, s: this.actors.get(String(a)) }))
      .filter((x): x is { a: number; s: Stat } => !!x.s && this.loved(x.s))
      .sort((x, y) => y.s.n * (y.s.sum / y.s.n - this.userMean) - x.s.n * (x.s.sum / x.s.n - this.userMean))
      .map(({ a, s }) => ({ name: this.d.films.people[a], films: s.n, avg: r1(s.sum / s.n), best: this.title(best(s).fi) }));
  }

  /** The best-loved actor pair in a film's cast, if any. */
  bestPair(cast: number[]) {
    let top: { a: number; b: number; s: Stat } | null = null;
    for (let i = 0; i < cast.length; i++)
      for (let j = i + 1; j < cast.length; j++) {
        const s = this.pairs.get(pairKey(cast[i], cast[j]));
        if (!s || !this.loved(s) || this.franchises(s) < 2) continue;
        if (!top || s.n * s.sum > top.s.n * top.s.sum) top = { a: cast[i], b: cast[j], s };
      }
    if (!top) return null;
    const p = this.d.films.people;
    const films = this.showcase(top.s, 3);
    return { a: p[top.a], b: p[top.b], films, avg: r1(top.s.sum / top.s.n) };
  }

  // ---------------------------------------------------------------- recap insights

  /** Candidate insights for every genre group (plus "all"); the client picks a varied handful per session. */
  insights(seed: number): Insight[] {
    const out: Insight[] = [];
    const genres = this.d.films.genres;
    const inGroup = (f: RatedFilm, def: { genres: string[]; all?: string[] }) => {
      const gs = this.d.films.g[f.fi].map((g) => genres[g]);
      return gs.some((g) => def.genres.includes(g)) && (def.all ?? []).every((g) => gs.includes(g));
    };
    out.push(...this.groupInsights("all", this.rated, "films", seed));
    for (const [key, g] of Object.entries(GROUPS)) {
      const films = this.rated.filter((f) => inGroup(f, g));
      if (films.length >= 5) out.push(...this.groupInsights(key as InsightGroup, films, g.noun, seed));
    }
    // Rewatch champion (history-wide)
    const rw = this.rated.filter((f) => f.rewatches >= 1).sort((a, b) => b.rewatches - a.rewatches)[0];
    if (rw) out.push({ kind: "rewatch", group: "all", kicker: "Comfort film", big: `${rw.rewatches + 1}×`, line: `You keep going back to ${this.title(rw.fi)}.` });
    return out;
  }

  private publicRating(fi: number): number {
    const row = this.d.films.cf[fi];
    return row >= 0 ? this.d.cf.public[row] : this.d.films.bayes[fi] / 2;
  }

  private groupInsights(group: InsightGroup, films: RatedFilm[], noun: string, seed: number): Insight[] {
    const d = this.d;
    const out: Insight[] = [];
    const label = group === "all" ? "Your history" : `Your ${noun}`;
    const avg = mean(films.map((f) => f.rating));
    const diff = avg - this.userMean;

    // Volume
    out.push({
      kind: "volume",
      group,
      kicker: label,
      big: String(films.length),
      line:
        group === "all"
          ? `films rated, at ${avg.toFixed(2)}★ on average.`
          : `${noun} rated, at ${avg.toFixed(1)}★ on average: ${Math.abs(diff) < 0.1 ? "right at" : diff > 0 ? "above" : "below"} your ${this.userMean.toFixed(1)}★ overall.`,
    });

    // Directors and actors within the group
    const dirs = new Map<string, Stat>();
    const acts = new Map<string, Stat>();
    const pairs = new Map<string, Stat>();
    for (const f of films) {
      for (const p of d.films.dir[f.fi] ?? []) add(dirs, String(p), f);
      const cast = d.films.cast[f.fi] ?? [];
      for (const a of cast) add(acts, String(a), f);
      for (let i = 0; i < cast.length; i++) for (let j = i + 1; j < cast.length; j++) add(pairs, pairKey(cast[i], cast[j]), f);
    }
    const minN = group === "all" ? 3 : 2;
    const topBy = (m: Map<string, Stat>, n: number) =>
      [...m.entries()]
        .filter(([, s]) => s.n >= n && s.sum / s.n > this.userMean)
        .sort((a, b) => b[1].n * (b[1].sum / b[1].n - this.userMean + 0.5) - a[1].n * (a[1].sum / a[1].n - this.userMean + 0.5))
        .slice(0, 3);
    for (const [p, s] of topBy(dirs, minN))
      out.push({
        kind: "director",
        group,
        kicker: group === "all" ? "Most trusted director" : `Your ${noun} director`,
        big: d.films.people[+p],
        line: `${s.n} films rated, averaging ${stars(r1(s.sum / s.n))}, led by ${this.title(best(s).fi)}.`,
      });
    for (const [p, s] of topBy(acts, minN + 1))
      out.push({
        kind: "actor",
        group,
        kicker: group === "all" ? "Your actor" : `Your ${noun} actor`,
        big: d.films.people[+p],
        line: `In ${s.n} of the films you rated, at ${stars(r1(s.sum / s.n))} on average. Best: ${this.title(best(s).fi)}.`,
      });
    // Pairs: one per set of shared films (a franchise cast would otherwise fill this with the same 2 films)
    const seenSets = new Set<string>();
    const pairList = [...pairs.entries()].filter(([, s]) => {
      const key = s.films.map((f) => f.fi).sort().join(",");
      if (seenSets.has(key) || this.franchises(s) < 2) return false;
      seenSets.add(key);
      return true;
    });
    for (const [k, s] of topBy(new Map(pairList), 2)) {
      const [a, b] = k.split("|").map((x) => d.films.people[+x]);
      const names = this.showcase(s, 2);
      out.push({ kind: "pair", group, kicker: "Favorite duo", big: `${a} & ${b}`, line: `Together in ${names.join(" and ")}. You average ${stars(r1(s.sum / s.n))} when they share the screen.` });
    }

    // Contrarian both ways (only well-known films, so the crowd number means something)
    const known = films.filter((f) => {
      const row = d.films.cf[f.fi];
      return row >= 0 && d.cf.n[row] >= 500;
    });
    const gaps = known.map((f) => ({ f, gap: this.publicRating(f.fi) - f.rating }));
    for (const { f } of gaps.filter((x) => x.gap >= 1.0).sort((a, b) => b.gap - a.gap).slice(0, 4))
      out.push({
        kind: "contrarian",
        group,
        kicker: "Contrarian streak",
        big: stars(f.rating),
        line: `That's what you gave ${this.title(f.fi)} (${d.films.year[f.fi]}). The crowd gives it ${stars(r1(this.publicRating(f.fi)))}. Bold.`,
      });
    for (const { f } of gaps.filter((x) => x.gap <= -0.9).sort((a, b) => a.gap - b.gap).slice(0, 4))
      out.push({
        kind: "champion",
        group,
        kicker: "You saw something they didn't",
        big: stars(f.rating),
        line: `You gave ${this.title(f.fi)} (${d.films.year[f.fi]}) ${stars(f.rating)}. The crowd only gives it ${stars(r1(this.publicRating(f.fi)))}.`,
      });

    // Signature decade among the films loved in this group
    const loved = films.filter((f) => f.rating >= 4);
    if (loved.length >= 4) {
      const dec = new Map<number, number>();
      for (const f of loved) {
        const y = d.films.year[f.fi];
        if (y) dec.set(Math.floor(y / 10) * 10, (dec.get(Math.floor(y / 10) * 10) ?? 0) + 1);
      }
      const [decade, n] = [...dec.entries()].sort((a, b) => b[1] - a[1])[0];
      if (n / loved.length >= 0.3)
        out.push({ kind: "decade", group, kicker: "Signature decade", big: `${decade}s`, line: `${Math.round((n / loved.length) * 100)}% of the ${noun} you rated 4★ or more.` });
    }

    // Perfect scores
    const fives = shuffle(films.filter((f) => f.rating >= 5), seed);
    if (fives.length >= 2)
      out.push({ kind: "fives", group, kicker: group === "all" ? "Perfect scores" : `Perfect ${noun}`, big: String(fives.length), line: `5★ ${noun}, including ${fives.slice(0, 2).map((f) => this.title(f.fi)).join(" and ")}.` });
    return out;
  }
}

function pairKey(a: number, b: number) {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

/**
 * Pick a varied set of insights for this session: the genre group the session leaned toward first, at most one
 * per kind, randomized each time, topped up with history-wide ones.
 */
/** Stable identity for an insight, used to avoid showing the same one session after session. */
export const insightKey = (x: Insight) => `${x.kind}|${x.big}|${x.line}`;

export function pickInsights(all: Insight[], group: InsightGroup | null, count = 4, recent: Set<string> = new Set()): Insight[] {
  const rnd = Math.random;
  // Random order, but anything shown in the last few sessions goes to the back of the line
  const shuffled = (xs: Insight[]) =>
    xs
      .map((x) => [rnd() + (recent.has(insightKey(x)) ? 1 : 0), x] as const)
      .sort((a, b) => a[0] - b[0])
      .map(([, x]) => x);
  const out: Insight[] = [];
  const used = new Set<string>();
  const take = (xs: Insight[], max: number) => {
    for (const x of xs) {
      if (out.length >= max) break;
      if (used.has(x.kind)) continue;
      used.add(x.kind);
      out.push(x);
    }
  };
  if (group && group !== "all") {
    const g = all.filter((x) => x.group === group);
    take(g.filter((x) => x.kind === "volume"), 1); // lead with the genre's headline
    take(shuffled(g), Math.min(count, 3));
  }
  take(shuffled(all.filter((x) => x.group === "all")), count);
  return out;
}
