/** Dev check: how often each loved film is cited in "because you loved", and why. */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { loadEngineData } from "../lib/engine/data";
import { buildPool } from "../lib/engine/pool";
import { filmsFromExport, readExportFiles } from "../lib/letterboxd/parseExport";
const dir = "../analysis/data/letterboxd";
const inputs = readdirSync(dir).filter((f) => f.endsWith(".zip")).map((f) => new File([readFileSync(path.join(dir, f))], f));
const d = await loadEngineData();
const r = buildPool(d, filmsFromExport(await readExportFiles(inputs)));
const freq = new Map<string, number>();
for (const p of r.pool) for (const b of p.because) freq.set(b.title, (freq.get(b.title) ?? 0) + 1);
console.log([...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([t, n]) => `${t}: ${n}`).join("\n"));
console.log("--- films citing Horrible Bosses:");
console.log(r.pool.filter((p) => p.because.some((b) => b.title === "Horrible Bosses")).map((p) => `${p.title} [${p.genres.join("/")}]`).join("\n"));
// Horrible Bosses' MovieLens popularity and typical similarity
const fi = d.films.title.indexOf("Horrible Bosses"); const row = d.films.cf[fi]; const col = d.knnColOf[row];
const sims: number[] = []; for (let kr = 0; kr < d.cf.knn_rows.length; kr++) sims.push(d.knnSim[kr * d.cf.knn_cols.length + col]);
sims.sort((a, b) => a - b);
console.log("HB genres", d.films.g[fi].map((g) => d.films.genres[g]), "ML ratings", d.cf.n[row], "knn col", col, "median sim (scaled units)", sims[sims.length >> 1], "p90", sims[Math.floor(sims.length * 0.9)]);
