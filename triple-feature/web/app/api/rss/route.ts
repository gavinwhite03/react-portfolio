import { filmsFromRss } from "@/lib/letterboxd/rss";

/** GET ?user=<letterboxd username or profile URL> → { films }. Reads the public RSS feed; nothing is stored. */
export async function GET(request: Request) {
  const raw = new URL(request.url).searchParams.get("user") ?? "";
  const user = raw.trim().replace(/\/+$/, "").split("/").pop() ?? "";
  if (!/^[A-Za-z0-9_]{1,40}$/.test(user)) {
    return Response.json({ error: "That doesn't look like a Letterboxd username." }, { status: 400 });
  }
  const res = await fetch(`https://letterboxd.com/${user}/rss/`, {
    headers: { "User-Agent": "movie-suggestions/0.1" },
    redirect: "follow",
    signal: AbortSignal.timeout(10000),
  }).catch(() => null);
  if (!res || res.status === 404) return Response.json({ error: "Couldn't find that Letterboxd profile. Check the username, and make sure the profile is public." }, { status: 404 });
  if (!res.ok) return Response.json({ error: "Letterboxd didn't respond. Try again in a moment." }, { status: 502 });
  const films = filmsFromRss(await res.text());
  if (!films.length) return Response.json({ error: "No public diary entries on that profile. It may be private: use the export instead." }, { status: 422 });
  return Response.json({ films });
}
