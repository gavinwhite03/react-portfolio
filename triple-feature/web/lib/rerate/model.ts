/**
 * Rerate: rerate a whole Letterboxd history quickly, then export a Letterboxd import CSV that changes film ratings only.
 *
 * Flow: filters (which films to rerate) → benchmarks (one "bar" film per rating, the film that just earns it) → quick
 * pass (down / keep / up per film; an unsure film is placed against the bars on the spot) → edge check (per tier, tap
 * the films that deserve half a star more or less) → review. Bar films are the fixed reference, so they're skipped.
 * The tier board and head-to-head ranking are optional tools on the side.
 *
 * The export has no WatchedDate column on purpose: an undated row sets the film's rating and leaves the diary alone
 * (a dated row would update or add a diary entry). Films are matched by their boxd.it link, so matching is exact.
 */
import Papa from "papaparse";
import { readExportFiles } from "../letterboxd/parseExport";

/** Letterboxd's half-star scale, best first. */
export const LEVELS = [5, 4.5, 4, 3.5, 3, 2.5, 2, 1.5, 1, 0.5] as const;

export type RFilm = {
  uri: string; // boxd.it film link, the identity used for import
  name: string;
  year: number | null;
  old: number | null; // rating in the export
  ratedOn: string | null; // ISO date the rating was last set
  diary: number; // diary entries for this film (they keep their own ratings)
};

/** Which films get rerated. Films outside it keep their rating unless you move them on the tier board. */
export type Scope = {
  before: string | null; // only films rated before this ISO date
  levels: (number | null)[]; // only films whose current rating is one of these (null = unrated)
};

/** Binary-insertion state for one tier: `sorted` is ranked best first, `pending` films wait to be placed. */
export type TierSort = { sorted: string[]; pending: string[]; lo: number; hi: number };

/** Placing one film on the benchmark ladder: it rates at the highest level whose bar film it matches or beats. */
export type Ladder = { uri: string; probe: number; lo: number | null; hi: number | null };

export type Step = "setup" | "bars" | "quick" | "edges" | "review" | "board" | "finetune";

export type Session = {
  v: 2;
  source: string; // export file name
  films: RFilm[];
  tier: Record<string, number | null>; // uri -> current (new) rating, null = unrated
  scope: Scope;
  quick: { order: string[]; pos: number }; // the quick-pass queue
  edges: Record<string, { up?: boolean; down?: boolean }>; // edge questions answered, keyed by String(level)
  edgeMoved: Record<string, "up" | "down">; // films the edge check moved, and which way
  bars: Record<string, string>; // String(level) -> uri of the film that just earns that rating
  unsure: string[]; // films waiting for a benchmark check
  ladder: Ladder | null; // the benchmark check in progress
  sort: Record<string, TierSort>; // head-to-head ranking, keyed by String(level)
  step: Step;
};

const lvl = (l: number | null) => String(l);
export const clamp = (r: number) => Math.min(5, Math.max(0.5, Math.round(r * 2) / 2));

// ---------------------------------------------------------------- import

