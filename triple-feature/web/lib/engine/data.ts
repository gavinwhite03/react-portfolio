import { readFile } from "node:fs/promises";
import path from "node:path";
import { normTitle } from "../letterboxd/normalize";

/** Static engine data exported by analysis/export_app_data.py (public TMDB + MovieLens aggregates only). */
export type FilmsJson = {
  genres: string[];
  id: number[];
  title: string[];
  otitle: string[];
  year: number[];
  votes: number[];
  release: string[];
  bayes: number[];
  g: number[][];
  cf: number[];
  dir: number[][]; // indices into people
  cast: number[][]; // top-billed cast, indices into people
  people: string[];
  col: number[]; // TMDB collection (franchise) index, -1 if none
};

export type CfJson = {
  mu: number;
  user_reg: number;
  item_reg: number;
  k: number;
  s: number[];
  knn_use: number;
  knn_scale: number;
  knn_rows: number[];
  knn_cols: number[];
  min_ml_ratings: number;
  tmdb_quality_center: number;
  bayes_mean: number;
  tmdb: number[];
  bi: number[];
  n: number[];
  pz: number[];
  public: number[];
  runtime: (number | null)[];
  lang: (string | null)[];
  vote_avg: (number | null)[];
  directors: (string[] | null)[];
  poster: (string | null)[];
  backdrop: (string | null)[];
  overview: (string | null)[];
  microgenre: (string | null)[];
  depth: (number | null)[];
  tagline: (string | null)[];
  writers: (string[] | null)[];
  countries: (string[] | null)[];
  cert: (string | null)[];
};

export type EngineData = {
  films: FilmsJson;
  cf: CfJson;
  k: number;
  nItems: number;
  V: Float32Array; // items x k
  dirs: Float32Array; // items x k, unit rows of V * sqrt(s)
  sqrtS: Float64Array;
  knnSim: Uint8Array; // knn_rows x knn_cols, similarity / knn_scale
  knnRowOf: Int32Array; // CF row -> row in knnSim (-1 if none)
  knnColOf: Int32Array; // CF row -> column in knnSim (-1 if none)
  knnColMean: Float32Array; // each column's average similarity (how "similar to everything" a popular film is)
  filmIndex: Map<number, number>; // tmdb id -> row in films
  filmOfRow: Int32Array; // CF row -> row in films
  titleIndex: Map<string, [number, number][]>; // "title|year" -> [votes, tmdb id]
};

let cached: Promise<EngineData> | null = null;

export function loadEngineData(): Promise<EngineData> {
  cached ??= load().catch((e) => {
    cached = null;
    throw e;
  });
  return cached;
}

function f32(buf: Buffer) {
  return new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
}

async function load(): Promise<EngineData> {
  const dir = path.join(process.cwd(), "data");
  const [filmsRaw, cfRaw, vBuf, simBuf] = await Promise.all([
    readFile(path.join(dir, "films.json"), "utf-8"),
    readFile(path.join(dir, "cf.json"), "utf-8"),
    readFile(path.join(dir, "cf_V.bin")),
    readFile(path.join(dir, "knn_sim.bin")),
  ]);
  const films = JSON.parse(filmsRaw) as FilmsJson;
  const cf = JSON.parse(cfRaw) as CfJson;
  const k = cf.k;
  const nItems = cf.tmdb.length;
  const V = f32(vBuf);
  const sqrtS = Float64Array.from(cf.s, Math.sqrt);
  const dirs = new Float32Array(V.length);
  for (let i = 0; i < nItems; i++) {
    let norm = 0;
    for (let j = 0; j < k; j++) {
      const v = V[i * k + j] * sqrtS[j];
      dirs[i * k + j] = v;
      norm += v * v;
    }
    norm = Math.sqrt(norm) + 1e-9;
    for (let j = 0; j < k; j++) dirs[i * k + j] /= norm;
  }
  const knnSim = new Uint8Array(simBuf.buffer, simBuf.byteOffset, simBuf.byteLength);
  const knnRowOf = new Int32Array(nItems).fill(-1);
  const knnColOf = new Int32Array(nItems).fill(-1);
  cf.knn_rows.forEach((r, i) => (knnRowOf[r] = i));
  cf.knn_cols.forEach((c, i) => (knnColOf[c] = i));

  const filmIndex = new Map<number, number>();
  const titleIndex = new Map<string, [number, number][]>();
  for (let i = 0; i < films.id.length; i++) {
    filmIndex.set(films.id[i], i);
    if (!films.year[i]) continue;
    const titles = new Set([normTitle(films.title[i]), normTitle(films.otitle[i] || films.title[i])]);
    for (const t of titles) {
      const key = `${t}|${films.year[i]}`;
      const list = titleIndex.get(key);
      if (list) list.push([films.votes[i], films.id[i]]);
      else titleIndex.set(key, [[films.votes[i], films.id[i]]]);
    }
  }
  const nCols = cf.knn_cols.length;
  const knnColMean = new Float32Array(nCols);
  for (let r = 0; r < cf.knn_rows.length; r++) {
    const base = r * nCols;
    for (let c = 0; c < nCols; c++) knnColMean[c] += knnSim[base + c];
  }
  for (let c = 0; c < nCols; c++) knnColMean[c] /= cf.knn_rows.length;
  const filmOfRow = new Int32Array(nItems).fill(-1);
  films.cf.forEach((row, fi) => {
    if (row >= 0) filmOfRow[row] = fi;
  });
  return { films, cf, k, nItems, V, dirs, sqrtS, knnSim, knnRowOf, knnColOf, knnColMean, filmIndex, filmOfRow, titleIndex };
}
