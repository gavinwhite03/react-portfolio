"""Collaborative filtering from MovieLens 32M, folded in for a single Letterboxd user.

Model (all in stars):
    baseline(u, i) = mu + b_u + b_i            b_i = film bias from ~200k MovieLens users (a crowd-quality measure)
    residual r_ui - baseline  ->  two CF scores for any film:
      svd : PureSVD. Item factors V from a truncated SVD of the residual matrix; the user's residual vector
            is projected onto V (fold-in), so no retraining is needed for a new user.
      knn : item-kNN. Your residuals on the k rated films most similar to the target, with similarity =
            shrunk cosine between items' residual columns (how alike MovieLens users rate them).
Final blend (learned per user on held-out older ratings, few weights so it can't overfit):
    predicted - your mean = w1*svd + w2*knn + w3*b_i + w4*tmdb_quality (+ intercept)
"""

from __future__ import annotations

import pickle
import zipfile
from pathlib import Path

import numpy as np
import pandas as pd
import scipy.sparse as sp
from scipy.sparse.linalg import svds
from sklearn.linear_model import RidgeCV

ROOT = Path(__file__).parent
ML_ZIP = ROOT / "data" / "movielens" / "ml-32m.zip"
CACHE = ROOT / "data" / "cf_model.pkl"


