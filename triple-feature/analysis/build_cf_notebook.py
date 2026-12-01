"""Generates cf_explained.ipynb: visual walkthrough of the MovieLens CF model. Re-run to reset."""
import nbformat as nbf

cells = []
md = lambda s: cells.append(nbf.v4.new_markdown_cell(s))
code = lambda s: cells.append(nbf.v4.new_code_cell(s))

md("""# Collaborative filtering: how it works

**Collaborative filtering (CF)** predicts a person's taste from *other people's* ratings. This model uses
MovieLens 32M: about 200,000 users and 31 million ratings, matched to the TMDB catalog by TMDB ID.

For any film, the predicted rating for the Letterboxd user is built from:
1. **Baseline**: the MovieLens average, the film's **bias** (how far above or below average people rate it), and the user's own bias.
2. **CF adjustments**: how the user rated films that the crowd rates *in the same pattern* (item kNN), and where the film
   sits in the learned taste space relative to the user (SVD).
3. **A little quality**: the TMDB rating.

The blend weights are learned from the user's own ratings, scored out-of-fold.""")

code("""%load_ext autoreload
%autoreload 2
import numpy as np, pandas as pd, matplotlib.pyplot as plt
import cf, scoring as sc, letterboxd as lb, config
from evaluation import spearman
plt.style.use("dark_background")
NEON = {"pink": "#ff2bd6", "cyan": "#00c8ff", "red": "#ff1a2e", "amber": "#ffb347", "violet": "#7b2cff"}

catalog = sc.prepare_catalog(pd.read_parquet("data/catalog.parquet"))
user = config.apply_training_policy(lb.match_to_catalog(lb.load_export("data/letterboxd"), catalog), catalog)
m = cf.CF.load_or_build(catalog)                 # 64 taste dimensions (used for predictions)
model, cols, oof = cf.fit_user_blend(m, catalog, user)
recs, _ = cf.recommend(m, catalog, user, top=10)
title = catalog.set_index("id")["title"]
print(f"{m.n_users:,} MovieLens users | {len(m.items):,} films | {m.n_ratings:,} ratings")
print("learned blend weights:", dict(zip(cols, model.coef_.round(3))), "| intercept", round(model.intercept_, 3))""")

md("""## 1. The 128-dimensional taste space, colored by genre
The SVD gives every film a position in a **128-dimensional taste space**: each dimension is a pattern in how people's
ratings differ. Films near each other are loved and disliked by the same people. **Genre is never given to the model;**
any grouping by genre comes purely from rating behavior.

128 dimensions can't be drawn directly, so t-SNE projects the space to 2D, keeping films that are close in 128-D close
on the page. Distances *between* far-apart clusters are not meaningful in t-SNE; closeness within a cluster is.""")
code("""from sklearn.manifold import TSNE
from sklearn.preprocessing import normalize
from sklearn.neighbors import NearestNeighbors

m128 = cf.CF.load_or_build(catalog, k=128)
MIN_RATINGS = 1500                                # films with enough ratings for a stable position
pop = pd.Series(m128.n_items_rated, index=m128.items)
films = pop[pop >= MIN_RATINGS].index
# Shared space for films AND people: film = V*sqrt(s), person = residuals @ V / sqrt(s).
# Their dot product is exactly the CF (SVD) score, so "close" means "predicted to rate it above expectation".
item_vec = m128.V * np.sqrt(m128.s)
emb = normalize(item_vec[m128.item_index.loc[films].to_numpy()])          # 128-D, direction only

GENRES = ["Horror", "Comedy", "Animation", "Documentary", "Romance", "Science Fiction", "Action",
          "Thriller", "Crime", "War", "Western", "Family", "Fantasy", "Drama"]   # priority order
def primary_genre(gs):
    gs = list(gs)
    for g in GENRES:
        if g in gs:
            return g
    return "Other"
genre = catalog.set_index("id").loc[films, "genres"].apply(primary_genre)

# ---- Place the Letterboxd user in the same space (fold-in: no retraining) ----
user_vec = m128.user_vector(user)      # default recipe: rating-weighted + balanced across tastes (section 3)

# ---- The user's lookalikes: MovieLens users whose taste vectors point the same way ----
R = m128.R.tocsr()
people = np.asarray(R @ (m128.V / np.sqrt(m128.s)))                        # 200k x 128
cos = normalize(people) @ normalize(user_vec[None, :]).ravel()
N_LOOKALIKES = 300
lookalikes = np.argsort(-cos)[:N_LOOKALIKES]
print(f"user placed in 128-D space | {N_LOOKALIKES} lookalikes, taste similarity {cos[lookalikes].min():.2f} to {cos[lookalikes].max():.2f}")

# ---- t-SNE of films + the user + lookalikes together, so everyone shares one map ----
pts = np.vstack([emb, normalize(user_vec[None, :]), normalize(people[lookalikes])])
xy = TSNE(n_components=2, metric="cosine", perplexity=40, init="pca", random_state=0).fit_transform(pts)
emap = pd.DataFrame(xy[:len(films)], index=films, columns=["x", "y"]).assign(genre=genre.values, title=title.loc[films].values)
user_xy = xy[len(films)]
look_xy = xy[len(films) + 1:]

# ---- Multiple taste centers (one per cluster of films the user loved) ----
tc = m128.taste_centers(user)
print(f"{len(films):,} films embedded in 128 dimensions")""")

