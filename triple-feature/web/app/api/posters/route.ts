import { loadEngineData } from "@/lib/engine/data";
import { matchFilms } from "@/lib/engine/pool";
import type { UserFilm } from "@/lib/engine/types";

const MAX_FILMS = 20000;

/** POST { films: [{ name, year }] } → { posters: (TMDB poster path | null)[] }, from the bundled catalog. Stateless. */
export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON." }, { status: 400 });
  }
  const films = (body as { films?: unknown })?.films;
  if (!Array.isArray(films) || films.length > MAX_FILMS) return Response.json({ error: "Expected a list of films." }, { status: 400 });
  const d = await loadEngineData();
  const asUser: UserFilm[] = films.map((f) => {
    const x = (f ?? {}) as Record<string, unknown>;
    const year = typeof x.year === "number" && Number.isFinite(x.year) ? x.year : null;
    return { name: String(x.name ?? "").slice(0, 300), year, rating: null, liked: false, watched: true, rewatches: 0, watchlist: false, ratedOn: null };
  });
  const posters = matchFilms(d, asUser).map((m) => {
    if (m.tmdb == null) return null;
    const fi = d.filmIndex.get(m.tmdb);
    const row = fi == null ? -1 : d.films.cf[fi];
    return row >= 0 ? (d.cf.poster[row] ?? null) : null;
  });
  return Response.json({ posters });
}