class CF:
    def __init__(self, catalog: pd.DataFrame, min_item: int = 20, min_user: int = 20, k: int = 64,
                 item_reg: float = 25, user_reg: float = 10, shrink: float = 100, seed: int = 0):
        self.k, self.shrink, self.user_reg, self.item_reg = k, shrink, user_reg, item_reg
        with zipfile.ZipFile(ML_ZIP) as z:
            links = pd.read_csv(z.open("ml-32m/links.csv"), usecols=["movieId", "tmdbId"]).dropna()
            r = pd.read_csv(z.open("ml-32m/ratings.csv"), usecols=["userId", "movieId", "rating"],
                            dtype={"userId": np.int32, "movieId": np.int32, "rating": np.float32})
        links["tmdbId"] = links["tmdbId"].astype(np.int64)
        m2t = links.drop_duplicates("movieId").set_index("movieId")["tmdbId"]
        r["tmdb"] = r["movieId"].map(m2t)
        r = r[r["tmdb"].isin(set(catalog["id"]))]
        for _ in range(2):  # iterate the count filters a couple of times
            r = r[r.groupby("tmdb")["rating"].transform("size") >= min_item]
            r = r[r.groupby("userId")["rating"].transform("size") >= min_user]
        self.items = np.sort(r["tmdb"].unique())
        self.item_index = pd.Series(np.arange(len(self.items)), index=self.items)
        users = np.sort(r["userId"].unique())
        ui = np.searchsorted(users, r["userId"].to_numpy())
        ii = self.item_index.loc[r["tmdb"].to_numpy()].to_numpy()
        rating = r["rating"].to_numpy(np.float64)

        self.mu = rating.mean()
        n_i = np.bincount(ii, minlength=len(self.items))
        self.b_i = np.bincount(ii, rating - self.mu, minlength=len(self.items)) / (n_i + item_reg)
        n_u = np.bincount(ui, minlength=len(users))
        b_u = np.bincount(ui, rating - self.mu - self.b_i[ii], minlength=len(users)) / (n_u + user_reg)
        res = (rating - self.mu - b_u[ui] - self.b_i[ii]).astype(np.float32)
        self.n_items_rated = n_i

        R = sp.csr_matrix((res, (ui, ii)), shape=(len(users), len(self.items)))
        self.R = R.tocsc()
        self.B = sp.csc_matrix((np.ones_like(res), (ui, ii)), shape=R.shape)
        self.col_norm = np.sqrt(np.asarray(self.R.multiply(self.R).sum(0)).ravel()) + 1e-6
        _, s, vt = svds(R.astype(np.float64), k=k, random_state=seed)
        self.V = vt.T.astype(np.float32)          # items x k
        self.s = s
        self.n_users, self.n_ratings = len(users), len(res)

    # ---------------------------------------------------------------- persistence

    @staticmethod
    def load_or_build(catalog: pd.DataFrame, **kw) -> "CF":
        key = (len(catalog), int(catalog["id"].sum()), tuple(sorted(kw.items())))
        path = CACHE.with_name(f"cf_model_k{kw.get('k', 64)}.pkl")   # one cache file per dimension count
        if path.exists():
            k, m = pickle.load(path.open("rb"))
            if k == key:
                return m
        m = CF(catalog, **kw)
        pickle.dump((key, m), path.open("wb"), protocol=pickle.HIGHEST_PROTOCOL)
        return m

    # ---------------------------------------------------------------- fold-in + scoring

    def _fold_in(self, user: pd.DataFrame):
        rated = user[user["rating"].notna() & user["tmdb_id"].notna()]
        rated = rated[rated["tmdb_id"].astype(int).isin(self.item_index.index)].drop_duplicates("tmdb_id")
        ii = self.item_index.loc[rated["tmdb_id"].astype(int)].to_numpy()
        r = rated["rating"].to_numpy(float)
        b_u = np.sum(r - self.mu - self.b_i[ii]) / (len(r) + self.user_reg)
        return ii, (r - self.mu - b_u - self.b_i[ii]).astype(np.float32), b_u

    def item_dirs(self) -> np.ndarray:
        """Unit vectors for films in the shared user/film space (V * sqrt(s))."""
        if getattr(self, "_item_dirs", None) is None:
            v = self.V * np.sqrt(self.s)
            self._item_dirs = (v / (np.linalg.norm(v, axis=1, keepdims=True) + 1e-9)).astype(np.float32)
        return self._item_dirs

    def taste_centers(self, user: pd.DataFrame, k_range=range(2, 7), min_size: int = 8, seed: int = 0) -> dict:
        """Several taste centers for one user instead of one.

        1. Cluster the films the user rated ABOVE expectation (positive residual) by direction in taste space;
           k is chosen by silhouette score among clusterings whose clusters all have >= min_size films.
        2. Every rated film (liked or not) joins its nearest cluster.
        3. Each center = fold-in of that cluster's films only (same math as the single user vector).
        """
        from sklearn.cluster import KMeans
        from sklearn.metrics import silhouette_score
        ii_u, res_u, _ = self._fold_in(user)
        D = self.item_dirs()[ii_u]
        pos = res_u > 0
        best = None
        for k in k_range:
            if pos.sum() < k * min_size:
                break
            km = KMeans(n_clusters=k, n_init=10, random_state=seed).fit(D[pos])
            if np.bincount(km.labels_, minlength=k).min() < min_size:
                continue
            sc = silhouette_score(D[pos], km.labels_, metric="cosine")
            if best is None or sc > best[0]:
                best = (sc, k, km)
        if best is None:  # not enough loved films to split: one center
            labels, k, sil = np.zeros(len(ii_u), int), 1, np.nan
        else:
            sil, k, km = best
            cent = km.cluster_centers_ / np.linalg.norm(km.cluster_centers_, axis=1, keepdims=True)
            labels = np.argmax(D @ cent.T, axis=1)
        centers = np.stack([(res_u[labels == c] @ self.V[ii_u[labels == c]]) / np.sqrt(self.s) for c in range(k)])
        return {"k": k, "silhouette": sil, "labels": labels, "items": ii_u, "residuals": res_u,
                "centers": centers, "single": (res_u @ self.V[ii_u]) / np.sqrt(self.s)}

    CENTER_MODES = ("residual", "rating", "balanced", "rating_balanced")
    center_mode = "rating_balanced"   # default single-center recipe (best on all rated films, see cf_explained.ipynb)

    def user_vector(self, user: pd.DataFrame, mode: str | None = None) -> np.ndarray:
        """One taste center for the user, built four possible ways.

        residual         weight each rated film by how far the user rated it ABOVE CROWD EXPECTATION (original)
        rating           weight by how far above the USER'S OWN AVERAGE it was (what the user actually loves most)
        balanced         residual weights, but every taste cluster contributes equally (no cluster dominates)
        rating_balanced  both fixes
        """
        mode = mode or self.center_mode
        ii_u, res_u, b_u = self._fold_in(user)
        if len(ii_u) == 0:
            return np.zeros(self.V.shape[1], np.float32)
        r = res_u + self.mu + b_u + self.b_i[ii_u]                       # the user's actual stars
        w = (r - r.mean()) if mode.startswith("rating") else res_u
        vec = lambda mask: (w[mask] @ self.V[ii_u[mask]]) / np.sqrt(self.s)
        if not mode.endswith("balanced"):
            return vec(np.ones(len(ii_u), bool))
        labels = self.taste_centers(user)["labels"]
        parts = []
        for c in np.unique(labels):
            m = labels == c
            if w[m].sum() <= 0:          # skip clusters the user, on balance, doesn't like
                continue
            v = vec(m)
            parts.append(v / (np.linalg.norm(v) + 1e-9))
        return np.sum(parts, axis=0) if parts else vec(np.ones(len(ii_u), bool))

    def features(self, user: pd.DataFrame, tmdb_ids, catalog: pd.DataFrame, knn_k: int = 30) -> pd.DataFrame:
        """CF + quality features for films `tmdb_ids`, using only `user`'s ratings."""
        tmdb_ids = np.asarray(tmdb_ids, dtype=np.int64)
        ii_u, res_u, b_u = self._fold_in(user)
        in_ml = np.isin(tmdb_ids, self.items)
        t = self.item_index.reindex(tmdb_ids).to_numpy()
        out = pd.DataFrame({"tmdb_id": tmdb_ids, "in_ml": in_ml.astype(float)})
        svd = np.zeros(len(tmdb_ids)); knn = np.zeros(len(tmdb_ids)); b_i = np.zeros(len(tmdb_ids))
        knn_evidence = np.zeros(len(tmdb_ids))
        if in_ml.any() and len(ii_u):
            ti = t[in_ml].astype(int)
            b_i[in_ml] = self.b_i[ti]
            # PureSVD fold-in: user residuals -> latent space -> target items
            p_u = res_u @ self.V[ii_u]                        # k
            svd[in_ml] = self.V[ti] @ p_u
            # item-kNN: shrunk cosine between target and the user's rated items
            dots = (self.R[:, ti].T @ self.R[:, ii_u]).toarray()
            co = (self.B[:, ti].T @ self.B[:, ii_u]).toarray()
            sim = dots / np.outer(self.col_norm[ti], self.col_norm[ii_u]) * (co / (co + self.shrink))
            same = ti[:, None] == ii_u[None, :]
            sim[same] = 0  # a film is never its own neighbor
            kk = min(knn_k, sim.shape[1])
            top = np.argpartition(-sim, kk - 1, axis=1)[:, :kk]
            s_top = np.take_along_axis(sim, top, 1).clip(min=0)
            knn[in_ml] = (s_top * res_u[top]).sum(1) / (s_top.sum(1) + 1e-3)
            knn_evidence[in_ml] = s_top.sum(1)
        out["svd"], out["knn"], out["knn_evidence"], out["item_bias"] = svd, knn, knn_evidence, b_i
        # Single taste center vs. several: cosine between the film and the user's center(s)
        svd_cos = np.zeros(len(tmdb_ids)); svd_multi = np.zeros(len(tmdb_ids))
        if in_ml.any() and len(ii_u) >= 2:
            tc = self.taste_centers(user)
            unit = lambda a: a / (np.linalg.norm(a, axis=-1, keepdims=True) + 1e-9)
            Dt = self.item_dirs()[t[in_ml].astype(int)]
            svd_cos[in_ml] = Dt @ unit(self.user_vector(user))
            svd_multi[in_ml] = (Dt @ unit(tc["centers"]).T).max(1)
        out["svd_cos"], out["svd_multi"] = svd_cos, svd_multi
        bayes = catalog.set_index("id")["bayes_rating"]
        out["tmdb_quality"] = bayes.reindex(tmdb_ids).fillna(bayes.mean()).to_numpy() - 6.5
        out["user_bias"] = b_u
        return out