export async function sessionFromFiles(files: File[]): Promise<Session> {
  const csv = await readExportFiles(files);
  if (!csv["watched.csv"] && !csv["ratings.csv"]) throw new Error("No watched.csv or ratings.csv found. Is this a Letterboxd export?");
  const films = new Map<string, RFilm>();
  const add = (r: Record<string, string>) => {
    const uri = String(r["Letterboxd URI"] ?? "").trim();
    if (!uri || !r.Name) return null;
    let f = films.get(uri);
    if (!f) {
      const year = Number.parseInt(r.Year, 10);
      f = { uri, name: String(r.Name).trim(), year: Number.isFinite(year) ? year : null, old: null, ratedOn: null, diary: 0 };
      films.set(uri, f);
    }
    return f;
  };
  for (const r of csv["watched.csv"] ?? []) add(r);
  for (const r of csv["ratings.csv"] ?? []) {
    const f = add(r);
    const rating = Number.parseFloat(r.Rating);
    if (f && Number.isFinite(rating)) {
      f.old = rating;
      f.ratedOn = /^\d{4}-\d{2}-\d{2}$/.test(r.Date ?? "") ? r.Date : null;
    }
  }
  // Diary rows link to the entry, not the film, so they're matched by title and year.
  const byTitle = new Map<string, RFilm>();
  for (const f of films.values()) byTitle.set(`${f.name}|${f.year ?? ""}`, f);
  for (const r of csv["diary.csv"] ?? []) {
    const f = byTitle.get(`${String(r.Name ?? "").trim()}|${Number.parseInt(r.Year, 10) || ""}`);
    if (f) f.diary += 1;
  }
  if (!films.size) throw new Error("The export has no watched films.");
  const list = [...films.values()].sort((a, b) => (b.old ?? 0) - (a.old ?? 0) || a.name.localeCompare(b.name));
  const tier: Session["tier"] = {};
  for (const f of list) tier[f.uri] = f.old;
  const name = files.find((f) => f.name.endsWith(".zip"))?.name ?? files[0]?.name ?? "export";
  const s: Session = {
    v: 2,
    source: name,
    films: list,
    tier,
    scope: { before: null, levels: [...LEVELS, null] },
    quick: { order: [], pos: 0 },
    edges: {},
    edgeMoved: {},
    bars: {},
    unsure: [],
    ladder: null,
    sort: {},
    step: "setup",
  };
  return { ...s, bars: defaultBars(s) };
}

// ---------------------------------------------------------------- scope

export function inScope(f: RFilm, scope: Scope): boolean {
  if (!scope.levels.includes(f.old)) return false;
  if (scope.before && f.old != null && (!f.ratedOn || f.ratedOn >= scope.before)) return false;
  return true;
}

export function scoped(s: Session): RFilm[] {
  return s.films.filter((f) => inScope(f, s.scope));
}

/** Bar films, which stay put as the reference for everything else. */
export function barSet(s: Session): Set<string> {
  return new Set(Object.values(s.bars));
}

/** Starts (or restarts) the quick pass on the films in scope, bar films aside: best tier first, oldest rating first. */
export function startQuick(s: Session, scope: Scope): Session {
  const next = { ...s, scope };
  const bars = barSet(next);
  const order = scoped(next)
    .filter((f) => !bars.has(f.uri))
    .sort((a, b) => (b.old ?? -1) - (a.old ?? -1) || (a.ratedOn ?? "").localeCompare(b.ratedOn ?? "") || a.name.localeCompare(b.name))
    .map((f) => f.uri);
  return { ...next, quick: { order, pos: 0 }, edges: {}, edgeMoved: {}, step: "quick" };
}

// ---------------------------------------------------------------- tiers

export function members(s: Session, level: number | null, onlyScope = false): string[] {
  return s.films.filter((f) => s.tier[f.uri] === level && (!onlyScope || inScope(f, s.scope))).map((f) => f.uri);
}

export function moveToTier(s: Session, uris: string[], level: number | null): Session {
  const tier = { ...s.tier };
  for (const u of uris) tier[u] = level;
  return { ...s, tier };
}

// ---------------------------------------------------------------- quick pass

/** Rates the current quick-pass film and moves on. `rating` is the new rating (null keeps an unrated film unrated). */
export function quickRate(s: Session, rating: number | null): Session {
  const uri = s.quick.order[s.quick.pos];
  if (!uri) return s;
  return { ...moveToTier(s, [uri], rating == null ? null : clamp(rating)), quick: { ...s.quick, pos: s.quick.pos + 1 } };
}

