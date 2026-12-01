import { claudeConfigured, type CopyRequest, writeCopy } from "@/lib/copy/claude";

/**
 * POST /api/copy → Claude-written recap insights and "why you'll like it" text.
 * Stateless; the request carries only the computed facts. 204 means "keep the template copy".
 * Per-IP rate limit keeps costs bounded (SPEC §6).
 */
const WINDOW_MS = 60 * 60e3;
const MAX_PER_WINDOW = 30;
const hits = new Map<string, number[]>();

function limited(ip: string) {
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) hits.delete(hits.keys().next().value!);
  return recent.length > MAX_PER_WINDOW;
}

const str = (v: unknown, max: number) => String(v ?? "").slice(0, max);
const strs = (v: unknown, n: number, max = 120) => (Array.isArray(v) ? v.slice(0, n).map((x) => str(x, max)) : []);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

export async function POST(request: Request) {
  if (!claudeConfigured()) return new Response(null, { status: 204 });
  const ip = (request.headers.get("x-forwarded-for") ?? "local").split(",")[0].trim();
  if (limited(ip)) return new Response(null, { status: 204 });

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON." }, { status: 400 });
  }
  // Rebuild the request from known fields only (bounded sizes; nothing else reaches the prompt)
  const req: CopyRequest = {
    insights: (Array.isArray(body.insights) ? body.insights : []).slice(0, 6).map((x: Record<string, unknown>) => ({
      kind: str(x.kind, 30),
      kicker: str(x.kicker, 60),
      big: str(x.big, 60),
      line: str(x.line, 300),
    })),
    picks: (Array.isArray(body.picks) ? body.picks : []).slice(0, 3).map((p: Record<string, unknown>) => ({
      id: num(p.id),
      title: str(p.title, 200),
      year: num(p.year),
      genres: strs(p.genres, 5, 40),
      directors: strs(p.directors, 2),
      cast: strs(p.cast, 5),
      tagline: str(p.tagline, 200),
      overview: str(p.overview, 1000),
      slot: str(p.slot, 30),
      publicRating: num(p.publicRating),
      because: (Array.isArray(p.because) ? p.because : []).slice(0, 3).map((b: Record<string, unknown>) => ({ title: str(b.title, 200), rating: num(b.rating) })),
      favActors: (Array.isArray(p.favActors) ? p.favActors : []).slice(0, 2).map((a: Record<string, unknown>) => ({
        name: str(a.name, 100),
        films: num(a.films),
        avg: num(a.avg),
        best: str(a.best, 200),
      })),
      pair:
        p.pair && typeof p.pair === "object"
          ? (() => {
              const x = p.pair as Record<string, unknown>;
              return { a: str(x.a, 100), b: str(x.b, 100), films: strs(x.films, 3, 200), avg: num(x.avg) };
            })()
          : null,
    })),
    profile: (() => {
      const x = (body.profile ?? {}) as Record<string, unknown>;
      return { rated: num(x.rated), avgRating: typeof x.avgRating === "number" ? x.avgRating : null };
    })(),
    answers: (Array.isArray(body.answers) ? body.answers : []).slice(0, 8).map((a: Record<string, unknown>) => ({
      question: str(a.question, 120),
      answer: str(a.answer, 60),
    })),
  };
  if (!req.insights.length && !req.picks.length) return new Response(null, { status: 204 });

  const copy = await writeCopy(req);
  return copy ? Response.json(copy) : new Response(null, { status: 204 });
}