FEATURE_SETS = {
    "CF only (svd + knn)": ["svd", "knn"],
    "CF + a little quality": ["svd", "knn", "item_bias", "tmdb_quality"],
    "quality only (MovieLens bias + TMDB)": ["item_bias", "tmdb_quality"],
    "svd only": ["svd"],
    "knn only": ["knn"],
    "single taste center only": ["svd_cos"],
    "multiple taste centers only": ["svd_multi"],
    "CF (single center) + quality": ["svd_cos", "knn", "item_bias", "tmdb_quality"],
    "CF (multi-center) + quality": ["svd_multi", "knn", "item_bias", "tmdb_quality"],
}


def fit_blend(feats: pd.DataFrame, cols: list[str]):
    y = feats["rating"] - feats["user_mean"]
    return RidgeCV(alphas=np.logspace(-2, 3, 20)).fit(feats[cols], y)


# ---------------------------------------------------------------- recent-30 test (same protocol as recent_test.py)


def recent_test(cf: CF, catalog: pd.DataFrame, user: pd.DataFrame, n_hidden: int = 30, k: int = 5,
                seed: int = 0, show_set: str = "CF + a little quality"):
    """Hide the N most recent ratings (new releases excluded), blend weights learned on older ratings
    out-of-fold, score every rated film, compare predicted vs. actual ranks."""
    import config
    from evaluation import _rated, spearman

    new_ids = config.new_release_ids(catalog)
    rated = _rated(user)
    eligible = rated[~rated["tmdb_id"].isin(new_ids)]
    hidden_idx = eligible.sort_values("rated_on").tail(n_hidden).index
    train = config.apply_training_policy(user.drop(index=hidden_idx), catalog)
    always_train = train[train["tmdb_id"].isin(new_ids)].index

    def feats(tr, films):
        f = cf.features(tr, films["tmdb_id"].astype(int).to_numpy(), catalog)
        f["rating"] = films["rating"].to_numpy(float)
        f["user_mean"] = tr["rating"].mean()
        return f

    # Older films: out-of-fold CF features (each film's own rating never used for its own score).
    tr_rated = _rated(train.drop(index=always_train))
    order = tr_rated.sample(frac=1, random_state=seed).index
    older = pd.concat([feats(train.drop(index=f), train.loc[f]) for f in np.array_split(order, k)], ignore_index=True)
    hidden = feats(train, user.loc[hidden_idx])

    tmdb = catalog.set_index("id")["vote_average"]
    names = (user.dropna(subset=["tmdb_id"]).assign(tid=lambda d: d["tmdb_id"].astype(int))
             .drop_duplicates("tid").set_index("tid")[["name", "year", "rated_on"]])
    rows, tables = {}, {}
    n = len(older) + len(hidden)
    for name, cols in FEATURE_SETS.items():
        # Blend weights for the older films: learned on the other folds' OOF features (nested).
        older["pred"] = np.nan
        folds = np.array_split(np.arange(len(older)), k)
        for f in folds:
            m = fit_blend(older.drop(index=f), cols)
            older.loc[f, "pred"] = m.predict(older.loc[f, cols])
        m_all = fit_blend(older, cols)
        hidden["pred"] = m_all.predict(hidden[cols])
        allr = pd.concat([hidden.assign(hidden=True), older.assign(hidden=False)], ignore_index=True)
        allr["actual_rank"] = allr["rating"].rank(ascending=False, method="average")
        allr["predicted_rank"] = allr["pred"].rank(ascending=False, method="first").astype(int)
        allr["tmdb_rank"] = tmdb.reindex(allr["tmdb_id"]).rank(ascending=False, method="first").to_numpy()
        h = allr[allr["hidden"]]
        rows[name] = {"spearman (hidden)": spearman(h["rating"], h["pred"]),
                      "avg rank error": (h["predicted_rank"] - h["actual_rank"]).abs().mean(),
                      "spearman (all rated, OOF)": spearman(allr["rating"], allr["pred"]),
                      "weights": dict(zip(cols, np.round(m_all.coef_, 3)))}
        tables[name] = allr.join(names, on="tmdb_id")
    h = tables[show_set][tables[show_set]["hidden"]]
    rows["baseline: TMDB rating"] = {"spearman (hidden)": spearman(h["rating"], tmdb.reindex(h["tmdb_id"])),
                                     "avg rank error": (h["tmdb_rank"] - h["actual_rank"]).abs().mean(),
                                     "spearman (all rated, OOF)": spearman(tables[show_set]["rating"],
                                                                           tmdb.reindex(tables[show_set]["tmdb_id"]))}
    rng = np.random.default_rng(0)
    rows["baseline: random"] = {"avg rank error": np.mean([np.abs(rng.permutation(n)[: len(h)] + 1 - h["actual_rank"].to_numpy()).mean()
                                                           for _ in range(2000)])}
    cov = {"hidden films found in MovieLens": int(hidden["in_ml"].sum()), "of": len(hidden),
           "older rated films found in MovieLens": int(older["in_ml"].sum()), "of ": len(older)}
    return pd.DataFrame(rows).T, tables, cov


