"""Generates bookshelf.ipynb: recommendations organized into one shelf per taste center. Re-run to reset."""
import nbformat as nbf

cells = []
md = lambda s: cells.append(nbf.v4.new_markdown_cell(s))
code = lambda s: cells.append(nbf.v4.new_code_cell(s))

md("""# The Bookshelf

Recommendations organized into **shelves**, one for each of the Letterboxd user's taste centers.

**How the shelves are built**
1. **Taste centers**: the films the user rated above expectation are clustered by how MovieLens audiences rate them
   (collaborative-filtering taste space). Each cluster becomes a shelf.
2. **Shelf membership**: every eligible film goes to its nearest taste center, and only if it is among the closest 5%
   of candidates to that center, so each shelf stays on theme.
3. **Quality floor**: a film must be predicted at or above what the user typically gives that kind of film (the lower of
   the user's average for that cluster and the user's overall average).
4. **Order**: predicted rating from the current model (CF single center + quality) plus closeness to the shelf's center.
5. **Eligibility**: unseen, not a new release, 40+ minutes, and inside the popularity sweet spot, so picks are proven
   but not universally known. Popularity is the higher of the film's MovieLens rating count and its TMDB vote count
   (each standardized), because MovieLens ends around 2023 and would make recent films look obscure.

The shelf names are internal labels: the question flow narrows a session down to one shelf, and the final answer is
the **3-film suggestion** at the bottom of this notebook.

Shelf names come from the genres most over-represented among the user's own films in that cluster. Because the
centers are built from *audiences* rather than genre tags, a shelf can hold films from other genres that the same
audience loves.""")

code("""%load_ext autoreload
%autoreload 2
import numpy as np, pandas as pd
from IPython.display import HTML, display
import cf, scoring as sc, letterboxd as lb, config

catalog = sc.prepare_catalog(pd.read_parquet("data/catalog.parquet"))
user = lb.match_to_catalog(lb.load_export("data/letterboxd"), catalog)
m = cf.CF.load_or_build(catalog)""")

md("## Settings")
code("""PER_SHELF = 8                 # films per shelf
FIT_QUANTILE = 0.95           # a film must be in the closest (1 - this) share of candidates to its shelf's center
FIT_WEIGHT = 0.5              # how much closeness to the center counts vs. predicted rating when ordering a shelf
config.PERSONAL_WEIGHT = 1.0  # personal CF weight (see config.py)
config.POP_BAND_Z = (0.5, 2.0)  # popularity sweet spot in sd of log10 MovieLens ratings; None = no filter""")

code("""shelves, info = cf.bookshelf(m, catalog, user, per_shelf=PER_SHELF, fit_quantile=FIT_QUANTILE, fit_weight=FIT_WEIGHT)
meta = catalog.set_index("id")[["poster_path", "runtime"]]
shelves = shelves.join(meta, on="id")
shelves["ml_ratings"] = shelves["id"].map(pd.Series(m.n_items_rated, index=m.items)).astype(int)
print(f"{len(info)} shelves, {len(shelves)} films")""")

md("## The shelves")
code('''CSS = """
<style>
.shelf-wrap{background:#0b0614;padding:18px 18px 6px;border-radius:14px;font-family:Inter,system-ui,sans-serif;color:#eee}
.shelf{margin-bottom:26px}
.shelf h3{margin:0 0 2px;font-size:20px;letter-spacing:.5px;color:var(--c);text-shadow:0 0 12px var(--c)}
.shelf .sub{font-size:12.5px;color:#aaa;margin-bottom:10px}
.row{display:flex;gap:12px;overflow-x:auto;padding:4px 2px 14px;border-bottom:3px solid var(--c);box-shadow:0 6px 14px -8px var(--c)}
.card{flex:0 0 128px}
.card img{width:128px;height:192px;object-fit:cover;border-radius:8px;box-shadow:0 0 0 1px #222,0 4px 18px rgba(0,0,0,.6)}
.card .t{font-size:12px;font-weight:600;margin-top:6px;line-height:1.25}
.card .m{font-size:11px;color:#999}
.badge{display:inline-block;font-size:10px;padding:1px 6px;border-radius:9px;background:var(--c);color:#000;font-weight:700;margin-left:4px}
</style>
"""
COLORS = ["#ff2bd6", "#00e5a0", "#ffd23f", "#00c8ff", "#ff8c1a", "#b388ff"]
html = [CSS, '<div class="shelf-wrap">']
for n, i in enumerate(info):
    col = COLORS[n % len(COLORS)]
    s = shelves[shelves.shelf == i["shelf"]]
    html.append(f'<div class="shelf" style="--c:{col}"><h3>{i["name"]}</h3>'
                f'<div class="sub">Because the user loved {", ".join(i["because_the_user_loved"])} '
                f'&nbsp;·&nbsp; {i["user_films"]} of the user\\'s films, average {i["user_avg_rating"]}★</div><div class="row">')
    for r in s.itertuples():
        img = f"https://image.tmdb.org/t/p/w185{r.poster_path}" if isinstance(r.poster_path, str) else ""
        wl = '<span class="badge">watchlist</span>' if r.on_watchlist else ""
        html.append(f'<div class="card"><img src="{img}" alt="{r.title}"><div class="t">{r.title}{wl}</div>'
                    f'<div class="m">{r.year} · predicted {r.predicted_stars:.1f}★</div></div>')
    html.append("</div></div>")
html.append('<div style="font-size:10px;color:#666;padding-bottom:10px">Posters: TMDB. This product uses the TMDB API but is not endorsed or certified by TMDB.</div></div>')
display(HTML("".join(html)))''')

