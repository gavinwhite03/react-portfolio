"""Generates recent_test.ipynb. Re-run to reset it: python build_recent_notebook.py"""
import nbformat as nbf

cells = []
md = lambda s: cells.append(nbf.v4.new_markdown_cell(s))
code = lambda s: cells.append(nbf.v4.new_code_cell(s))

md("""# Recent-ratings test
Hide your **N most recent ratings**, train only on older ones, give **every rated film** a score, sort by it, and
compare where each hidden film *ranked by score* with where it *ranks by your stars*.

- Older films get out-of-fold scores (5-fold), so no film is ever scored by a model that saw its rating.
- Ranks run 1 (best) to N films. Films with the same star rating share the average rank (all 5★ films share rank 18.5).
- **New releases** (released in the last `config.NEW_RELEASE_DAYS` days) are never hidden or ranked, since we'd never recommend them.
  Their ratings are also dropped from training (`config.DROP_NEW_RELEASES_FROM_TRAINING`).
- Runs on the dev set, so the locked blind-test films stay untouched.""")
code("""%load_ext autoreload
%autoreload 2
import pandas as pd, scoring as sc, letterboxd as lb, evaluation as ev, signals as sg, recent_test as rt, config
pd.set_option("display.width", 220); pd.set_option("display.max_rows", 300)
catalog = sc.prepare_catalog(pd.read_parquet("data/catalog.parquet"))
space = sg.load_space(catalog, pd.read_parquet("data/enrich.parquet"))
user = lb.match_to_catalog(lb.load_export("data/letterboxd"), catalog)
dev, _ = ev.make_blind_split(user)""")

md("## Settings")
code("""N_HIDDEN = 30
MODEL = "gbm"     # or "ridge"
config.NEW_RELEASE_DAYS = 365                  # what counts as a new release
config.DROP_NEW_RELEASES_FROM_TRAINING = True   # False = keep their ratings as taste evidence
""")

code("""allr, summary = rt.recent_test(space, dev, N_HIDDEN, MODEL, catalog)
pd.Series(summary).round(3)""")

md("""## The hidden films
`actual_rank` comes from your stars and `predicted_rank` from the model's score. `tmdb_rank` is where the crowd rating alone would put it.
`rank_error` > 0 means the model ranked it lower than you did; < 0 means higher.""")
code("""cols = ["name", "year", "rated_on", "rating", "score10", "actual_rank", "predicted_rank", "tmdb_rank", "rank_error"]
allr[allr.hidden].sort_values("actual_rank")[cols].style.background_gradient(subset=["rank_error"], cmap="RdBu_r", vmin=-150, vmax=150)""")

md("## Plot: predicted vs actual rank (hidden films in red)")
code("""import matplotlib.pyplot as plt
fig, ax = plt.subplots(figsize=(7, 7))
o, h = allr[~allr.hidden], allr[allr.hidden]
ax.scatter(o.actual_rank, o.predicted_rank, s=12, c="#bbb", label="older ratings (out-of-fold)")
ax.scatter(h.actual_rank, h.predicted_rank, s=40, c="crimson", label=f"hidden {len(h)} most recent")
for _, r in h.iterrows():
    ax.annotate(r["name"][:22], (r.actual_rank, r.predicted_rank), fontsize=7, alpha=.8)
n = len(allr); ax.plot([1, n], [1, n], "k--", lw=1)
ax.set_xlabel("actual rank (your stars)"); ax.set_ylabel("predicted rank (model score)")
ax.invert_xaxis(); ax.invert_yaxis(); ax.legend(); plt.show()""")

md("## The full ranking (every rated film, sorted by model score)")
code("""allr.sort_values("predicted_rank")[["predicted_rank", "name", "year", "rating", "actual_rank", "score10", "hidden"]]""")

nb = nbf.v4.new_notebook(cells=cells, metadata={"kernelspec": {"name": "movie-suggestions", "display_name": "Python (movie-suggestions)"}})
nbf.write(nb, "recent_test.ipynb")
print("wrote recent_test.ipynb")
