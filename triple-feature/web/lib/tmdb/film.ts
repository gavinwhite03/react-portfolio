/**
 * Per-film extras fetched live from TMDB (public data): top-billed cast with profile photos, and a couple of
 * positive, spoiler-free reviews, and the streaming / rental services that carry it. Cached in memory per server instance; nothing about the user is involved.
 */
export type CastMember = { name: string; character: string; profile: string };
export type Review = { author: string; rating: number; excerpt: string; url: string };
export type Provider = { name: string; logo: string };
/** Where a film can be watched in one country (TMDB's data comes from JustWatch). `link` is TMDB's watch page (empty if none). */
export type WatchOptions = { region: string; link: string; stream: Provider[]; rentOrBuy: Provider[] };
export type FilmExtras = { cast: CastMember[]; reviews: Review[]; watch: WatchOptions };
type Loaded = Omit<FilmExtras, "watch"> & { watchByRegion: Record<string, TmdbRegion> };

const TTL_MS = 24 * 3600e3;
const cache = new Map<number, { at: number; value: Promise<Loaded> }>();

function tmdbUrl(path: string, params: Record<string, string> = {}) {
  const key = process.env.TMDB_API_KEY ?? "";
  const u = new URL(`https://api.themoviedb.org/3${path}`);
  // v3 keys are 32 hex chars and go in the query; anything else is a v4 read token (sent as a header)
  if (/^[0-9a-f]{32}$/i.test(key)) u.searchParams.set("api_key", key);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  const headers: Record<string, string> = /^[0-9a-f]{32}$/i.test(key) ? {} : { Authorization: `Bearer ${key}` };
  return { url: u.toString(), headers };
}

async function tmdb<T>(path: string, params?: Record<string, string>): Promise<T> {
  const { url, headers } = tmdbUrl(path, params);
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`TMDB ${res.status}`);
  return res.json() as Promise<T>;
}

/** Reviews that say "spoiler", or describe the ending/twist, are skipped; only the opening is quoted. */
const SPOILERY = /spoil|the ending|ending is|twist|dies at|in the end,|final scene|plot reveal|\bdeath of\b/i;
/** Self-promotion ("full analysis at mysite.com") isn't a review. */
const PROMO = /https?:|www\.|\.(com|net|org|blog)\b|subscribe|my channel|my blog/i;

function excerpt(text: string, max = 320): string {
  const clean = text
    .replace(/<[^>]+>/g, " ")
    .replace(/[*_#>`]+/g, "")
    .replace(/\[(.*?)\]\(.*?\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  return end > 120 ? cut.slice(0, end + 1) : `${cut.slice(0, cut.lastIndexOf(" "))}…`;
}

type TmdbCredits = { cast: { name: string; character: string; profile_path: string | null; order: number }[] };
type TmdbReviews = {
  results: { author: string; content: string; url: string; author_details: { rating: number | null; username: string } }[];
};

type TmdbProvider = { provider_name: string; logo_path: string; display_priority: number };
type TmdbRegion = { link: string; flatrate?: TmdbProvider[]; free?: TmdbProvider[]; ads?: TmdbProvider[]; rent?: TmdbProvider[]; buy?: TmdbProvider[] };

async function load(id: number): Promise<Loaded> {
  const [credits, providers, ...reviewPages] = await Promise.all([
    tmdb<TmdbCredits>(`/movie/${id}/credits`),
    tmdb<{ results: Record<string, TmdbRegion> }>(`/movie/${id}/watch/providers`).catch(() => ({ results: {} })),
    tmdb<TmdbReviews>(`/movie/${id}/reviews`, { page: "1" }),
    tmdb<TmdbReviews>(`/movie/${id}/reviews`, { page: "2" }).catch(() => ({ results: [] })),
  ]);
  const cast = credits.cast
    .sort((a, b) => a.order - b.order)
    .slice(0, 5)
    .map((c) => ({ name: c.name, character: c.character, profile: c.profile_path ?? "" }));
  const reviews = reviewPages
    .flatMap((p) => p.results)
    // 4 to 5 stars = 8 to 10 on TMDB's 10-point scale
    .filter((r) => r.author_details.rating != null && r.author_details.rating >= 8 && !SPOILERY.test(r.content) && !PROMO.test(r.content))
    .map((r) => ({ author: r.author_details.username || r.author, rating: r.author_details.rating! / 2, excerpt: excerpt(r.content), url: r.url }))
    .filter((r) => r.excerpt.length >= 60)
    .sort((a, b) => b.rating - a.rating || a.excerpt.length - b.excerpt.length)
    .slice(0, 2);
  return { cast, reviews, watchByRegion: providers.results };
}

/** "HBO Max Amazon Channel", "Netflix Kids", "Netflix Standard with Ads" are all just the base service to a viewer. */
const VARIANT = / (Amazon|Apple TV|Roku Premium) Channel$| (Basic|Standard|Premium|Essential)?( with Ads)?$| Free$/i;
const plainName = (n: string) => n.replace(VARIANT, "").replace(/ Plus$/, "+");
const toProviders = (...lists: (TmdbProvider[] | undefined)[]): Provider[] => {
  const kept: Provider[] = [];
  for (const p of lists.flatMap((l) => l ?? []).sort((a, b) => a.display_priority - b.display_priority)) {
    const name = plainName(p.provider_name);
    const same = kept.findIndex((k) => k.name === name || name.startsWith(`${k.name} `) || k.name.startsWith(`${name} `));
    if (same < 0) kept.push({ name, logo: p.logo_path });
    else if (name.length < kept[same].name.length) kept[same] = { name, logo: p.logo_path }; // keep the plain service
  }
  return kept.slice(0, 6);
};

function watchIn(all: Record<string, TmdbRegion>, region: string): WatchOptions {
  const r = all[region] ?? { link: "" };
  // Free and ad-supported count as streaming; a service you can stream on isn't repeated under rent/buy
  const stream = toProviders(r.flatrate, r.free, r.ads);
  const streamed = new Set(stream.map((p) => p.name));
  // Rent and buy lists are nearly always the same stores, so they're shown as one row
  return { region, link: r.link, stream, rentOrBuy: toProviders(r.rent, r.buy).filter((p) => !streamed.has(p.name)) };
}

/** Cast, reviews and where to watch in `region` (ISO 3166-1 country code). */
export async function filmExtras(id: number, region: string): Promise<FilmExtras> {
  const { watchByRegion, ...rest } = await loadCached(id);
  return { ...rest, watch: watchIn(watchByRegion, region) };
}

function loadCached(id: number): Promise<Loaded> {
  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const value = load(id).catch((e) => {
    cache.delete(id);
    throw e;
  });
  cache.set(id, { at: Date.now(), value });
  if (cache.size > 2000) cache.delete(cache.keys().next().value!);
  return value;
}
