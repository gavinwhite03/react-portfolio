"""v1 signals: ~90 features per (user, film), modeled on a production recommender's signal list.

Families
  part_affinity_<f>   how much you LIKE films with this feature value (positive evidence only)
  part_aversion_<f>   how much you DISLIKE them (negative evidence only)
  part_avoidance_<f>  how much you watch this value compared with its catalog base rate (no ratings needed)
  part_* (misc)       quality, credibility, discovery, era, format, collab
  band_* / pop_*      comfort-zone bands for popularity/quality, popularity relative to era, hype
  reg_*               item-kNN on your ratings using content similarity (genres, keywords, people...)
  txt_*               the same kNN using plot-text similarity (TF-IDF of overview + tagline)
  rec_*               TMDB's recommendation graph (collaborative, from TMDB users) vs. your ratings

No signal is z-scored against the catalog: the learner standardizes using training rows only.
"""

from __future__ import annotations

import numpy as np
import pandas as pd
import scipy.sparse as sp
from sklearn.cluster import MiniBatchKMeans
from sklearn.feature_extraction.text import TfidfTransformer, TfidfVectorizer
from sklearn.preprocessing import MultiLabelBinarizer, normalize

from scoring import film_weights

# family -> (prior strength k, weight inside the content-similarity vector)
FAMILIES = {
    "genre": (5, 1.0),
    "keyword": (3, 1.5),
    "mg_cluster": (4, 0.0),   # keyword clusters ("microgenres"), derived below
    "director": (2, 1.0),
    "cast": (3, 0.8),
    "writer": (2, 0.6),
    "company": (3, 0.4),
    "collection": (1, 1.0),
    "language": (5, 0.5),
    "country": (5, 0.3),
    "decade": (5, 0.5),
    "runtime": (5, 0.3),
    "certification": (5, 0.2),
}
AVOIDANCE = ["genre", "mg_cluster", "decade", "company", "language", "country", "certification"]
N_CLUSTERS = 80
RUNTIME_BINS = [0, 60, 90, 105, 120, 140, 170, 10_000]
RUNTIME_LABELS = ["<60", "60-90", "90-105", "105-120", "120-140", "140-170", "170+"]


def _lists(s: pd.Series, limit: int | None = None) -> list[list[str]]:
    out = []
    for v in s:
        if isinstance(v, (list, np.ndarray)):
            out.append([str(x) for x in list(v)[:limit]])
        elif v is None or (isinstance(v, float) and np.isnan(v)):
            out.append([])
        else:
            out.append([str(v)])
    return out