code("""PALETTE = {"Horror": "#ff1a2e", "Comedy": "#ffd23f", "Animation": "#00e5a0", "Documentary": "#9e9e9e",
           "Romance": "#ff6fb5", "Science Fiction": "#00c8ff", "Action": "#ff8c1a", "Thriller": "#b388ff",
           "Crime": "#7b2cff", "War": "#a1887f", "Western": "#d4a373", "Family": "#7cff6b",
           "Fantasy": "#ff2bd6", "Drama": "#4f6dff", "Other": "#555555"}
fig, ax = plt.subplots(figsize=(15, 12))
for g in PALETTE:
    d = emap[emap.genre == g]
    if len(d):
        ax.scatter(d.x, d.y, s=9, c=PALETTE[g], alpha=.75, label=f"{g} ({len(d)})")
# Label the most-rated film of each genre, as landmarks
for g, d in emap.groupby("genre"):
    for tid in pop.loc[d.index].nlargest(2).index:
        ax.annotate(emap.loc[tid, "title"], (emap.loc[tid, "x"], emap.loc[tid, "y"]), fontsize=7.5,
                    color=PALETTE[g], xytext=(4, 3), textcoords="offset points")
ax.set_xticks([]); ax.set_yticks([])
ax.set_title("Films in the 128-dimensional CF taste space (t-SNE projection), colored by primary genre", fontsize=14)
ax.legend(markerscale=2.5, fontsize=9, loc="upper left", bbox_to_anchor=(1.0, 1.0), frameon=False)
plt.tight_layout(); plt.show()""")

md("""**How strongly does the taste space group films by genre?** For each film, look at its 10 nearest neighbors in the
full 128-D space and count how many share its primary genre, compared with what random neighbors would give.""")
code("""nn = NearestNeighbors(n_neighbors=11, metric="cosine").fit(emb)
_, idx = nn.kneighbors(emb)
g = emap.genre.to_numpy()
same = (g[idx[:, 1:]] == g[:, None]).mean(1)
share = emap.genre.value_counts(normalize=True)
purity = pd.DataFrame({"films": emap.genre.value_counts(),
                       "neighbors_same_genre": pd.Series(same, index=emap.index).groupby(emap.genre).mean(),
                       "random_baseline": share}).sort_values("neighbors_same_genre", ascending=False)
purity["lift"] = purity.neighbors_same_genre / purity.random_baseline
display(purity.round(3))
print(f"Overall: {same.mean():.1%} of nearest neighbors share the primary genre (random: {(share**2).sum():.1%}).")""")

