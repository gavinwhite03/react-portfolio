"""Generates analysis.ipynb (v1 pipeline). Re-run to reset the notebook: python build_notebook.py"""

import nbformat as nbf

cells = []
md = lambda s: cells.append(nbf.v4.new_markdown_cell(s))
code = lambda s: cells.append(nbf.v4.new_code_cell(s))

md("""# Movie recommender: test bench (v1)

**Pipeline**
1. **Signals**: about 100 numbers per film, computed from your Letterboxd history (see `SIGNALS.md`)
2. **Enjoyment model**: learns from your ratings how much you'd like a film *if you watched it*
3. **Recommendations**: unseen films ranked by the enjoyment model, shown as a **match score out of 10** (share of the catalog it beats)

(The separate watch model was removed from the project. The current best model is the MovieLens CF blend in `cf.py`.)

Slow steps are cached in `data/*.pkl` and rebuild automatically when the code changes.
Edit the **Settings** cell and re-run from there (Run → Run All Cells works too).""")

code("""%load_ext autoreload
%autoreload 2
import numpy as np, pandas as pd
import scoring as sc, letterboxd as lb, evaluation as ev, learner as ln, signals as sg, config
pd.set_option("display.max_colwidth", 50); pd.set_option("display.width", 220); pd.set_option("display.max_rows", 130)

catalog = sc.prepare_catalog(pd.read_parquet("data/catalog.parquet"))
enrich = pd.read_parquet("data/enrich.parquet")
space = sg.load_space(catalog, enrich)                       # cached in data/space.pkl
user = lb.match_to_catalog(lb.load_export("data/letterboxd"), catalog)
dev, blind = ev.make_blind_split(user)                       # blind test set stays locked
print(f"catalog {len(catalog):,} films | you: {len(user)} films, {user.rating.notna().sum()} rated, "
      f"{user.on_watchlist.sum()} on watchlist | dev rated {len(ev._rated(dev))}, blind {len(blind)} (locked)")""")

md("## Settings: change these and re-run the cells below")
code("""ENJOY_MODEL = "gbm"      # "ridge" (linear; can extrapolate wildly) or "gbm" (trees; safer on unusual films)
TOP_N = 10
config.NEW_RELEASE_DAYS = 365   # films released this recently are never recommended""")

md("## 1. Inspect a film's signals\nType any title to see every signal for it, computed from your full history.")
code("""TITLE = "Whiplash"
row = catalog[catalog.title.str.lower() == TITLE.lower()].sort_values("vote_count", ascending=False).head(1)
us = sg.UserSignals(space, user)
sig = us.compute(space.idx.loc[row.id].to_numpy()).T
sig.columns = [f"{row.title.iloc[0]} ({row.year.iloc[0]})"]
sig""")

md("""## 2. Enjoyment model: does it rank your rated films correctly?
Nested cross-validation on the **dev** set: each film is scored by a model that never saw its rating.""")
code("""folds = ln.cached("v1_enjoy_folds", lambda: ln.nested_cv(space, dev), sorted(dev.tmdb_id.dropna()), space.R.nnz)
tmdb10 = (catalog.set_index("id")["vote_average"].rank(pct=True) * 10).round(1)
res, oofs = {}, {}
for kind in ("ridge", "gbm"):
    oofs[kind] = ln.evaluate_folds(folds, kind)
    res[f"enjoy ({kind})"] = ln.score_metrics(oofs[kind].rating, oofs[kind].score10)
res["baseline: TMDB rating"] = ln.score_metrics(oofs["ridge"].rating, tmdb10.loc[oofs["ridge"].tmdb_id].to_numpy())
pd.DataFrame(res).T.round(3)""")

md("**Check:** your top and bottom 10 rated films, scored blind. If it works, the top should be films you loved.")
code("""names = user.dropna(subset=["tmdb_id"]).assign(tid=lambda d: d.tmdb_id.astype(int)).drop_duplicates("tid").set_index("tid")[["name", "year"]]
o = oofs[ENJOY_MODEL].join(names, on="tmdb_id")
display(o.nlargest(10, "raw")[["name", "year", "score10", "rating"]])
o.nsmallest(10, "raw")[["name", "year", "score10", "rating"]]""")

md("Which signals the linear model leans on (standardized weights; + = you like more of it):")
code("""ln.coefficients(folds).head(25).round(3)""")

md("Remove each signal family and refit. **delta > 0 means it's better without that family.**")
code("""ln.family_ablation(folds, lambda o: ev.spearman(o.rating, o.raw)).round(3)""")

md("## 3. Top recommendations (enjoyment model only)")
code("""recs = ln.recommend(space, user, top=TOP_N, kind=ENJOY_MODEL)
recs["directors"] = recs.directors.apply(lambda x: ", ".join(list(x)[:2]))
recs["genres"] = recs.genres.apply(lambda x: ", ".join(list(x)[:3]))
recs""")

md("""## 4. Final exam: blind test
**Only run this when you're done tuning.** Runs are logged to `data/blind_test_runs.log`.
If you tune after looking at these results, the test isn't blind anymore.""")
code("""RUN_BLIND_TEST = False
if RUN_BLIND_TEST:
    blind_report, blind_films = ln.blind_test(space, user, ENJOY_MODEL)
    display(pd.Series(blind_report)); display(blind_films)""")

nb = nbf.v4.new_notebook(cells=cells, metadata={"kernelspec": {"name": "movie-suggestions", "display_name": "Python (movie-suggestions)"}})
nbf.write(nb, "analysis.ipynb")
print("wrote analysis.ipynb")
