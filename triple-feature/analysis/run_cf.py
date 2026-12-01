"""Build the MovieLens CF model (cached in data/cf_model.pkl), run the recent-30 test, show top 10."""
import time
import pandas as pd
import cf, scoring as sc, letterboxd as lb, evaluation as ev

pd.set_option("display.width", 230); pd.set_option("display.max_colwidth", 40)
t0 = time.time()
log = lambda s: print(f"[{time.time() - t0:5.0f}s] {s}", flush=True)
catalog = sc.prepare_catalog(pd.read_parquet("data/catalog.parquet"))
user = lb.match_to_catalog(lb.load_export("data/letterboxd"), catalog)
dev, _ = ev.make_blind_split(user)
log("building CF model from MovieLens 32M (first run only)...")
m = cf.CF.load_or_build(catalog)
log(f"CF model: {m.n_users:,} users, {len(m.items):,} films, {m.n_ratings:,} ratings, mu={m.mu:.2f}")

table, tables, cov = cf.recent_test(m, catalog, dev, 30)
log("recent-30 test done")
print(cov)
print(table.round(3).to_string())
h = tables["CF + a little quality"]
h = h[h.hidden].sort_values("actual_rank")
print(h[["name", "year", "rating", "actual_rank", "predicted_rank", "tmdb_rank", "in_ml"]].to_string(index=False))
for name, t in tables.items():
    t.to_parquet(f"data/cf_recent_{name.split()[0].lower()}_{len(name)}.parquet")

recs, w = cf.recommend(m, catalog, user)
log(f"recommendations done, blend weights {w}")
recs["directors"] = recs.directors.apply(lambda d: ", ".join(list(d)[:2]))
recs["genres"] = recs.genres.apply(lambda g: ", ".join(list(g)[:3]))
print(recs[["title", "year", "directors", "genres", "vote_average", "on_watchlist", "predicted_stars", "svd", "knn", "item_bias"]].round(3).to_string(index=False))
recs2, _ = cf.recommend(m, catalog, user[~user.on_watchlist.astype(bool)] if False else user, top=40)
print("\nNext 30 (11-40):"); print(recs2.iloc[10:][["title", "year", "on_watchlist", "predicted_stars"]].round(2).to_string(index=False))