PERSONAL_COLS = ("svd", "svd_cos", "svd_multi", "knn")
_DEFAULT = object()


def popularity_stats(cf: CF) -> tuple[float, float]:
    """Mean and sd of log10(MovieLens ratings per film): the counts are roughly log-normal."""
    x = np.log10(cf.n_items_rated)
    return float(x.mean()), float(x.std())


def popularity_z(cf: CF, catalog: pd.DataFrame, tmdb_ids=None) -> pd.Series:
    """Popularity in standard deviations, taking the HIGHER of two measures, each standardized on its own
    log-scale distribution over the CF films:
      - MovieLens ratings per film (rich, but the dataset ends around 2023, so recent films look obscure)
      - TMDB vote count (current)
    """
    ids = cf.items if tmdb_ids is None else np.asarray(tmdb_ids)
    ml = np.log10(pd.Series(cf.n_items_rated, index=cf.items))
    tm = np.log10(catalog.set_index("id")["vote_count"].reindex(cf.items).clip(lower=1))
    z_ml = (ml - ml.mean()) / ml.std()
    z_tm = (tm - tm.mean()) / tm.std()
    return pd.concat([z_ml, z_tm], axis=1).max(axis=1).reindex(ids)


def popularity_band_ids(cf: CF, band_z, catalog: pd.DataFrame) -> set:
    """Films whose popularity z (see popularity_z) lies within band_z = (low, high)."""
    z = popularity_z(cf, catalog)
    lo, hi = band_z
    return set(z.index[(z >= lo) & (z <= hi)])