class SignalSpace:
    """Everything about the catalog that doesn't depend on the user. Build once."""

    def __init__(self, catalog: pd.DataFrame, enrich: pd.DataFrame | None = None, seed: int = 0):
        c = catalog.reset_index(drop=True).copy()
        if enrich is not None:
            c = c.merge(enrich, on="id", how="left")
        for col in ("rec_ids", "cert_us"):
            if col not in c:
                c[col] = None
        self.c = c
        self.n = len(c)
        self.idx = pd.Series(np.arange(self.n), index=c["id"])

        rt = pd.cut(c["runtime"].fillna(100), RUNTIME_BINS, labels=RUNTIME_LABELS, right=False).astype(str)
        raw = {
            "genre": _lists(c["genres"]),
            "keyword": _lists(c["keywords"], 30),
            "director": _lists(c["directors"], 3),
            "cast": _lists(c["cast"], 8),
            "writer": _lists(c["writers"], 5),
            "company": _lists(c["companies"], 5),
            "collection": _lists(c["collection"]),
            "language": _lists(c["original_language"]),
            "country": _lists(c["countries"], 5),
            "decade": _lists(c["decade"]),
            "runtime": _lists(rt),
            "certification": _lists(c["cert_us"].fillna("NR")),
        }
        self.F: dict[str, sp.csr_matrix] = {}
        for fam, lists in raw.items():
            self.F[fam] = MultiLabelBinarizer(sparse_output=True).fit_transform(lists).tocsr().astype(np.float32)

        # Microgenres: cluster films by their keyword profile.
        kw = normalize(TfidfTransformer().fit_transform(self.F["keyword"]))
        has_kw = np.asarray(self.F["keyword"].sum(1)).ravel() > 0
        labels = np.full(self.n, -1)
        km = MiniBatchKMeans(n_clusters=N_CLUSTERS, random_state=seed, n_init=3, batch_size=4096)
        labels[has_kw] = km.fit_predict(kw[has_kw])
        rows = np.where(labels >= 0)[0]
        self.F["mg_cluster"] = sp.csr_matrix((np.ones(len(rows), np.float32), (rows, labels[rows])),
                                             shape=(self.n, N_CLUSTERS))
        self.base_rate = {f: np.asarray(self.F[f].mean(0)).ravel() for f in AVOIDANCE}
        self.n_values = {f: np.asarray(self.F[f].sum(1)).ravel() for f in self.F}

        # Content vector: per-family TF-IDF, family-weighted, then L2-normalized.
        blocks = [normalize(TfidfTransformer().fit_transform(self.F[f])) * w for f, (_, w) in FAMILIES.items() if w > 0]
        self.X_item = normalize(sp.hstack(blocks).tocsr())

        # Text vector: plot overview + tagline.
        text = (c["overview"].fillna("") + " " + c["tagline"].fillna("")).str.strip()
        self.X_txt = normalize(TfidfVectorizer(stop_words="english", min_df=2, max_features=60_000,
                                               sublinear_tf=True, ngram_range=(1, 2)).fit_transform(text))

        # TMDB recommendation graph: R[i, j] = 1 if film i recommends film j.
        r_rows, r_cols = [], []
        for i, recs in enumerate(c["rec_ids"]):
            if isinstance(recs, (list, np.ndarray)):
                for rid in recs:
                    j = self.idx.get(rid)
                    if j is not None:
                        r_rows.append(i)
                        r_cols.append(j)
        self.R = sp.csr_matrix((np.ones(len(r_rows), np.float32), (r_rows, r_cols)), shape=(self.n, self.n))
        self.has_recs = len(r_rows) > 0

        # Film-level numbers.
        self.year = c["year"].fillna(c["year"].median()).to_numpy(float)
        self.log_votes = c["log_votes"].to_numpy(float)
        self.bayes = c["bayes_rating"].to_numpy(float)
        self.vote_avg = c["vote_average"].to_numpy(float)
        self.runtime = c["runtime"].fillna(100).to_numpy(float)
        genres = raw["genre"]
        self.is_doc = np.array(["Documentary" in g for g in genres], float)
        self.is_anim = np.array(["Animation" in g for g in genres], float)
        self.is_short = (self.runtime < 60).astype(float)
        # Popularity relative to films from the same year, and current buzz vs. all-time votes.
        self.pop_era = c.groupby("year")["log_votes"].rank(pct=True).fillna(0.5).to_numpy(float)
        pop_pct = c["popularity"].rank(pct=True).to_numpy(float)
        self.hype = pop_pct - c["vote_count"].rank(pct=True).to_numpy(float)
        self.ref = np.random.default_rng(seed).choice(self.n, size=min(3000, self.n), replace=False)


# ---------------------------------------------------------------- per-user profile


