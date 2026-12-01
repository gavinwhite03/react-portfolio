import { filmExtras } from "@/lib/tmdb/film";

/**
 * GET /api/film/:id?region=GB → { cast, reviews, watch } for the film page (public TMDB data).
 * The country for "where to watch" is the visitor's IP country on Vercel, else the browser locale's (`region`), else US.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = Number.parseInt((await params).id, 10);
  if (!Number.isFinite(id) || id <= 0) return Response.json({ error: "Bad film id." }, { status: 400 });
  if (!process.env.TMDB_API_KEY) return Response.json({ error: "TMDB key not configured." }, { status: 503 });
  const asked = new URL(request.url).searchParams.get("region");
  const region = [request.headers.get("x-vercel-ip-country"), asked, "US"].find((r) => r && /^[A-Za-z]{2}$/.test(r))!.toUpperCase();
  try {
    return Response.json(await filmExtras(id, region), { headers: { "Cache-Control": "private, max-age=3600" } });
  } catch {
    return Response.json({ error: "Couldn't reach TMDB." }, { status: 502 });
  }
}