/** Moves on and places the current film against the bar films (straight away, if any bars are picked). */
export function quickUnsure(s: Session): Session {
  const uri = s.quick.order[s.quick.pos];
  if (!uri) return s;
  return nextLadder({ ...queueUnsure(s, [uri]), quick: { ...s.quick, pos: s.quick.pos + 1 } });
}

// ---------------------------------------------------------------- edge check

/** The edge questions still open, top tier first: "up" = which deserve half a star more, "down" = less. */
export function edgeQuestions(s: Session): { level: number; dir: "up" | "down" }[] {
  const out: { level: number; dir: "up" | "down" }[] = [];
  for (const level of LEVELS) {
    if (!members(s, level, true).length) continue;
    const done = s.edges[lvl(level)] ?? {};
    if (level < 5 && !done.up && edgeCandidates(s, level, "up").length) out.push({ level, dir: "up" });
    if (level > 0.5 && !done.down && edgeCandidates(s, level, "down").length) out.push({ level, dir: "down" });
  }
  return out;
}

/** Films to show for an edge question. A film the edge check just moved isn't offered straight back. */
export function edgeCandidates(s: Session, level: number, dir: "up" | "down"): string[] {
  const bars = barSet(s);
  return members(s, level, true).filter((u) => !bars.has(u) && s.edgeMoved?.[u] !== (dir === "up" ? "down" : "up"));
}

export function answerEdge(s: Session, level: number, dir: "up" | "down", uris: string[]): Session {
  const moved = moveToTier(s, uris, clamp(level + (dir === "up" ? 0.5 : -0.5)));
  const edgeMoved = { ...s.edgeMoved };
  for (const u of uris) edgeMoved[u] = dir;
  return { ...moved, edgeMoved, edges: { ...s.edges, [lvl(level)]: { ...s.edges[lvl(level)], [dir]: true } } };
}

// ---------------------------------------------------------------- benchmarks

/** Levels that can have a bar film (0.5 is the floor, so it needs none). */
export const BAR_LEVELS = LEVELS.filter((l) => l > 0.5);

/** A first guess at each rating's bar film: a film still at that rating, preferring ones you've logged. */
export function defaultBars(s: Session): Record<string, string> {
  const bars: Record<string, string> = {};
  const unsure = new Set([...s.unsure, ...(s.ladder ? [s.ladder.uri] : [])]);
  for (const level of BAR_LEVELS) {
    const films = s.films.filter((f) => s.tier[f.uri] === level && !unsure.has(f.uri));
    if (!films.length) continue;
    const pick = [...films].sort((a, b) => b.diary - a.diary || a.name.localeCompare(b.name))[Math.floor(Math.min(films.length - 1, films.length / 2))];
    bars[lvl(level)] = pick.uri;
  }
  return bars;
}

/** Replaces any bar film that's no longer at its rating (or missing) with a fresh pick from that rating. */
export function refreshBars(s: Session): Session {
  const fresh = defaultBars(s);
  const bars: Record<string, string> = {};
  for (const level of BAR_LEVELS) {
    const cur = s.bars[lvl(level)];
    const waiting = cur && (s.unsure.includes(cur) || s.ladder?.uri === cur);
    const pick = cur && s.tier[cur] === level && !waiting ? cur : fresh[lvl(level)];
    if (pick) bars[lvl(level)] = pick;
  }
  return { ...s, bars };
}

export function setBar(s: Session, level: number, uri: string | null): Session {
  const bars = { ...s.bars };
  if (uri) bars[lvl(level)] = uri;
  else delete bars[lvl(level)];
  return { ...s, bars };
}

export function queueUnsure(s: Session, uris: string[]): Session {
  const unsure = [...s.unsure];
  for (const u of uris) if (!unsure.includes(u) && s.ladder?.uri !== u) unsure.push(u);
  return { ...s, unsure };
}

const barLevels = (s: Session) => BAR_LEVELS.filter((l) => s.bars[lvl(l)]);

