/** Dev check: run the TS engine on a local Letterboxd export and compare with the Python pool. */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { loadEngineData } from "../lib/engine/data";
import { buildPool } from "../lib/engine/pool";
import { filmsFromExport, readExportFiles } from "../lib/letterboxd/parseExport";

const dir = process.argv[2] ?? "../analysis/data/letterboxd";
const files = readdirSync(dir).filter((f) => f.endsWith(".zip") || f.endsWith(".csv"));
const inputs = files.map((f) => new File([readFileSync(path.join(dir, f))], f));
const t0 = Date.now();
const d = await loadEngineData();
const t1 = Date.now();
const films = filmsFromExport(await readExportFiles(inputs));
const { pool, stats } = buildPool(d, films);
const t2 = Date.now();
console.log(`load ${t1 - t0} ms, pool ${t2 - t1} ms, ${films.length} films, pool ${pool.length}`);
console.log(stats);
console.log(JSON.stringify(pool.map((p) => [p.id, p.title, p.onWatchlist ? "W" : p.tier, +p.predicted.toFixed(2), p.shelf])));