md("""## The 3-film suggestion
Once the questions have narrowed things down to one shelf, the final answer is three films from it, one from each third
of the popularity sweet spot:

| slot | position in the sweet spot |
|---|---|
| **Well-known** | top third: recognizable, but not a blockbuster everyone has seen |
| **Middle** | middle third |
| **Hidden gem** | bottom third: lesser known, but with enough ratings to trust the quality |

Each slot takes the best-scoring film on the shelf in that tier (predicted rating plus fit to the shelf). If a tier is
empty, the slot borrows the best unused film from the nearest tier and is flagged. The question flow isn't built yet,
so the suggestion is shown for every shelf.""")
code("""full, full_info = cf.bookshelf(m, catalog, user, per_shelf=None, fit_quantile=FIT_QUANTILE, fit_weight=FIT_WEIGHT)
picks = pd.concat([cf.three_picks(m, catalog, user, shelf=i["shelf"], shelves=full, info=full_info) for i in full_info],
                  ignore_index=True).join(meta, on="id")
tmdb_votes = catalog.set_index("id")["vote_count"]
SLOT_COLORS = {"well-known": "#ff2bd6", "middle": "#00c8ff", "hidden gem": "#ffb347"}
html = [CSS, '<div class="shelf-wrap">']
for n, i in enumerate(full_info):
    col = COLORS[n % len(COLORS)]
    s_ = picks[picks.shelf == i["shelf"]]
    html.append(f'<div class="shelf" style="--c:{col}"><h3>{i["name"]}</h3>'
                f'<div class="sub">Because the user loved {", ".join(i["because_the_user_loved"])}</div><div class="row">')
    for r in s_.itertuples():
        img = f"https://image.tmdb.org/t/p/w185{r.poster_path}" if isinstance(r.poster_path, str) else ""
        tag = f'<span class="badge" style="background:{SLOT_COLORS[r.slot]}">{r.slot}</span>'
        note = f" (from {r.borrowed_from} tier)" if isinstance(r.borrowed_from, str) else ""
        html.append(f'<div class="card" style="flex-basis:150px"><img src="{img}" style="width:150px;height:225px">'
                    f'<div class="t">{tag}</div><div class="t">{r.title}</div>'
                    f'<div class="m">{r.year} · predicted {r.predicted_stars:.1f}★<br>{r.ml_ratings:,} MovieLens · '
                    f'{int(tmdb_votes[r.id]):,} TMDB votes{note}</div></div>')
    html.append("</div></div>")
html.append("</div>")
display(HTML("".join(html)))""")
code("""picks[["shelf_name", "slot", "title", "year", "ml_ratings", "popularity_z", "predicted_stars", "on_watchlist", "borrowed_from"]].round(2)""")

md("## As a table")
code("""tbl = shelves.assign(directors=shelves.directors.apply(lambda d: ", ".join(list(d)[:2])),
                     genres=shelves.genres.apply(lambda g: ", ".join(list(g)[:3])))
tbl = tbl[["shelf_name", "title", "year", "directors", "genres", "vote_average", "ml_ratings", "on_watchlist",
           "predicted_stars", "fit"]].round(3)
tbl.to_csv("bookshelf.csv", index=False)
tbl""")

nb = nbf.v4.new_notebook(cells=cells, metadata={"kernelspec": {"name": "movie-suggestions", "display_name": "Python (movie-suggestions)"}})
nbf.write(nb, "bookshelf.ipynb")
print("wrote bookshelf.ipynb")