/** Starts the next film's benchmark check (if none is running), probing the bar at or nearest its current rating. */
export function nextLadder(s: Session): Session {
  if (s.ladder || !s.unsure.length) return s;
  const [uri, ...rest] = s.unsure;
  const levels = barLevels(s);
  if (!levels.length) return s;
  const cur = s.tier[uri] ?? 3;
  const probe = levels.reduce((a, b) => (Math.abs(b - cur) < Math.abs(a - cur) ? b : a));
  return settleLadder({ ...s, unsure: rest, ladder: { uri, probe, lo: null, hi: null } }, null);
}

/** Answers "is it at least as good as this bar film?", then moves to the next bar or places the film. */
export function answerLadder(s: Session, atLeast: boolean): Session {
  const l = s.ladder;
  if (!l) return s;
  return settleLadder({ ...s, ladder: atLeast ? { ...l, lo: l.probe } : { ...l, hi: l.probe } }, atLeast);
}

/**
 * Picks the next bar to ask about, walking up after a "yes" and down after a "no", until the film sits between a bar
 * it matches (its rating) and one it doesn't. A film that is itself a bar matches it without asking.
 */
function settleLadder(s: Session, lastYes: boolean | null): Session {
  let l = s.ladder!;
  const levels = barLevels(s);
  for (;;) {
    if (lastYes !== null) {
      const { lo, hi } = l;
      const candidates = levels.filter((x) => (lo == null || x > lo) && (hi == null || x < hi));
      if (!candidates.length) return nextLadder({ ...moveToTier(s, [l.uri], lo ?? 0.5), ladder: null });
      l = { ...l, probe: lastYes ? Math.min(...candidates) : Math.max(...candidates) };
    }
    if (s.bars[lvl(l.probe)] !== l.uri) return { ...s, ladder: l };
    l = { ...l, lo: l.probe };
    lastYes = true;
  }
}

/** The film being placed and the bar film it's compared with. */
export function ladderQuestion(s: Session): { film: string; bar: string; level: number } | null {
  const l = s.ladder;
  if (!l) return null;
  const bar = s.bars[lvl(l.probe)];
  return bar ? { film: l.uri, bar, level: l.probe } : null;
}

// ---------------------------------------------------------------- head-to-head ranking (optional fine-tune)

/** Brings each tier's sort state in line with its current members, keeping any order already decided. */
export function reconcile(s: Session): Session {
  const sort: Session["sort"] = {};
  for (const level of LEVELS) {
    const now = new Set(members(s, level));
    const prev = s.sort[lvl(level)];
    const sorted = (prev?.sorted ?? []).filter((u) => now.has(u));
    const placed = new Set(sorted);
    const pending = [...(prev?.pending ?? []).filter((u) => now.has(u) && !placed.has(u))];
    for (const u of now) if (!placed.has(u) && !pending.includes(u)) pending.push(u);
    sort[lvl(level)] = settle({ sorted, pending, lo: 0, hi: sorted.length });
  }
  return { ...s, sort };
}

function settle(t: TierSort): TierSort {
  let { sorted, pending, lo, hi } = t;
  while (pending.length && lo >= hi) {
    sorted = [...sorted.slice(0, lo), pending[0], ...sorted.slice(lo)];
    pending = pending.slice(1);
    lo = 0;
    hi = sorted.length;
  }
  return { sorted, pending, lo, hi };
}

export function question(t: TierSort | undefined): { a: string; b: string } | null {
  if (!t || !t.pending.length) return null;
  return { a: t.pending[0], b: t.sorted[Math.floor((t.lo + t.hi) / 2)] };
}

/** `pick`: "a" = the new film is better, "b" = the ranked film is better, "tie" = place it right after. */
export function answer(t: TierSort, pick: "a" | "b" | "tie"): TierSort {
  const mid = Math.floor((t.lo + t.hi) / 2);
  if (pick === "a") return settle({ ...t, hi: mid });
  if (pick === "b") return settle({ ...t, lo: mid + 1 });
  return settle({ ...t, lo: mid + 1, hi: mid + 1 });
}

