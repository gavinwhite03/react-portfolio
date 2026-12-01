/** Parses a Letterboxd RSS feed (port of analysis/letterboxd.py load_rss). Feed items carry the TMDB id. */
import type { UserFilm } from "../engine/types";

const decode = (s: string) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .trim();

const tag = (item: string, name: string) => {
  const m = item.match(new RegExp(`<${name}>([\s\S]*?)</${name}>`));
  return m ? decode(m[1]) : null;
};

export function filmsFromRss(xml: string): UserFilm[] {
  const films = new Map<string, UserFilm>();
  for (const [, item] of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const title = tag(item, "letterboxd:filmTitle");
    if (!title) continue; // lists and other non-diary entries
    const year = Number.parseInt(tag(item, "letterboxd:filmYear") ?? "", 10);
    const rating = Number.parseFloat(tag(item, "letterboxd:memberRating") ?? "");
    const tmdbId = Number.parseInt(tag(item, "tmdb:movieId") ?? "", 10);
    const watched = tag(item, "letterboxd:watchedDate");
    const key = Number.isFinite(tmdbId) ? String(tmdbId) : `${title}|${year}`;
    let f = films.get(key);
    if (!f) {
      f = {
        name: title,
        year: Number.isFinite(year) ? year : null,
        rating: null,
        liked: false,
        watched: true,
        rewatches: 0,
        watchlist: false,
        ratedOn: null,
        tmdbId: Number.isFinite(tmdbId) ? tmdbId : null,
      };
      films.set(key, f);
    }
    if (Number.isFinite(rating) && f.rating == null) {
      f.rating = rating; // feed is newest first: keep the latest rating
      f.ratedOn = watched;
    }
    if ((tag(item, "letterboxd:memberLike") ?? "").toLowerCase() === "yes") f.liked = true;
    if ((tag(item, "letterboxd:rewatch") ?? "").toLowerCase() === "yes") f.rewatches += 1;
  }
  return [...films.values()];
}
