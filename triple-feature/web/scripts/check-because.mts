/** Dev check: "because you loved" for a few films, using the full rated history. */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { loadEngineData } from "../lib/engine/data";
import { buildPool } from "../lib/engine/pool";
import { filmsFromExport, readExportFiles } from "../lib/letterboxd/parseExport";
const dir = "../analysis/data/letterboxd";
const inputs = readdirSync(dir).filter((f) => f.endsWith(".zip")).map((f) => new File([readFileSync(path.join(dir, f))], f));
const r = buildPool(await loadEngineData(), filmsFromExport(await readExportFiles(inputs)));
const empty = r.pool.filter((p) => p.because.length === 0).length;
console.log("pool films with no match:", empty, "of", r.pool.length);
for (const p of r.pool.filter((p) => /Lone Survivor|Togo|Dark Waters|Last Duel|Invisible Guest|Book of Life|Great Debaters/.test(p.title)))
  console.log(`${p.title} [${p.genres.join("/")}] <- ${p.because.map((b) => b.title).join(", ") || "(none)"}`);