md("""## 2. Where the user sits, and what people like the user loved
The user is placed in the same 128-D space from the user's own ratings (◆), using the rating-weighted, balanced
recipe from section 3. The 300 MovieLens users with the most
similar taste vectors are the user's **lookalikes** (small white dots). Gold labels are the films those lookalikes
rated furthest **above expectation** (they loved them more than the crowd did).
If the space works, the user should sit among the lookalikes, near the films they loved.""")
code("""# Films the lookalikes loved: average amount above expectation, among lookalikes who rated it
L = R[lookalikes]
n_rated = np.asarray((L != 0).sum(0)).ravel()
above = np.asarray(L.sum(0)).ravel() / (n_rated + 10)                      # shrink films few lookalikes saw
loved = pd.DataFrame({"tmdb_id": m128.items, "lookalikes_rated": n_rated, "above_expectation": above})
loved = loved[loved.lookalikes_rated >= 25].sort_values("above_expectation", ascending=False)
seen = set(user.tmdb_id.dropna().astype(int))
loved["title"] = title.reindex(loved.tmdb_id).values
loved["user_has_seen"] = loved.tmdb_id.isin(seen)

# Films nearest the user in the full 128-D space
sim_to_user = pd.Series(emb @ normalize(user_vec[None, :]).ravel(), index=films)
nearest = sim_to_user.sort_values(ascending=False)

top_loved = loved.head(25)
tl = top_loved[top_loved.tmdb_id.isin(emap.index)]
fig, (ax, az) = plt.subplots(1, 2, figsize=(22, 10.5), gridspec_kw={"width_ratios": [1, 1]})

def draw(a, labels):
    a.scatter(emap.x, emap.y, s=6 if not labels else 14, c=[PALETTE[x] for x in emap.genre], alpha=.25 if not labels else .45)
    a.scatter(look_xy[:, 0], look_xy[:, 1], s=10 if not labels else 22, c="white", alpha=.55,
              label=f"{N_LOOKALIKES} lookalike MovieLens users")
    a.scatter(emap.loc[tl.tmdb_id, "x"], emap.loc[tl.tmdb_id, "y"], s=90 if not labels else 160, marker="*",
              c=NEON["amber"], edgecolor="black", linewidth=.4, zorder=4, label="films the lookalikes loved most")
    a.scatter(*user_xy, s=520, marker="D", c=NEON["pink"], edgecolor="white", linewidth=2, zorder=6, label="the Letterboxd user")
    a.set_xticks([]); a.set_yticks([])

draw(ax, labels=False)
ax.annotate("THE USER", user_xy, fontsize=12, color=NEON["pink"], fontweight="bold", xytext=(12, 10), textcoords="offset points")
# zoom window around the user and lookalikes
core = np.vstack([look_xy, user_xy[None, :]])
lo, hi = np.percentile(core, 10, axis=0), np.percentile(core, 90, axis=0)
pad = (hi - lo) * .12
x0, x1, y0, y1 = lo[0] - pad[0], hi[0] + pad[0], lo[1] - pad[1], hi[1] + pad[1]
ax.add_patch(plt.Rectangle((x0, y0), x1 - x0, y1 - y0, fill=False, ec=NEON["pink"], ls="--", lw=1.2))
ax.set_title("Full map (dashed box = zoomed area)", fontsize=12)
handles = [plt.Line2D([], [], marker="o", ls="", color=PALETTE[g], label=g) for g in PALETTE if (emap.genre == g).any()]
ax.legend(handles=handles, fontsize=8, loc="lower left", title="film genre", ncol=2)

draw(az, labels=True)
az.set_xlim(x0, x1); az.set_ylim(y0, y1)
inside = tl[(emap.loc[tl.tmdb_id, "x"].between(x0, x1) & emap.loc[tl.tmdb_id, "y"].between(y0, y1)).to_numpy()]
for j, t in enumerate(inside.itertuples()):
    az.annotate(t.title + (" ✓" if t.user_has_seen else ""), (emap.loc[t.tmdb_id, "x"], emap.loc[t.tmdb_id, "y"]),
                fontsize=8.5, color=NEON["amber"], xytext=(6, (j % 3 - 1) * 7), textcoords="offset points", zorder=5)
# also label the closest unseen films in the window
for tid in [i for i in nearest.index if i not in seen and i in emap.index][:8]:
    if x0 <= emap.loc[tid, "x"] <= x1 and y0 <= emap.loc[tid, "y"] <= y1:
        az.annotate(title.get(tid, ""), (emap.loc[tid, "x"], emap.loc[tid, "y"]), fontsize=8, color=NEON["cyan"],
                    xytext=(5, -10), textcoords="offset points")
az.annotate("THE USER", user_xy, fontsize=13, color=NEON["pink"], fontweight="bold", xytext=(14, 10), textcoords="offset points")
az.legend(loc="lower right", fontsize=9)
az.set_title("Zoomed in: gold = loved by lookalikes (✓ = the user has seen it), cyan = nearby films the user hasn't seen", fontsize=11)
fig.suptitle("The Letterboxd user in the 128-D taste space, among lookalike users and the films they loved", fontsize=14)
plt.tight_layout(); plt.show()""")