def recommend(cf: CF, catalog: pd.DataFrame, user: pd.DataFrame, cols=None, top: int = 10,
              min_runtime: int = 40, min_ml_ratings: int = 200, k: int = 5, seed: int = 0,
              personal_weight=_DEFAULT, pop_band=_DEFAULT) -> pd.DataFrame:
    """Unseen, non-new films ranked by the CF blend (weights learned on the user's ratings, out-of-fold).

    personal_weight  multiplier on the personal CF weights (taste center, kNN); default config.PERSONAL_WEIGHT
    pop_band         (low, high) z-band of log10 MovieLens rating counts to keep; default config.POP_BAND_Z
    """
    import config
    from evaluation import _rated
    cols = cols or FEATURE_SETS["CF (single center) + quality"]
    personal_weight = config.PERSONAL_WEIGHT if personal_weight is _DEFAULT else personal_weight
    pop_band = config.POP_BAND_Z if pop_band is _DEFAULT else pop_band
    user = config.apply_training_policy(user, catalog)
    rated = _rated(user)
    order = rated.sample(frac=1, random_state=seed).index
    parts = []
    for f in np.array_split(order, k):
        tr = user.drop(index=f)
        x = cf.features(tr, user.loc[f, "tmdb_id"].astype(int).to_numpy(), catalog)
        x["rating"], x["user_mean"] = user.loc[f, "rating"].to_numpy(float), tr["rating"].mean()
        parts.append(x)
    model = fit_blend(pd.concat(parts, ignore_index=True), cols)
    # Turn down the personal signals (relative-to-average / relative-to-crowd) by a fixed factor.
    model.coef_ = np.array([w * personal_weight if c in PERSONAL_COLS else w for c, w in zip(cols, model.coef_)])
    watched = set(user.loc[user["watched"].astype(bool), "tmdb_id"].dropna().astype(int))
    pop = pd.Series(cf.n_items_rated, index=cf.items)
    ok = set(pop[pop >= min_ml_ratings].index)
    if pop_band is not None:
        ok &= popularity_band_ids(cf, pop_band, catalog)
    c = catalog[catalog["id"].isin(ok) & ~catalog["id"].isin(watched) & ~catalog["id"].isin(config.new_release_ids(catalog))
                & (catalog["runtime"].fillna(0) >= min_runtime)]
    X = cf.features(user, c["id"].to_numpy(), catalog)
    out = c[["id", "title", "year", "directors", "genres", "vote_average"]].reset_index(drop=True)
    out["on_watchlist"] = out["id"].isin(set(user.loc[user["on_watchlist"].astype(bool), "tmdb_id"].dropna().astype(int)))
    out["predicted_stars"] = np.clip(user["rating"].mean() + model.predict(X[cols]), 0.5, 5)
    out["svd"], out["knn"], out["item_bias"] = X["svd"], X["knn"], X["item_bias"]
    out["score10"] = (out["predicted_stars"].rank(pct=True) * 10).round(1)
    return out.sort_values("predicted_stars", ascending=False).head(top).reset_index(drop=True), dict(zip(cols, model.coef_))


