"""Generates questions.ipynb: the session pool and an interactive run of the question flow. Re-run to reset."""
import nbformat as nbf

cells = []
md = lambda s: cells.append(nbf.v4.new_markdown_cell(s))
code = lambda s: cells.append(nbf.v4.new_code_cell(s))

md("""# Questions: from ~150 candidates to 3

**1. Session pool (about 150 films)**: about half from the user's watchlist, half new discoveries from the bookshelf
(on theme for a taste center, above the user's quality floor, inside the popularity sweet spot). Nothing with a public
rating below **3.5 / 5** (MovieLens average; TMDB / 2 when a film isn't in MovieLens) and no new releases.

**2. Adaptive questions**: the watchlist question comes first, then each step asks the unasked question that splits
the remaining pool most evenly. Questions whose answer is obvious (one option would cover 85%+ of the pool) are
skipped, an option is only offered if it leaves at least 3 films, and every question has a no-preference answer.
Asking stops at 12 films or fewer, or after 6 questions.

**"Easy watch or something to think about?"** uses the **keyword microgenres**: 80 clusters of TMDB keywords, of
which the meaningful ones are labeled from -2 (easy: Christmas, 3D animation, crowd-pleasers) to +2 (deep: WWII and
the Holocaust, racism and civil rights). Each film scores by keyword similarity to its 3 closest labeled microgenres,
plus a smaller genre/runtime component (see `microgenres.py`).

**3. Final 3**: for new discoveries, one well-known film, one middle film and one hidden gem (thirds of the popularity
sweet spot), each the best-scoring film left in its tier. If the user chose **"From my watchlist"**, popularity doesn't
matter (they already want to see these), so it's simply the 3 best-scoring films. With "Either", watchlist films can
fill any slot.""")

code("""%load_ext autoreload
%autoreload 2
import numpy as np, pandas as pd
import ipywidgets as W
from IPython.display import HTML, display, clear_output
import cf, scoring as sc, letterboxd as lb, questions as qs

catalog = sc.prepare_catalog(pd.read_parquet("data/catalog.parquet"))
user = lb.match_to_catalog(lb.load_export("data/letterboxd"), catalog)
m = cf.CF.load_or_build(catalog)
pool = qs.build_pool(m, catalog, user)
posters = catalog.set_index("id")["poster_path"]
print(f"session pool: {len(pool)} films | watchlist {int(pool.on_watchlist.sum())} | new {int((~pool.on_watchlist).sum())}")""")

md("## The pool")
code("""pool.groupby("microgenre").agg(films=("id", "size"), avg_depth=("depth", "mean")).sort_values("avg_depth").round(2)""")
code("""summary = pool.groupby(["shelf_name", "tier"]).size().unstack(fill_value=0)
summary["total"] = summary.sum(1)
display(summary)
pd.crosstab(pool.tier, pool.on_watchlist.map({True: "watchlist", False: "new"}))""")

md("""## Play a session
Click an answer for each question. The pool shrinks after every answer; at the end the final 3 appear.
Re-run this cell to start over.""")
code('''SLOT_COLORS = {"well-known": "#ff2bd6", "middle": "#00c8ff", "hidden gem": "#ffb347", "from your watchlist": "#00e5a0"}

def cards(df):
    out = ['<div style="display:flex;gap:16px;background:#0b0614;padding:16px;border-radius:14px;font-family:Inter,system-ui,sans-serif">']
    for r in df.itertuples():
        p = posters.get(r.id)
        img = f"https://image.tmdb.org/t/p/w185{p}" if isinstance(p, str) else ""
        note = f" (from {r.borrowed_from} tier)" if isinstance(r.borrowed_from, str) else ""
        wl = " · on watchlist" if r.on_watchlist else ""
        out.append(f'<div style="width:160px;color:#eee"><img src="{img}" style="width:160px;height:240px;object-fit:cover;border-radius:8px">'
                   f'<div style="margin-top:6px"><span style="background:{SLOT_COLORS[r.slot]};color:#000;font-size:11px;font-weight:700;'
                   f'padding:2px 8px;border-radius:9px">{r.slot}</span></div>'
                   f'<div style="font-weight:600;margin-top:4px">{r.title}</div>'
                   f'<div style="font-size:11px;color:#aaa">{r.year} · {int(r.runtime)} min · public {r.public_rating:.1f}★ · '
                   f'predicted {r.predicted_stars:.1f}★{wl}{note}'
                   f'{"<br>microgenre: " + r.microgenre if isinstance(r.microgenre, str) else ""}</div></div>')
    out.append("</div>")
    return HTML("".join(out))

session = qs.Session(pool.copy())
area = W.Output()

def render():
    with area:
        clear_output(wait=True)
        for text, ans, n in session.history:
            print(f"✓ {text}  →  {ans}   ({n} films left)")
        if session.done():
            print(f"\\nDone after {len(session.asked)} questions, {len(session.pool)} films left. The final 3:")
            display(cards(qs.final_three(session.pool)))
            return
        q = session.next_question()
        print(f"\\n{q.text}   ({len(session.pool)} films in the pool)")
        btns = []
        for o in qs.viable_options(q, session.pool):
            n = len(session.pool) if o.test is None else int(o.test(session.pool).sum())
            b = W.Button(description=f"{o.label} ({n})", layout=W.Layout(width="auto"))
            b.on_click(lambda _, key=q.key, label=o.label: (session.answer(key, label), render()))
            btns.append(b)
        display(W.HBox(btns, layout=W.Layout(flex_flow="row wrap")))

render()
area''')

md("""## Scripted session (for testing)
The same flow with answers given in code. Answers that aren't offered at that point are skipped (no preference).""")
code("""ANSWERS = {"watchlist": "Something new", "mood": "Feel something", "runtime": "About 2 hours",
           "era": "2015 or later", "depth": "Something to think about", "comfort": "Stay in my lane"}
s = qs.Session(pool.copy())
while not s.done():
    q = s.next_question()
    labels = [o.label for o in qs.viable_options(q, s.pool)]
    pick = ANSWERS.get(q.key) if ANSWERS.get(q.key) in labels else next(o.label for o in q.options if o.test is None)
    s.answer(q.key, pick)
for text, ans, n in s.history:
    print(f"{text} -> {ans} ({n} left)")
display(cards(qs.final_three(s.pool)))""")

nb = nbf.v4.new_notebook(cells=cells, metadata={"kernelspec": {"name": "movie-suggestions", "display_name": "Python (movie-suggestions)"}})
nbf.write(nb, "questions.ipynb")
print("wrote questions.ipynb")