md("""**Check:** do the films closest to the user in 128-D match the films the lookalikes loved?""")
code("""K = 25
near_k = nearest.head(K)
near_tbl = pd.DataFrame({"film nearest the user": title.loc[near_k.index].values,
                         "similarity": near_k.values.round(3),
                         "seen by user": near_k.index.isin(seen)})
loved_tbl = top_loved[["title", "above_expectation", "lookalikes_rated", "user_has_seen"]].rename(
    columns={"title": "film the lookalikes loved"}).reset_index(drop=True)
loved_tbl["above_expectation"] = loved_tbl.above_expectation.round(2)
display(pd.concat([near_tbl, loved_tbl], axis=1))

# Overlap and rank agreement over all films with enough lookalike ratings
common_ids = loved.set_index("tmdb_id").index.intersection(sim_to_user.index)
rho = spearman(sim_to_user.loc[common_ids], loved.set_index("tmdb_id").loc[common_ids, "above_expectation"])
top_near = set(nearest.head(100).index); top_love = set(loved.head(100).tmdb_id)
print(f"Top-100 overlap (nearest to user vs. loved by lookalikes): {len(top_near & top_love)} films")
print(f"Rank correlation across {len(common_ids):,} films: {rho:.2f}")""")

md("""## 3. Building the single taste center
The user's single taste center is a weighted sum of the films the user rated. Four recipes were compared:

| recipe | each film's weight | balanced across tastes? |
|---|---|---|
| residual (original) | how far the user rated it **above crowd expectation** | no |
| rating | how far above the **user's own average** | no |
| balanced | above crowd expectation | yes: every taste cluster counts equally |
| rating_balanced (**default**) | above the user's own average | yes |

The original recipe pulls the center toward animation: the crowd rates family animation low, so a 4★ there counts as a
big "win", while a 5★ for an acclaimed film the crowd already loves barely registers.""")
code("""names_c = {0: "blockbuster/YA", 1: "animation", 2: "frat comedy", 3: "rom-com", 4: "modern acclaimed"}
tc0 = m128.taste_centers(user)
cl_of = pd.Series(np.argmax(emb @ normalize(tc0["centers"]).T, 1), index=films)
rows_ = []
for mode in m128.CENTER_MODES:
    v = m128.user_vector(user, mode)
    near = pd.Series(emb @ normalize(v[None, :]).ravel(), index=films).sort_values(ascending=False)
    share = cl_of.loc[near.head(50).index].value_counts(normalize=True).reindex(range(tc0["k"]), fill_value=0)
    rows_.append({"recipe": mode, **{f"% {names_c.get(i, i)}": round(100 * share[i]) for i in range(tc0["k"])},
                  "nearest unseen films": ", ".join(title.loc[[i for i in near.index if i not in seen][:5]])})
print("Which of the user's tastes the 50 films nearest each center belong to:")
pd.DataFrame(rows_).set_index("recipe")""")

md("""Prediction quality of each recipe (recent-30 protocol; *all rated* = every rated film scored out-of-fold).
Rating-weighting turns the center from useless (≈0) into a real predictor; the balanced version alone beats the TMDB
rating across all rated films and gives the best CF + quality blend.""")
code("""recipe_results = pd.DataFrame({
    ("residual (original)", "center alone"): [-0.002, -0.053], ("residual (original)", "CF + quality"): [0.604, 0.419],
    ("rating", "center alone"): [0.535, 0.301], ("rating", "CF + quality"): [0.617, 0.415],
    ("rating_balanced", "center alone"): [0.467, 0.403], ("rating_balanced", "CF + quality"): [0.600, 0.465],
    ("TMDB rating", "alone"): [0.598, 0.384]}, index=["hidden 30 (rank corr.)", "all rated (rank corr.)"]).T
recipe_results  # measured with cf.recent_test on the dev set; re-run with cf.CF.center_mode = <recipe>""")

md("""**Why the center still sits near animation:** a single point can only be close to one region at a time. The user's
animation films sit tightly together in taste space, while the other tastes are spread out, so any average direction
lines up with animation first. Rating-weighting moves it from generic family films (Madagascar, Ice Age) toward
acclaimed animation (Inside Out, Coco), and is what improves prediction. Representing several tastes *on the map* at
once needs multiple centers (next section).""")