# ---------------------------------------------------------------- explaining the model


def fit_user_blend(cf: CF, catalog: pd.DataFrame, user: pd.DataFrame, cols=None, k: int = 5, seed: int = 0):
    """Blend weights for this user, learned on out-of-fold CF features of their rated films.
    Returns (model, cols, oof_features)."""
    from evaluation import _rated
    cols = cols or FEATURE_SETS["CF + a little quality"]
    rated = _rated(user)
    parts = []
    for f in np.array_split(rated.sample(frac=1, random_state=seed).index, k):
        tr = user.drop(index=f)
        x = cf.features(tr, user.loc[f, "tmdb_id"].astype(int).to_numpy(), catalog)
        x["rating"], x["user_mean"] = user.loc[f, "rating"].to_numpy(float), tr["rating"].mean()
        x["name"] = user.loc[f, "name"].to_numpy()
        parts.append(x)
    oof = pd.concat(parts, ignore_index=True)
    return fit_blend(oof, cols), cols, oof


def explain_film(cf: CF, catalog: pd.DataFrame, user: pd.DataFrame, tmdb_id: int, model, cols) -> pd.DataFrame:
    """Step-by-step build-up of one film's predicted rating (stars)."""
    x = cf.features(user, [tmdb_id], catalog).iloc[0]
    steps = [("your average rating", user["rating"].mean()), ("blend intercept", float(model.intercept_))]
    labels = {"svd": "CF: taste dimensions (SVD)", "knn": "CF: films like it you rated (kNN)",
              "item_bias": "quality: MovieLens film bias", "tmdb_quality": "quality: TMDB rating"}
    for c, w in zip(cols, model.coef_):
        steps.append((labels.get(c, c), float(w * x[c])))
    df = pd.DataFrame(steps, columns=["step", "stars"])
    df["running_total"] = df["stars"].cumsum()
    return df


def neighbors(cf: CF, user: pd.DataFrame, tmdb_id: int, top: int = 12) -> pd.DataFrame:
    """The user's rated films most similar to `tmdb_id` (as MovieLens users rate them)."""
    ii_u, res_u, _ = cf._fold_in(user)
    t = int(cf.item_index[tmdb_id])
    dots = (cf.R[:, [t]].T @ cf.R[:, ii_u]).toarray().ravel()
    co = (cf.B[:, [t]].T @ cf.B[:, ii_u]).toarray().ravel()
    sim = dots / (cf.col_norm[t] * cf.col_norm[ii_u]) * (co / (co + cf.shrink))
    sim[ii_u == t] = 0
    rated = user[user["rating"].notna() & user["tmdb_id"].notna()]
    rated = rated[rated["tmdb_id"].astype(int).isin(cf.item_index.index)].drop_duplicates("tmdb_id")
    out = pd.DataFrame({"name": rated["name"].to_numpy(), "your_rating": rated["rating"].to_numpy(),
                        "vs_expected": res_u, "similarity": sim, "shared_raters": co})
    return out.sort_values("similarity", ascending=False).head(top).reset_index(drop=True)


# ---------------------------------------------------------------- ranking test: do recent films land in the top N?