class UserSignals:
    """Learned from a user's (training) history; computes signals for any films."""

    def __init__(self, space: SignalSpace, user: pd.DataFrame):
        self.s = space
        u = user[user["in_catalog"]].copy()
        u["i"] = space.idx.loc[u["tmdb_id"].astype(int)].to_numpy()
        u = u.drop_duplicates("i").reset_index(drop=True)
        self.u = u
        self.w = film_weights(u).to_numpy(float)
        rated = u["rating"].notna().to_numpy()
        self.mean = float(u.loc[rated, "rating"].mean())
        self.ri = u.loc[rated, "i"].to_numpy()
        self.rc = (u.loc[rated, "rating"] - self.mean).to_numpy(float)
        self.seen = u["i"].to_numpy()
        self.neg = self.ri[self.rc <= -0.75]
        self.wl = u.loc[u["on_watchlist"], "i"].to_numpy()
        self.watched = u.loc[u["watched"].astype(bool), "i"].to_numpy()  # rated or not; excludes watchlist

        # Feature-value affinities from the films the user has seen.
        self.aff, self.avr, self.avoid = {}, {}, {}
        for fam, (k, _) in FAMILIES.items():
            Fs = space.F[fam][self.seen]
            n_v = np.asarray(Fs.sum(0)).ravel()
            pos = Fs.T @ np.clip(self.w, 0, None)
            neg = Fs.T @ np.clip(self.w, None, 0)
            self.aff[fam] = pos / (n_v + k)
            self.avr[fam] = neg / (n_v + k)
            if fam in AVOIDANCE:
                expected = space.base_rate[fam] * len(self.seen)
                self.avoid[fam] = np.log((n_v + 1) / (expected + 1))

        # Comfort zones (weighted toward films they liked).
        pw = np.clip(self.w, 0, None) + 0.1
        self.pop_mu = np.average(space.log_votes[self.seen], weights=pw)
        self.pop_sd = max(space.log_votes[self.seen].std(), 0.3)
        self.q_mu = np.average(space.bayes[self.seen], weights=pw)
        self.q_sd = max(space.bayes[self.seen].std(), 0.3)
        self.yr_mu = np.average(space.year[self.seen], weights=pw)
        self.yr_sd = max(space.year[self.seen].std(), 5)
        self.rt_mu = np.average(space.runtime[self.seen], weights=pw)

        # Collab: director + cast pairs from rated films.
        self.D_r = space.F["director"][self.ri]
        self.C_r = space.F["cast"][self.ri]

    # -------------------------------------------------------------- helpers

    @staticmethod
    def _mean_over_values(F: sp.csr_matrix, vec: np.ndarray, damp: float = 1.0) -> np.ndarray:
        cnt = np.asarray((F != 0).sum(1)).ravel()
        tot = F @ vec
        return tot / (cnt + damp)

    def _knn(self, S: np.ndarray, vals: np.ndarray, k: int) -> np.ndarray:
        """Similarity-weighted mean of `vals` over each row's top-k neighbors."""
        if S.shape[1] == 0:
            return np.zeros(S.shape[0])
        k = min(k, S.shape[1])
        top = np.argpartition(-S, k - 1, axis=1)[:, :k]
        s = np.take_along_axis(S, top, 1).clip(min=0)
        v = vals[top]
        return (s * v).sum(1) / (s.sum(1) + 1e-3)

    @staticmethod
    def _topk_mean(S: np.ndarray, k: int) -> np.ndarray:
        if S.shape[1] == 0:
            return np.zeros(S.shape[0])
        k = min(k, S.shape[1])
        return -np.sort(-S, axis=1)[:, :k].mean(1)

    # -------------------------------------------------------------- signals

    def compute(self, idx: np.ndarray, with_pct: bool = True) -> pd.DataFrame:
        s, out = self.s, {}
        idx = np.asarray(idx)

        for fam in FAMILIES:
            F = s.F[fam][idx]
            out[f"part_affinity_{fam}"] = self._mean_over_values(F, self.aff[fam])
            out[f"part_aversion_{fam}"] = self._mean_over_values(F, self.avr[fam])
        for fam in AVOIDANCE:
            out[f"part_avoidance_{fam}"] = self._mean_over_values(s.F[fam][idx], self.avoid[fam])

        out["part_quality"] = s.bayes[idx] - 6.5
        out["mean_rating"] = s.vote_avg[idx]
        out["part_credibility"] = s.log_votes[idx]
        out["part_discovery"] = (self.pop_mu - s.log_votes[idx]) / self.pop_sd
        z_pop = (s.log_votes[idx] - self.pop_mu) / self.pop_sd
        out["band_core"] = (np.abs(z_pop) <= 0.5).astype(float)
        out["band_wide"] = (np.abs(z_pop) <= 1.5).astype(float)
        out["band_low"] = (z_pop < -1.5).astype(float)
        out["band_high"] = (z_pop > 1.5).astype(float)
        z_q = (s.bayes[idx] - self.q_mu) / self.q_sd
        out["qual_band"] = -np.abs(z_q)
        out["bandg_tight"] = (np.abs(z_q) <= 0.5).astype(float)
        out["bandg_loose"] = (np.abs(z_q) <= 1.5).astype(float)
        out["year_z"] = (s.year[idx] - self.yr_mu) / self.yr_sd
        out["part_era"] = -np.abs(out["year_z"])
        out["runtime_dist"] = -np.abs(s.runtime[idx] - self.rt_mu) / 30
        out["pop_era"] = s.pop_era[idx]
        out["hype"] = s.hype[idx]
        out["is_doc"], out["is_anim"], out["is_short"] = s.is_doc[idx], s.is_anim[idx], s.is_short[idx]

        # Collab: rated films sharing a director AND a cast member with the target.
        both = (s.F["director"][idx] @ self.D_r.T).multiply(s.F["cast"][idx] @ self.C_r.T > 0)
        both = (both > 0).astype(np.float32)
        cnt = np.asarray(both.sum(1)).ravel()
        out["part_collab"] = (both @ self.rc) / (cnt + 1)
        out["part_collab_n"] = cnt

        # kNN on content similarity (reg_*) and text similarity (txt_*).
        for name, X in (("reg", s.X_item), ("txt", s.X_txt)):
            S = (X[idx] @ X[self.ri].T).toarray()
            for k in (1, 3, 10, 25):
                out[f"{name}_knn{k}"] = self._knn(S, self.rc, k)
            out[f"{name}_cen"] = (S.clip(min=0) @ self.rc) / (S.clip(min=0).sum(1) + 1e-3)
            out[f"{name}_load"] = self._topk_mean(S, 10)
            Sn = (X[idx] @ X[self.neg].T).toarray() if len(self.neg) else np.zeros((len(idx), 0))
            out[f"{name}_knn_neg3"] = self._topk_mean(Sn, 3)
            out[f"{name}_knn_neg10"] = self._topk_mean(Sn, 10)
            if len(self.wl):
                Sw = (X[idx] @ X[self.wl].T).toarray()
                out[f"{name}_wl_max"] = Sw.max(1)
                cen = normalize(np.asarray(X[self.wl].mean(0)))
                out[f"{name}_wl_cos"] = np.asarray(X[idx] @ cen.T).ravel()
            else:
                out[f"{name}_wl_max"] = out[f"{name}_wl_cos"] = np.zeros(len(idx))
            # Similarity to anything you've watched, liked or not: "is this the kind of film you pick?"
            Sv = (X[idx] @ X[self.watched].T).toarray() if len(self.watched) else np.zeros((len(idx), 0))
            out[f"{name}_seen_max"] = Sv.max(1) if Sv.shape[1] else np.zeros(len(idx))
            out[f"{name}_seen_top10"] = self._topk_mean(Sv, 10)

        # TMDB recommendation graph (collaborative proxy for iALS).
        if s.has_recs:
            Rin = s.R[self.ri][:, idx].T.tocsr()   # target x rated: rated film recommends target
            n_in = np.asarray(Rin.sum(1)).ravel()
            out["rec_in_mean"] = (Rin @ self.rc) / (n_in + 1)
            out["rec_in_pos"] = Rin @ (self.rc > 0).astype(float)
            out["rec_in_neg"] = Rin @ (self.rc < 0).astype(float)
            Rout = s.R[idx][:, self.ri]            # target recommends rated film
            n_out = np.asarray(Rout.sum(1)).ravel()
            out["rec_out_mean"] = (Rout @ self.rc) / (n_out + 1)
            out["rec_n"] = n_in + n_out
            out["rec_wl"] = (np.asarray(s.R[self.wl][:, idx].sum(0)).ravel() if len(self.wl)
                             else np.zeros(len(idx)))
            # How many films you've watched recommend this one / are recommended by it.
            out["rec_seen_in"] = np.asarray(s.R[self.watched][:, idx].sum(0)).ravel()
            out["rec_seen_out"] = np.asarray(s.R[idx][:, self.watched].sum(1)).ravel()

        df = pd.DataFrame(out)
        if with_pct:
            ref = self.compute(s.ref, with_pct=False)
            for col in [c for c in df.columns if c.startswith(("reg_knn", "txt_knn", "rec_in_mean"))]:
                df[f"{col}_pct"] = np.searchsorted(np.sort(ref[col].to_numpy()), df[col].to_numpy()) / len(ref)
        return df


