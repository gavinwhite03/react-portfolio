import { loadEngineData } from "@/lib/engine/data";
import { buildPool } from "@/lib/engine/pool";
import type { UserFilm } from "@/lib/engine/types";

const MAX_FILMS = 20000;

/** POST { films: UserFilm[] } → { pool, stats }. Stateless: nothing about the user is stored. */
export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON." }, { status: 400 });
  }
  const films = (body as { films?: unknown })?.films;
  if (!Array.isArray(films) || films.length === 0 || films.length > MAX_FILMS) {
    return Response.json({ error: "Expected a non-empty list of films." }, { status: 400 });
  }
  const clean: UserFilm[] = films.map((f) => {
    const x = (f ?? {}) as Record<string, unknown>;
    const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
    const rating = num(x.rating);
    return {
      name: String(x.name ?? "").slice(0, 300),
      year: num(x.year),
      rating: rating != null && rating >= 0.5 && rating <= 5 ? rating : null,
      liked: x.liked === true,
      watched: x.watched === true,
      rewatches: num(x.rewatches) ?? 0,
      watchlist: x.watchlist === true,
      ratedOn: typeof x.ratedOn === "string" ? x.ratedOn.slice(0, 32) : null,
      tmdbId: num(x.tmdbId),
    };
  });
  try {
    const data = await loadEngineData();
    return Response.json(buildPool(data, clean));
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Something went wrong.";
    const status = msg.startsWith("Need at least") ? 422 : 500;
    if (status === 500) console.error(e);
    return Response.json({ error: status === 500 ? "Something went wrong building recommendations." : msg }, { status });
  }
}
