/** Dev check: print insights and per-film notes for a local export. */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { loadEngineData } from "../lib/engine/data";
import { buildPool } from "../lib/engine/pool";
import { filmsFromExport, readExportFiles } from "../lib/letterboxd/parseExport";

const dir = process.argv[2] ?? "../analysis/data/letterboxd";
const inputs = readdirSync(dir).filter((f) => f.endsWith(".zip")).map((f) => new File([readFileSync(path.join(dir, f))], f));
const d = await loadEngineData();
const t = Date.now();
const r = buildPool(d, filmsFromExport(await readExportFiles(inputs)));
console.log("ms", Date.now() - t, "insights", r.insights.length);
const byGroup = Object.groupBy(r.insights, (x) => x.group);
for (const [g, xs] of Object.entries(byGroup)) console.log(g, xs!.map((x) => `${x.kind}: ${x.big} | ${x.line}`).slice(0, 12));
for (const p of r.pool.filter((p) => p.pair || p.favActors.length).slice(0, 6).concat(r.pool.slice(0, 3)))
  console.log(p.title, "| because", p.because.map((b) => `${b.title} ${b.rating}`).join(", "), "| fav", p.favActors.map((a) => `${a.name} (${a.films}, ${a.avg})`).join("; "), "| pair", p.pair ? `${p.pair.a} & ${p.pair.b}: ${p.pair.films.join(", ")}` : "-", "| cast", p.cast.join(", "));
