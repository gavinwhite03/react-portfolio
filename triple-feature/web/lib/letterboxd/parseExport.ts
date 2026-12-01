/**
 * Parses a Letterboxd export (.zip, or the individual CSVs) in the browser. Port of analysis/letterboxd.py
 * load_export: one row per film keyed by (name, year).
 */
import JSZip from "jszip";
import Papa from "papaparse";
import type { UserFilm } from "../engine/types";

type Row = Record<string, string>;

function parseCsv(text: string): Row[] {
  return Papa.parse<Row>(text, { header: true, skipEmptyLines: true }).data;
}

/** Reads every CSV from the export; keys are paths like "ratings.csv" or "likes/films.csv". */
export async function readExportFiles(files: File[]): Promise<Record<string, Row[]>> {
  const out: Record<string, Row[]> = {};
  for (const file of files) {
    if (file.name.toLowerCase().endsWith(".zip")) {
      const zip = await JSZip.loadAsync(file);
      for (const [name, entry] of Object.entries(zip.files)) {
        if (entry.dir || !name.endsWith(".csv")) continue;
        const rel = name.replace(/^[^/]*letterboxd[^/]*\//i, ""); // some zips wrap everything in a folder
        if (rel.startsWith("deleted/") || rel.startsWith("orphaned/")) continue;
        out[rel] = parseCsv(await entry.async("string"));
      }
    } else if (file.name.toLowerCase().endsWith(".csv")) {
      // Loose CSVs: "films.csv" alone is ambiguous, but in a loose upload it can only be likes.
      const rel = (file.webkitRelativePath || file.name).split("/").slice(-2).join("/");
      const key = rel.endsWith("likes/films.csv") || file.name === "films.csv" ? "likes/films.csv" : file.name;
      out[key] = parseCsv(await file.text());
    }
  }
  return out;
}

export function filmsFromExport(files: Record<string, Row[]>): UserFilm[] {
  if (!files["watched.csv"] && !files["ratings.csv"]) {
    throw new Error("No watched.csv or ratings.csv found. Is this a Letterboxd export?");
  }
  const films = new Map<string, UserFilm>();
  const get = (r: Row) => {
    const name = String(r.Name ?? "").trim();
    const year = Number.parseInt(r.Year, 10);
    const key = `${name}|${Number.isFinite(year) ? year : ""}`;
    let f = films.get(key);
    if (!f) {
      f = { name, year: Number.isFinite(year) ? year : null, rating: null, liked: false, watched: false, rewatches: 0, watchlist: false, ratedOn: null };
      films.set(key, f);
    }
    return f;
  };
  for (const r of files["watched.csv"] ?? []) if (r.Name) get(r).watched = true;
  for (const r of files["ratings.csv"] ?? []) {
    if (!r.Name) continue;
    const f = get(r);
    const rating = Number.parseFloat(r.Rating);
    if (Number.isFinite(rating)) f.rating = rating;
    f.watched = true;
    f.ratedOn = r.Date || null;
  }
  for (const r of files["diary.csv"] ?? []) {
    if (!r.Name) continue;
    const f = get(r);
    f.watched = true;
    if (String(r.Rewatch ?? "").toLowerCase() === "yes") f.rewatches += 1;
  }
  for (const r of files["likes/films.csv"] ?? []) if (r.Name) get(r).liked = true;
  for (const r of files["watchlist.csv"] ?? []) if (r.Name) get(r).watchlist = true;
  // A watchlist entry for a film already watched is stale.
  for (const f of films.values()) if (f.watched) f.watchlist = false;
  return [...films.values()];
}
