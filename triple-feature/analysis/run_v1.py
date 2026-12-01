"""v1 analysis: ~90 signals + learned weights, on the dev set only (blind test stays locked).

Usage: python run_v1.py
"""

import pickle
import time
from pathlib import Path

import numpy as np
import pandas as pd

import evaluation as ev
import learner as ln
import letterboxd as lb
import scoring as sc
from signals import load_space

pd.set_option("display.width", 220)
pd.set_option("display.max_columns", 20)
DATA = Path("data")
t0 = time.time()


def section(t):
    print(f"\n===== {t} ({time.time() - t0:.0f}s) =====")


catalog = sc.prepare_catalog(pd.read_parquet(DATA / "catalog.parquet"))
enrich = pd.read_parquet(DATA / "enrich.parquet") if (DATA / "enrich.parquet").exists() else None
section("BUILD SIGNAL SPACE")
space = load_space(catalog, enrich)  # cached in data/space.pkl
print(f"films {space.n:,} | rec-graph edges {space.R.nnz:,} | enriched films: {0 if enrich is None else len(enrich):,}")

user = lb.match_to_catalog(lb.load_export(DATA / "letterboxd"), catalog)
dev, blind = ev.make_blind_split(user)
print(f"dev rated {len(ev._rated(dev))} | blind (locked, unused) {len(blind)}")

section("NESTED CV FEATURES")
# Signals per fold are cached; the cache rebuilds automatically when signals.py, the data or the split change.
import hashlib
folds_file = DATA / "v1_folds.pkl"
fold_key = hashlib.md5(Path("signals.py").read_bytes() + Path("learner.py").read_bytes()
                       + str(sorted(dev["tmdb_id"].dropna())).encode()
                       + str(space.R.nnz).encode()).hexdigest()
cached = pickle.load(open(folds_file, "rb")) if folds_file.exists() else (None, None)
if cached[0] == fold_key:
    folds = cached[1]
    print("using cached fold signals")
else:
    folds = ln.nested_cv(space, dev)
    pickle.dump((fold_key, folds), open(folds_file, "wb"))
n_sig = len([c for c in folds[0]["inner"].columns if c not in ln.META])
print(f"signals per film: {n_sig}")

section("RESULTS (dev, out-of-fold) - match score out of 10")
tmdb = catalog.set_index("id")["vote_average"]
tmdb10 = (tmdb.rank(pct=True) * 10).round(1)   # crowd baseline on the same /10 percentile scale
rows = {}
for kind in ("ridge", "gbm"):
    o = ln.evaluate_folds(folds, kind)
    rows[f"v1 learned ({kind})"] = ln.score_metrics(o["rating"], o["score10"])
    if kind == "ridge":
        ridge_oof = o
rows["baseline: TMDB rating"] = ln.score_metrics(ridge_oof["rating"], tmdb10.loc[ridge_oof["tmdb_id"]].to_numpy())
v0 = pd.read_parquet(DATA / "dev_oof.parquet").set_index("tmdb_id").loc[ridge_oof["tmdb_id"]].reset_index()
rows["v0 hand weights (rank only)"] = {"n": len(v0), "spearman": ev.spearman(v0["rating"], sc.combine(v0))}
print(pd.DataFrame(rows).T.round(3).to_string())

section("TOP LEARNED WEIGHTS (ridge, standardized)")
coef = ln.coefficients(folds)
print(coef.head(30).round(3).to_string())

section("FAMILY ABLATION (ridge)")
metric = lambda o: ev.spearman(o["rating"], o["raw"])
print(ln.family_ablation(folds, metric).round(3).to_string())

section("SINGLE-SIGNAL CORRELATIONS (outer folds)")
allo = pd.concat([f["outer"] for f in folds], ignore_index=True)
corr = {c: ev.spearman(allo["rating"], allo[c]) for c in allo.columns if c not in ln.META and allo[c].std() > 0}
print(pd.Series(corr).sort_values(key=np.abs, ascending=False).head(25).round(3).to_string())

section("BIGGEST MISSES (v1 ridge)")
names = (dev.dropna(subset=["tmdb_id"]).assign(tid=lambda d: d["tmdb_id"].astype(int))
         .drop_duplicates("tid").set_index("tid")[["name", "year"]])
r = ridge_oof.copy()
r[["name", "year"]] = names.loc[r["tmdb_id"]].to_numpy()
print("Loved (4.5-5 stars) but scored low:")
print(r[r.rating >= 4.5].nsmallest(8, "score10")[["name", "year", "rating", "score10"]].to_string())
print("Disliked (<=2.5 stars) but scored high:")
print(r[r.rating <= 2.5].nlargest(8, "score10")[["name", "year", "rating", "score10"]].to_string())
ridge_oof.to_parquet(DATA / "v1_dev_oof.parquet")

section("TOP 10 OF YOUR RATED FILMS, SCORED BLIND (dev, out-of-fold)")
print("The model never saw these ratings when scoring them. If it works, you should love these.")
print(r.nlargest(10, "raw")[["name", "year", "score10", "rating"]].to_string(index=False))
print("\nBottom 10 (should be ones you disliked):")
print(r.nsmallest(10, "raw")[["name", "year", "score10", "rating"]].to_string(index=False))

section("TOP 10 RECOMMENDATIONS (unseen films, trained on all your ratings)")
recs = ln.recommend(space, user, top=10)
recs["directors"] = recs["directors"].apply(lambda d: ", ".join(list(d)[:2]))
recs["genres"] = recs["genres"].apply(lambda g: ", ".join(list(g)[:3]))
print(recs[["title", "year", "directors", "genres", "vote_average", "score10", "top_reasons"]].to_string(index=False))
recs.to_parquet(DATA / "v1_top10.parquet")
