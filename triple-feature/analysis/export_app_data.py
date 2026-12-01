"""Export the engine's static data for the web app (web/data/).

Everything here is public (TMDB catalog + MovieLens aggregates); nothing about any user.

  films.json      every catalog film (for matching Letterboxd rows + training features): id, title, original
                  title, year, votes, release date, Bayesian TMDB rating, genres, CF row (-1 if not in MovieLens)
  cf.json         MovieLens model constants + per-CF-item arrays (tmdb id, film bias, rating count, popularity z,
                  public rating) and candidate metadata (runtime, poster, microgenre depth, ...) for films with
                  enough MovieLens ratings to ever be recommended
  cf_V.bin        float32 [items x k] PureSVD item factors
  knn_sim.bin     uint8   [recommendable films x KNN_COLS most-rated films] item-item similarity (shrunk cosine
                  of MovieLens residuals, negatives clipped to 0, scaled by cf.json knn_scale). Rows = films with
                  200+ MovieLens ratings (anything that can be recommended or appear as a training target);
                  columns = the most-rated films (~92% of what a typical user has rated). Exact kNN vs. this
                  table: r = 0.99 on predicted kNN, 97% top-300 overlap (see the app notes in SPEC.md).

Run:  .venv/Scripts/python export_app_data.py
"""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pandas as pd

import cf as cfm
import microgenres as mg
import questions as qs
import scoring as sc
import signals as sg

ROOT = Path(__file__).parent
OUT = ROOT.parent / "web" / "data"
KNN_COLS = 5000
CAST_N = 6                    # top-billed actors kept per film (5 shown; the 6th helps spot actor pairs)
MIN_ML_RATINGS = 200          # cf.recommend's candidate threshold


