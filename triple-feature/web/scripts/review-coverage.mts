/** Dev check: share of pool films with 0 / 1 / 2 qualifying TMDB reviews. */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
for (const line of readFileSync(".env.local", "utf-8").split(/\r?\n/)) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m) process.env[m[1]] = m[2].trim();
}
const { loadEngineData } = await import("../lib/engine/data");
const { buildPool } = await import("../lib/engine/pool");
const { filmsFromExport, readExportFiles } = await import("../lib/letterboxd/parseExport");
const { filmExtras } = await import("../lib/tmdb/film");
const dir = "../analysis/data/letterboxd";
const inputs = readdirSync(dir).filter((f) => f.endsWith(".zip")).map((f) => new File([readFileSync(path.join(dir, f))], f));
const r = buildPool(await loadEngineData(), filmsFromExport(await readExportFiles(inputs)));
const sample = r.pool.filter((_, i) => i % 5 === 0);
const counts = [0, 0, 0];
let photos = 0, castN = 0;
for (const p of sample) {
  const x = await filmExtras(p.id, "US").catch(() => ({ cast: [], reviews: [], watch: null }));
  counts[x.reviews.length]++;
  photos += x.cast.filter((c) => c.profile).length;
  castN += x.cast.length;
}
console.log(`sample ${sample.length} films: reviews 0/1/2 =`, counts.join("/"), `| cast photos ${photos}/${castN}`);