def load_space(catalog: pd.DataFrame, enrich: pd.DataFrame | None, cache: str = "data/space.pkl") -> SignalSpace:
    """Build the SignalSpace once and reuse it from disk until the catalog or enrichment changes."""
    import hashlib
    import pickle
    from pathlib import Path

    key = hashlib.md5(np.asarray(catalog["id"]).tobytes()
                      + str(0 if enrich is None else len(enrich)).encode()).hexdigest()
    p = Path(cache)
    if p.exists():
        stored_key, space = pickle.load(p.open("rb"))
        if stored_key == key:
            return space
    space = SignalSpace(catalog, enrich)
    pickle.dump((key, space), p.open("wb"), protocol=pickle.HIGHEST_PROTOCOL)
    return space


def features_for(space: SignalSpace, train: pd.DataFrame, films: pd.DataFrame) -> pd.DataFrame:
    """Signals for `films` (rows with tmdb_id, and rating if known) from a profile learned on `train`."""
    us = UserSignals(space, train)
    idx = space.idx.loc[films["tmdb_id"].astype(int)].to_numpy()
    X = us.compute(idx)
    X.insert(0, "tmdb_id", films["tmdb_id"].astype(int).to_numpy())
    X.insert(1, "rating", films["rating"].to_numpy(float) if "rating" in films else np.nan)
    X.insert(2, "user_mean", us.mean)
    return X
