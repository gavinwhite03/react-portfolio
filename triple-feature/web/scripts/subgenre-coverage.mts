/** Dev check: films behind every mood and sub-genre option in the pool (all / new discoveries), with examples. */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { loadEngineData } from "../lib/engine/data";
import { MOODS } from "../lib/engine/moods";
import { buildPool } from "../lib/engine/pool";
import { filmsFromExport, readExportFiles } from "../lib/letterboxd/parseExport";
const dir = "../analysis/data/letterboxd";
const inputs = readdirSync(dir).filter((f) => f.endsWith(".zip")).map((f) => new File([readFileSync(path.join(dir, f))], f));
const { pool } = buildPool(await loadEngineData(), filmsFromExport(await readExportFiles(inputs)));
console.log("pool:", pool.length);
for (const m of MOODS) {
  const inMood = pool.filter((p) => m.rule(p));
  console.log(`\n${m.label}: ${inMood.length} (${inMood.filter((p) => !p.onWatchlist).length} new)`);
  for (const s of m.subs) {
    const f = inMood.filter((p) => s.rule(p));
    console.log(`  ${s.label.padEnd(22)} ${String(f.length).padStart(3)} (${f.filter((p) => !p.onWatchlist).length} new)  ${f.slice(0, 4).map((p) => p.title).join(", ")}`);
  }
}