md("""## 4. Multiple taste centers
A single point summarizes the user as one taste, which here collapses to "animation fan". Instead, the films the user
rated **above expectation** are clustered by direction in taste space (the number of clusters is picked by silhouette
score), every rated film joins its nearest cluster, and each cluster gets its own **taste center**, a fold-in of just
those films.

On the map, each center (+) is drawn at the median position of the **15 films nearest to it in the full 128-D
space**. The stars are the **unseen films nearest each center**, which is what a multi-center recommender would surface.""")
code("""rated_ml = user[user.rating.notna() & user.tmdb_id.notna()]
rated_ml = rated_ml[rated_ml.tmdb_id.astype(int).isin(m128.item_index.index)].drop_duplicates("tmdb_id").reset_index(drop=True)
rated_ml["center"] = tc["labels"]; rated_ml["above_expectation"] = tc["residuals"]
CENTER_COLORS = ["#ff2bd6", "#00e5a0", "#ffd23f", "#00c8ff", "#ff8c1a", "#b388ff"]

center_sims = pd.DataFrame(emb @ normalize(tc["centers"]).T, index=films)     # film x center cosine (128-D)
center_xy = np.array([emap.loc[center_sims[c].nlargest(15).index, ["x", "y"]].median().to_numpy() for c in range(tc["k"])])
nearest_unseen = {c: [i for i in center_sims[c].sort_values(ascending=False).index if i not in seen][:6] for c in range(tc["k"])}

summary = []
for c in range(tc["k"]):
    mine = rated_ml[rated_ml.center == c].sort_values("above_expectation", ascending=False)
    summary.append({"center": c, "user films": len(mine), "user avg rating": round(mine.rating.mean(), 2),
                    "user's top films in this cluster": ", ".join(mine.name.head(5)),
                    "nearest unseen films": ", ".join(title.loc[nearest_unseen[c][:5]])})
print(f"{tc['k']} taste centers (silhouette {tc['silhouette']:.2f})")
pd.set_option("display.max_colwidth", 90)
pd.DataFrame(summary).set_index("center")""")

code("""fig, ax = plt.subplots(figsize=(16, 12))
ax.scatter(emap.x, emap.y, s=6, c=[PALETTE[x] for x in emap.genre], alpha=.15)
for c in range(tc["k"]):
    col = CENTER_COLORS[c]
    mine = rated_ml[(rated_ml.center == c) & rated_ml.tmdb_id.astype(int).isin(emap.index)]
    mi = mine.tmdb_id.astype(int)
    ax.scatter(emap.loc[mi, "x"], emap.loc[mi, "y"], s=34, c=col, edgecolor="white", linewidth=.5, alpha=.9, zorder=3)
    nu = [i for i in nearest_unseen[c] if i in emap.index][:4]
    ax.scatter(emap.loc[nu, "x"], emap.loc[nu, "y"], marker="*", s=230, c=col, edgecolor="white", zorder=4)
    for j, tid in enumerate(nu):
        ax.annotate(title.get(tid, ""), (emap.loc[tid, "x"], emap.loc[tid, "y"]), fontsize=8.5, color=col,
                    xytext=(6, (j % 2) * 8 - 4), textcoords="offset points", zorder=5)
    top_names = ", ".join(mine.sort_values("above_expectation", ascending=False).name.head(2))
    ax.scatter(*center_xy[c], s=700, marker="P", c=col, edgecolor="white", linewidth=2, zorder=6,
               label=f"center {c}: {top_names} ...")
    ax.annotate(f"CENTER {c}", center_xy[c], fontsize=11, fontweight="bold", color=col, xytext=(16, 10), textcoords="offset points")
ax.scatter(*user_xy, s=380, marker="D", c="white", edgecolor=NEON["pink"], linewidth=2, zorder=6, label="single center (previous view)")
ax.set_xticks([]); ax.set_yticks([])
ax.legend(loc="lower right", fontsize=9)
ax.set_title("Multiple taste centers (+) with the user's films in each cluster (dots, same color)\\n"
             "and the unseen films nearest each center (stars)", fontsize=13)
plt.tight_layout(); plt.show()""")