def _list(x, n=None):
    if isinstance(x, (list, np.ndarray)):
        return [str(v) for v in list(x)[:n]]
    return []


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    catalog = sc.prepare_catalog(pd.read_parquet(ROOT / "data" / "catalog.parquet"))
    m = cfm.CF.load_or_build(catalog)
    row_of = pd.Series(np.arange(len(m.items)), index=m.items)

    # ---- all films
    genres = sorted({g for gs in catalog["genres"] for g in _list(gs)})
    gidx = {g: i for i, g in enumerate(genres)}
    c = catalog.reset_index(drop=True)
    films = {
        "genres": genres,
        "id": c["id"].astype(int).tolist(),
        "title": c["title"].fillna("").tolist(),
        "otitle": [o if o != t else "" for t, o in zip(c["title"].fillna(""), c["original_title"].fillna(""))],
        "year": c["year"].fillna(0).astype(int).tolist(),
        "votes": c["vote_count"].fillna(0).astype(int).tolist(),
        "release": c["release_date"].fillna("").astype(str).tolist(),
        "bayes": c["bayes_rating"].round(3).tolist(),
        "g": [[gidx[g] for g in _list(gs)] for gs in c["genres"]],
        "cf": row_of.reindex(c["id"]).fillna(-1).astype(int).tolist(),
    }
    # People (dictionary-encoded): top 2 directors and top-billed cast for every film, for actor/director insights
    people: dict[str, int] = {}
    enc = lambda names: [people.setdefault(n, len(people)) for n in names]
    films["dir"] = [enc(_list(d, 2)) for d in c["directors"]]
    films["cast"] = [enc(_list(x, CAST_N)) for x in c["cast"]]
    films["people"] = list(people)
    # Franchise (TMDB collection) per film, -1 if none: actor-pair insights only count pairs across franchises
    cols: dict[str, int] = {}
    films["col"] = [cols.setdefault(str(x), len(cols)) if isinstance(x, str) and x else -1 for x in c["collection"]]
    (OUT / "films.json").write_text(json.dumps(films, separators=(",", ":")), encoding="utf-8")

    # ---- CF items
    ids = m.items
    pz = cfm.popularity_z(m, catalog, ids).to_numpy()
    public = qs.public_rating(m, catalog, ids).to_numpy()
    space = sg.load_space(catalog, pd.read_parquet(ROOT / "data" / "enrich.parquet"))
    md = mg.film_depth(space).set_index("id").reindex(ids)
    meta = catalog.set_index("id").reindex(ids)
    depth = md["depth"].fillna(0).to_numpy() + qs.GENRE_DEPTH_WEIGHT * np.array(
        [qs.depth_score({"genres": _list(g), "runtime": rt if rt == rt else 0, "vote_average": va})
         for g, rt, va in zip(meta["genres"], meta["runtime"], meta["vote_average"])])
    cand = m.n_items_rated >= MIN_ML_RATINGS

    def only_cand(values):
        return [v if ok else None for v, ok in zip(values, cand)]

    cfj = {
        "mu": float(m.mu), "user_reg": float(m.user_reg), "item_reg": float(m.item_reg), "k": int(m.k),
        "s": m.s.astype(float).tolist(), "knn_use": 30, "min_ml_ratings": MIN_ML_RATINGS,
        "tmdb_quality_center": 6.5, "bayes_mean": float(catalog["bayes_rating"].mean()),
        "tmdb": ids.astype(int).tolist(),
        "bi": np.round(m.b_i, 5).tolist(),
        "n": m.n_items_rated.astype(int).tolist(),
        "pz": np.round(pz, 4).tolist(),
        "public": np.round(public, 3).tolist(),
        # candidate metadata (null for films that can never be recommended)
        "runtime": only_cand(meta["runtime"].fillna(0).astype(int).tolist()),
        "lang": only_cand(meta["original_language"].fillna("").tolist()),
        "vote_avg": only_cand(meta["vote_average"].round(2).tolist()),
        "directors": only_cand([_list(d, 2) for d in meta["directors"]]),
        "poster": only_cand(meta["poster_path"].fillna("").tolist()),
        "backdrop": only_cand(meta["backdrop_path"].fillna("").tolist()),
        "overview": only_cand(meta["overview"].fillna("").tolist()),
        "tagline": only_cand(meta["tagline"].fillna("").tolist()),
        "writers": only_cand([_list(w, 2) for w in meta["writers"]]),
        "countries": only_cand([_list(x, 2) for x in meta["countries"]]),
        "cert": only_cand(pd.read_parquet(ROOT / "data" / "enrich.parquet").set_index("id")["cert_us"].reindex(ids).fillna("").tolist()),
        "microgenre": only_cand([v if isinstance(v, str) else "" for v in md["microgenre"]]),
        "depth": only_cand(np.round(depth, 3).tolist()),
    }
    (OUT / "cf.json").write_text(json.dumps(cfj, separators=(",", ":")), encoding="utf-8")
    m.V.astype("<f4").tofile(OUT / "cf_V.bin")

    # ---- dense kNN similarity table
    rows = np.where(cand)[0]
    cols = np.argsort(-m.n_items_rated, kind="stable")[:KNN_COLS]
    R = m.R.tocsc().astype(np.float32); B = m.B.tocsc().astype(np.float32)
    Rc, Bc = R[:, cols], B[:, cols]
    RT, BT = R.T.tocsr(), B.T.tocsr()
    sim = np.zeros((len(rows), len(cols)), np.float32)
    for s0 in range(0, len(rows), 500):
        r = rows[s0:s0 + 500]
        dots = (RT[r] @ Rc).toarray(); co = (BT[r] @ Bc).toarray()
        blk = dots / np.outer(m.col_norm[r], m.col_norm[cols]) * (co / (co + m.shrink))
        blk[r[:, None] == cols[None, :]] = 0          # a film is never its own neighbor
        sim[s0:s0 + 500] = blk
    sim = sim.clip(min=0)
    scale = float(sim.max()) / 255
    np.round(sim / scale).astype(np.uint8).tofile(OUT / "knn_sim.bin")
    cfj["knn_scale"] = scale
    cfj["knn_rows"] = rows.astype(int).tolist()
    cfj["knn_cols"] = cols.astype(int).tolist()
    (OUT / "cf.json").write_text(json.dumps(cfj, separators=(",", ":")), encoding="utf-8")
    for p in sorted(OUT.iterdir()):
        print(f"{p.name:14s} {p.stat().st_size / 1e6:6.1f} MB")


if __name__ == "__main__":
    main()