def ranking_test(cf: CF, catalog: pd.DataFrame, user: pd.DataFrame, n_hidden: int = 30, top_n: int = 200,
                 cols=None, min_ml_ratings: int = 200, personal_weight=_DEFAULT, pop_band=_DEFAULT):
    """Hide the N most recent ratings (no rewatches, no new releases), train on the rest, rank the whole
    eligible catalog, and see where the hidden films land. Hidden films count as unseen candidates."""
    import config
    cols = cols or FEATURE_SETS["CF (single center) + quality"]
    new_ids = config.new_release_ids(catalog)
    rated = user[user["rating"].notna() & user["tmdb_id"].notna()]
    eligible = rated[(rated["rewatches"].fillna(0) == 0) & ~rated["tmdb_id"].astype(int).isin(new_ids)]
    hidden = eligible.sort_values("rated_on").tail(n_hidden)
    train = user.drop(index=hidden.index)

    ranking, weights = recommend(cf, catalog, train, cols=cols, top=10**7, min_ml_ratings=min_ml_ratings,
                                 personal_weight=personal_weight, pop_band=pop_band)
    ranking["rank"] = np.arange(1, len(ranking) + 1)
    pool = ranking[["id", "title", "vote_average", "rank"]].copy()
    tmdb_rank = pool.sort_values(["vote_average", "id"], ascending=[False, True]).reset_index(drop=True)
    pool["tmdb_rank"] = pool["id"].map(pd.Series(np.arange(1, len(pool) + 1), index=tmdb_rank["id"]))

    h = hidden[["name", "year", "rating", "rated_on", "tmdb_id"]].copy()
    h["tmdb_id"] = h["tmdb_id"].astype(int)
    h = h.merge(pool.rename(columns={"id": "tmdb_id"})[["tmdb_id", "rank", "tmdb_rank"]], on="tmdb_id", how="left")
    h["in_pool"] = h["rank"].notna()
    n = len(pool)
    r = h[h["in_pool"]]
    summary = {
        "candidate films ranked": n,
        "hidden films": len(h),
        "hidden films rankable (in pool)": int(h["in_pool"].sum()),
        f"model: hidden films in top {top_n}": int((r["rank"] <= top_n).sum()),
        "model: median rank": float(r["rank"].median()),
        f"TMDB rating: hidden films in top {top_n}": int((r["tmdb_rank"] <= top_n).sum()),
        "TMDB rating: median rank": float(r["tmdb_rank"].median()),
        f"random: expected in top {top_n}": round(len(r) * top_n / n, 1),
        "random: expected median rank": round((n + 1) / 2),
    }
    return h.sort_values("rank"), summary, weights


# ---------------------------------------------------------------- bookshelf: recommendations per taste center


def bookshelf(cf: CF, catalog: pd.DataFrame, user: pd.DataFrame, per_shelf: int | None = 8, fit_quantile: float = 0.95,
              fit_weight: float = 0.5, min_stars: float | None = None, **recommend_kw):
    """One shelf per taste center.

    Shelf membership: a candidate film goes on the shelf of its nearest taste center, and only if it is among the
    closest (1 - fit_quantile) share of all candidates to that center, so every shelf stays on theme.
    Quality floor: predicted stars >= min_stars (default: the lower of the user's average for that cluster and overall).
    Order within a shelf: z(predicted stars) + fit_weight * z(fit to the shelf's center), so picks are both good
    (current recommendation model) and on theme.
    Returns (shelves DataFrame, shelf info list).
    """
    from collections import Counter
    import config
    ranking, _ = recommend(cf, catalog, user, top=10**7, **recommend_kw)
    tc = cf.taste_centers(config.apply_training_policy(user, catalog))
    centers = tc["centers"] / (np.linalg.norm(tc["centers"], axis=1, keepdims=True) + 1e-9)
    D = cf.item_dirs()[cf.item_index.loc[ranking["id"]].to_numpy()]
    sims = D @ centers.T                                            # candidate x center
    nearest = sims.argmax(1)
    thresholds = np.quantile(sims, fit_quantile, axis=0)
    ranking["shelf"] = nearest
    ranking["fit"] = sims[np.arange(len(sims)), nearest]
    on_theme = ranking["fit"].to_numpy() >= thresholds[nearest]

    # Describe each shelf from the user's own films in that cluster
    rated = user[user["rating"].notna() & user["tmdb_id"].notna()]
    rated = rated[rated["tmdb_id"].astype(int).isin(cf.item_index.index)].drop_duplicates("tmdb_id").reset_index(drop=True)
    rated = config.apply_training_policy(rated, catalog).reset_index(drop=True)
    rated = rated.iloc[: len(tc["labels"])].assign(center=tc["labels"][: len(rated)], above=tc["residuals"][: len(rated)])
    genres = catalog.set_index("id")["genres"]
    all_g = Counter(x for tid in rated["tmdb_id"].astype(int) for x in list(genres.get(tid, [])))
    info, shelves = [], []
    for c in range(tc["k"]):
        mine = rated[rated["center"] == c]
        # Name: the genres most over-represented in this cluster vs. the user's whole history (lift), min 5 films
        g = Counter(x for tid in mine["tmdb_id"].astype(int) for x in list(genres.get(tid, [])))
        lift = {n: (k / len(mine)) / (all_g[n] / len(rated)) for n, k in g.items() if k >= 5}
        name = " · ".join(sorted(lift, key=lift.get, reverse=True)[:2]) or f"Shelf {c + 1}"
        loved = mine.sort_values(["rating", "above"], ascending=False)["name"].head(4).tolist()
        info.append({"shelf": c, "name": name, "user_films": len(mine), "user_avg_rating": round(mine["rating"].mean(), 2),
                     "because_the_user_loved": loved})
        floor = min(mine["rating"].mean(), rated["rating"].mean()) if min_stars is None else min_stars  # >= what the user gives this kind of film, capped at the overall average
        cand = ranking[on_theme & (ranking["shelf"] == c) & (ranking["predicted_stars"] >= floor)].copy()
        z = lambda v: (v - v.mean()) / (v.std() + 1e-9)
        cand["shelf_score"] = z(cand["predicted_stars"]) + fit_weight * z(cand["fit"])
        picks = cand.sort_values("shelf_score", ascending=False)
        if per_shelf is not None:
            picks = picks.head(per_shelf)
        shelves.append(picks.assign(shelf_name=name))
    order = sorted(range(tc["k"]), key=lambda c: -info[c]["user_avg_rating"])   # best-loved taste first
    shelves = pd.concat([shelves[c] for c in order], ignore_index=True)
    return shelves, [info[c] for c in order]