md("""**Does it predict better?** Two tests on the user's data, both scored without the model seeing the films involved:
- **Rating prediction** (recent-30 protocol): the single-center score is swapped for the multi-center score inside the CF + quality blend.
- **Finding films the user picks**: how well each score separates held-out watched or watchlisted films from 3,000 random films.""")
code("""import pickle, evaluation as ev
from pathlib import Path
from sklearn.metrics import roc_auc_score
res_file = Path("data/cf_multicenter_results.pkl")
if res_file.exists():
    table, _ = pickle.load(res_file.open("rb"))
else:
    dev_, _ = ev.make_blind_split(lb.match_to_catalog(lb.load_export("data/letterboxd"), catalog))
    table, tabs_, _ = cf.recent_test(m, catalog, dev_, 30); pickle.dump((table, tabs_), res_file.open("wb"))
rows_ = ["single taste center only", "multiple taste centers only", "CF (single center) + quality",
         "CF (multi-center) + quality", "baseline: TMDB rating"]
display(table.loc[rows_, ["spearman (hidden)", "avg rank error", "spearman (all rated, OOF)"]].astype(float).round(3))

picked = user[user.watched.astype(bool) | user.on_watchlist.astype(bool)].dropna(subset=["tmdb_id"])
picked = picked[picked.tmdb_id.astype(int).isin(m128.item_index.index)].drop_duplicates("tmdb_id")
rng = np.random.default_rng(0)
pool = pop[(pop >= 200) & ~pop.index.isin(seen)].index.to_numpy()
negs = rng.choice(pool, 3000, replace=False)
scores, labs = {"svd_cos": [], "svd_multi": []}, []
for f in np.array_split(rng.permutation(picked.index), 5):
    X = m128.features(user.drop(index=f), np.r_[picked.loc[f, "tmdb_id"].astype(int).to_numpy(), negs], catalog)
    labs.append(np.r_[np.ones(len(f)), np.zeros(len(negs))])
    for c in scores: scores[c].append(X[c].to_numpy())
y = np.concatenate(labs)
out_ = {}
for c, v in scores.items():
    v = np.concatenate(v); neg = np.sort(v[y == 0]); pct = np.searchsorted(neg, v[y == 1]) / len(neg)
    out_["single center" if c == "svd_cos" else "multiple centers"] = {
        "AUC (picked vs random)": roc_auc_score(y, v), "share of picks in top 5%": (pct >= .95).mean()}
pd.DataFrame(out_).T.round(3)""")

md("""## 5. The user's films in the taste space
The same projection, with the user's rated films colored by the user's star rating and the top 10 recommendations
marked with ★.""")
code("""rated = user[user.rating.notna() & user.tmdb_id.notna()].assign(tid=lambda d: d.tmdb_id.astype(int))
rated = rated[rated.tid.isin(emap.index)].drop_duplicates("tid")
fig, ax = plt.subplots(figsize=(14, 11))
ax.scatter(emap.x, emap.y, s=6, c=[PALETTE[x] for x in emap.genre], alpha=.18)
sc_ = ax.scatter(emap.loc[rated.tid, "x"], emap.loc[rated.tid, "y"], c=rated.rating, cmap="RdYlGn", vmin=.5, vmax=5,
                 s=44, edgecolor="black", linewidth=.4, zorder=3, label="films the user rated")
plt.colorbar(sc_, ax=ax, label="user rating", shrink=.7)
r = recs[recs.id.isin(emap.index)]
ax.scatter(emap.loc[r.id, "x"], emap.loc[r.id, "y"], marker="*", s=380, c=NEON["amber"], edgecolor="white",
           linewidth=.8, zorder=5, label="top 10 recommendations")
for t in r.itertuples():
    ax.annotate(t.title, (emap.loc[t.id, "x"], emap.loc[t.id, "y"]), fontsize=9, color=NEON["amber"],
                xytext=(7, 4), textcoords="offset points", zorder=6)
for t in pd.concat([rated[rated.rating >= 5].head(10), rated[rated.rating <= 1.5]]).itertuples():
    ax.annotate(f"{t.name} ({t.rating:g}★)", (emap.loc[t.tid, "x"], emap.loc[t.tid, "y"]), fontsize=7,
                color="#9f9" if t.rating >= 4 else "#f88", xytext=(4, -9), textcoords="offset points")
ax.set_xticks([]); ax.set_yticks([]); ax.legend(loc="lower right")
ax.set_title("The Letterboxd user's rated films in the CF taste space (background tinted by genre)", fontsize=13)
plt.show()""")

