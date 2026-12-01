/** Dev check: fetch cast photos + reviews for a few TMDB ids (reads TMDB_API_KEY from .env.local). */
import { readFileSync } from "node:fs";
for (const line of readFileSync(".env.local", "utf-8").split(/\r?\n/)) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m) process.env[m[1]] = m[2].trim();
}
const { filmExtras } = await import("../lib/tmdb/film");
for (const id of (process.argv.slice(2).length ? process.argv.slice(2) : ["411088", "193756", "122906", "617653"]).map(Number)) {
  const x = await filmExtras(id, "US");
  console.log(id, x.cast.map((c) => `${c.name}${c.profile ? "" : " (no photo)"}`).join(", "));
  for (const r of x.reviews) console.log(`   ${r.rating}★ ${r.author}: ${r.excerpt.slice(0, 140)}`);
  if (!x.reviews.length) console.log("   (no qualifying reviews)");
}