export function questionsLeft(t: TierSort | undefined): number {
  if (!t || !t.pending.length) return 0;
  let n = Math.ceil(Math.log2(t.hi - t.lo + 1));
  for (let i = 1, size = t.sorted.length + 1; i < t.pending.length; i++, size++) n += Math.ceil(Math.log2(size + 1));
  return n;
}

export function tierOrder(s: Session, level: number): string[] {
  const t = s.sort[lvl(level)];
  const now = members(s, level);
  if (!t) return now;
  const set = new Set(now);
  const order = [...t.sorted, ...t.pending].filter((u) => set.has(u));
  for (const u of now) if (!order.includes(u)) order.push(u);
  return order;
}

/** Moves a ranked tier's best film up half a star (it joins the bottom of the tier above) or its worst film down. */
export function shiftEdge(s: Session, level: number, dir: "up" | "down"): Session {
  const t = s.sort[lvl(level)];
  if (!t?.sorted.length) return s;
  const uri = dir === "up" ? t.sorted[0] : t.sorted[t.sorted.length - 1];
  const to = clamp(level + (dir === "up" ? 0.5 : -0.5));
  if (to === level) return s;
  const moved = moveToTier(s, [uri], to);
  const sort = { ...s.sort, [lvl(level)]: { ...t, sorted: t.sorted.filter((u) => u !== uri), lo: 0, hi: t.sorted.length - 1 } };
  const dest = sort[lvl(to)];
  // A fully ranked neighbour keeps it ranked: the film lands at the edge it came from.
  if (dest && !dest.pending.length) sort[lvl(to)] = { ...dest, sorted: dir === "up" ? [...dest.sorted, uri] : [uri, ...dest.sorted], lo: 0, hi: dest.sorted.length + 1 };
  return reconcile({ ...moved, sort });
}

// ---------------------------------------------------------------- results

export type Change = { film: RFilm; from: number | null; to: number };

export function changes(s: Session): Change[] {
  const out: Change[] = [];
  for (const f of s.films) {
    const to = s.tier[f.uri];
    if (to != null && to !== f.old) out.push({ film: f, from: f.old, to });
  }
  return out;
}

/** Letterboxd import CSV: no WatchedDate, so only film ratings change and the diary stays as it is. */
export function importCsv(list: Change[]): string {
  return Papa.unparse({
    fields: ["LetterboxdURI", "Title", "Year", "Rating"],
    data: list.map((c) => [c.film.uri, c.film.name, c.film.year ?? "", c.to]),
  });
}

/** Three changed films for a trial import, preferring ones with diary entries so you can check those stayed put. */
export function testBatch(list: Change[]): Change[] {
  const withDiary = list.filter((c) => c.film.diary > 0);
  return [...withDiary, ...list.filter((c) => c.film.diary === 0)].slice(0, 3);
}

// ---------------------------------------------------------------- storage

const KEY = "rerate:v2";

export function loadSession(): Session | null {
  try {
    localStorage.removeItem("rerate:v1");
    const raw = localStorage.getItem(KEY);
    const s = raw ? (JSON.parse(raw) as Session) : null;
    return s?.v === 2 && Array.isArray(s.films) ? s : null;
  } catch {
    return null;
  }
}

export function saveSession(s: Session | null) {
  try {
    if (s) localStorage.setItem(KEY, JSON.stringify(s));
    else localStorage.removeItem(KEY);
  } catch {
    /* storage unavailable: the session just won't survive a reload */
  }
}

export function stars(r: number | null): string {
  if (r == null) return "unrated";
  return "★".repeat(Math.floor(r)) + (r % 1 ? "½" : "");
}

export const fmt = (r: number | null) => (r == null ? "–" : r.toFixed(1).replace(".0", ""));