# ---------------------------------------------------------------- the final 3-film suggestion


TIERS = (("hidden gem", 0.0), ("middle", 1 / 3), ("well-known", 2 / 3))   # lower edge, as a share of the sweet spot


def popularity_tier(cf: CF, tmdb_ids, catalog: pd.DataFrame, band_z=None) -> pd.Series:
    """Which third of the popularity sweet spot each film falls in (by popularity_z)."""
    import config
    lo, hi = band_z or config.POP_BAND_Z
    z = popularity_z(cf, catalog, tmdb_ids)
    pos = ((z - lo) / (hi - lo)).clip(0, 1 - 1e-9)                  # 0 = bottom of the band, 1 = top
    edges = [t[1] for t in TIERS]
    return pd.Series([TIERS[int(np.searchsorted(edges, v, side="right") - 1)][0] for v in pos], index=tmdb_ids)


def three_picks(cf: CF, catalog: pd.DataFrame, user: pd.DataFrame, shelf=None, shelves=None, info=None, **kw):
    """Final suggestion: 3 films from one shelf (taste center), one per third of the popularity sweet spot:
    a well-known pick (top third), a middle pick, and a hidden gem (bottom third). Each is the best-scoring film
    on the shelf in its tier; an empty tier borrows the best unused film from the nearest tier (flagged)."""
    if shelves is None:
        shelves, info = bookshelf(cf, catalog, user, per_shelf=None, **kw)
    if shelf is None:
        shelf = info[0]["shelf"]
    elif isinstance(shelf, str):
        shelf = next(i["shelf"] for i in info if i["name"] == shelf)
    pool = shelves[shelves["shelf"] == shelf].copy()
    pool["tier"] = popularity_tier(cf, pool["id"].to_numpy(), catalog).to_numpy()
    pool["popularity_z"] = popularity_z(cf, catalog, pool["id"].to_numpy()).to_numpy()
    pool["ml_ratings"] = pool["id"].map(pd.Series(cf.n_items_rated, index=cf.items)).astype(int)
    pool = pool.sort_values("shelf_score", ascending=False)
    names = [t[0] for t in TIERS]
    picks, used = [], set()
    for want in ("well-known", "middle", "hidden gem"):
        order = sorted(names, key=lambda t: abs(names.index(t) - names.index(want)))   # own tier first, then nearest
        for tier in order:
            c = pool[(pool["tier"] == tier) & ~pool["id"].isin(used)]
            if len(c):
                row = c.iloc[0].copy()
                row["slot"], row["borrowed_from"] = want, (None if tier == want else tier)
                picks.append(row); used.add(row["id"])
                break
    name = next(i["name"] for i in info if i["shelf"] == shelf)
    return pd.DataFrame(picks).assign(shelf_name=name).reset_index(drop=True)