md("""## 6. One film, step by step
How a single film's predicted rating is assembled. Change `FILM` to any title.""")
code("""FILM = "About Time"
fid = int(catalog[catalog.title == FILM].sort_values("vote_count", ascending=False).id.iloc[0])
steps = cf.explain_film(m, catalog, user, fid, model, cols)
steps["step"] = steps["step"].replace({"your average rating": "user's average rating",
                                       "CF: films like it you rated (kNN)": "CF: similar films the user rated (kNN)"})
display(steps.round(3))

fig, ax = plt.subplots(figsize=(11, 4.5))
start = 0
for i, r in steps.iterrows():
    base = 0 if i == 0 else start
    color = NEON["violet"] if i == 0 else (NEON["cyan"] if r.stars >= 0 else NEON["red"])
    ax.barh(i, r.stars, left=base, color=color, height=.6)
    ax.text(base + r.stars + (0.02 if r.stars >= 0 else -0.02), i, f"{r.stars:+.2f}" if i else f"{r.stars:.2f}★",
            va="center", ha="left" if r.stars >= 0 else "right", fontsize=10)
    start = r.running_total
ax.axvline(start, color=NEON["amber"], ls="--"); ax.text(start, len(steps) - .4, f"  predicted {start:.2f}★", color=NEON["amber"])
ax.set_yticks(range(len(steps))); ax.set_yticklabels(steps.step); ax.invert_yaxis()
ax.set_xlim(min(steps.running_total.min(), steps.stars.iloc[0]) - .5, steps.running_total.max() + .7)
ax.set_title(f"How '{FILM}' gets its predicted rating"); plt.show()""")

md("""## 7. The neighbors behind the kNN adjustment
The user's rated films that MovieLens users rate most similarly to the chosen film.
**vs_expected** is how far the user's rating was above or below what the baseline expected; the kNN adjustment is the
similarity-weighted average of those values.""")
code("""nb_ = cf.neighbors(m, user, fid, top=12).rename(columns={"your_rating": "user_rating"})
display(nb_.round(3))
fig, ax = plt.subplots(figsize=(11, 5))
ax.barh(nb_.name, nb_.similarity, color=plt.cm.RdYlGn((nb_.user_rating - 0.5) / 4.5))
for i, r in nb_.iterrows():
    ax.text(r.similarity, i, f"  user: {r.user_rating}★ ({r.vs_expected:+.2f} vs expected)", va="center", fontsize=9)
ax.invert_yaxis(); ax.set_xlabel("similarity (how alike MovieLens users rate the two films)")
ax.set_title(f"Rated films most similar to '{FILM}'"); plt.show()""")

md("""## 8. CF alone vs. quality vs. the blend
Each dot is one of the user's rated films, scored **without the model seeing that rating** (out-of-fold).""")
code("""pred = oof["user_mean"] + model.predict(oof[cols])
fig, axes = plt.subplots(1, 3, figsize=(16, 5), sharey=True)
for ax, (x, label, color) in zip(axes, [(oof.knn, "CF signal (kNN)", NEON["pink"]),
                                         (oof.tmdb_quality + 6.5, "quality (TMDB rating)", NEON["cyan"]),
                                         (pred, "blend: CF + quality (predicted ★)", NEON["amber"])]):
    jitter = np.random.default_rng(0).normal(0, .07, len(oof))
    ax.scatter(x, oof.rating + jitter, s=18, alpha=.6, c=color)
    ax.set_title(f"{label}\\nrank correlation with user ratings: {spearman(oof.rating, x):.2f}")
    ax.set_xlabel(label)
axes[0].set_ylabel("user rating")
plt.suptitle("Each dot = one rated film (scored out-of-fold)", fontsize=13); plt.tight_layout(); plt.show()""")

md("## 9. What the blend learned")
code("""labels = {"svd": "CF: taste dims (SVD)", "knn": "CF: neighbors (kNN)", "item_bias": "quality: MovieLens bias", "tmdb_quality": "quality: TMDB"}
impact = pd.Series(model.coef_ * oof[cols].std().to_numpy(), index=[labels[c] for c in cols])
fig, ax = plt.subplots(figsize=(9, 3.5))
ax.barh(impact.index, impact, color=[NEON["pink"], NEON["pink"], NEON["cyan"], NEON["cyan"]])
ax.set_xlabel("stars of change for a typical swing in this signal"); ax.invert_yaxis()
ax.set_title("How much each component moves the predicted rating"); plt.show()""")

nb = nbf.v4.new_notebook(cells=cells, metadata={"kernelspec": {"name": "movie-suggestions", "display_name": "Python (movie-suggestions)"}})
nbf.write(nb, "cf_explained.ipynb")
print("wrote cf_explained.ipynb")
