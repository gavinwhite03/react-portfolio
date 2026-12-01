"""v0 scoring: how much will this user like each catalog film?

1. Weight each film the user has logged (ratings centered on *their* average).
2. Learn an affinity for every feature value (genre, keyword, director, cast...) as a
   shrunk average of those weights, so one 5-star film doesn't make a director a favorite.
3. Score every unseen catalog film with one column per signal, then combine them with
   WEIGHTS. Every component is kept so we can inspect and tune it.

Everything here is deliberately simple and transparent; it's the baseline we iterate on.
"""

from __future__ import annotations

import numpy as np
import pandas as pd

# feature column -> (prior strength k, max values per film to consider)
FEATURES = {
    "genres": (5, 10),
    "keywords": (3, 30),
    "directors": (2, 3),
    "writers": (2, 5),
    "cast": (3, 10),
    "cinematographers": (2, 2),
    "composers": (2, 2),
    "countries": (5, 5),
    "original_language": (5, 1),
    "decade": (5, 1),
}

WEIGHTS = {
    "genres": 1.0,
    "keywords": 1.5,
    "directors": 1.0,
    "writers": 0.5,
    "cast": 0.7,
    "cinematographers": 0.3,
    "composers": 0.2,
    "countries": 0.4,
    "original_language": 0.4,
    "decade": 0.5,
    "popularity_fit": 0.6,
    "quality": 1.0,       # multiplied by the user's quality sensitivity (see build_profile)
    "runtime_fit": 0.2,
    "watchlist": 1.0,
}


# ---------------------------------------------------------------- user weights


def film_weights(user: pd.DataFrame) -> pd.Series:
    """How strongly each logged film says 'more like this' (+) or 'less like this' (-)."""
    r = user["rating"]
    mean, std = r.mean(), r.std()
    if not np.isfinite(std) or std == 0:
        std = 1.0
    w = ((r - mean) / std).fillna(0.0)
    w = w + np.where(user["liked"], np.where(r.isna(), 0.6, 0.25), 0.0)
    w = w + 0.3 * np.minimum(user["rewatches"], 3)
    return w


# ---------------------------------------------------------------- features


def prepare_catalog(catalog: pd.DataFrame) -> pd.DataFrame:
    c = catalog.copy()
    c["decade"] = (c["year"] // 10 * 10).astype("Int64").astype(str)
    c["log_votes"] = np.log10(c["vote_count"].clip(lower=1))
    # Bayesian average: pulls films with few votes toward the global mean.
    m, C = 500, c["vote_average"].mean()
    v, R = c["vote_count"], c["vote_average"]
    c["bayes_rating"] = (v * R + m * C) / (v + m)
    return c


def _as_list(x, limit):
    if isinstance(x, (list, np.ndarray)):
        return list(x)[:limit]
    if x is None or (isinstance(x, float) and np.isnan(x)):
        return []
    return [x]


def feature_affinities(seen: pd.DataFrame, weights: pd.Series, col: str, k: float, limit: int) -> pd.DataFrame:
    """Shrunk mean of film weights per feature value: sum(w) / (n + k)."""
    rows = [(v, w) for vals, w in zip(seen[col], weights) for v in _as_list(vals, limit)]
    if not rows:
        return pd.DataFrame(columns=["value", "n", "sum_w", "affinity"])
    df = pd.DataFrame(rows, columns=["value", "w"])
    g = df.groupby("value")["w"].agg(n="size", sum_w="sum").reset_index()
    g["affinity"] = g["sum_w"] / (g["n"] + k)
    return g.sort_values("affinity", ascending=False).reset_index(drop=True)


# ---------------------------------------------------------------- profile


def build_profile(user: pd.DataFrame, catalog: pd.DataFrame) -> dict:
    """Everything we learn about the user from the films they've logged."""
    seen = user[user["in_catalog"]].merge(catalog, left_on="tmdb_id", right_on="id", suffixes=("_lb", ""))
    if seen.empty:
        raise ValueError("None of this user's films matched the catalog. Check the catalog build and the export.")
    w = film_weights(seen).reset_index(drop=True)
    seen = seen.reset_index(drop=True)

    affinities = {col: feature_affinities(seen, w, col, k, lim) for col, (k, lim) in FEATURES.items()}

    rated = seen.dropna(subset=["rating"])
    # Does this user agree with the crowd? Correlation of their stars with TMDB's rating.
    quality_corr = rated["rating"].corr(rated["vote_average"]) if len(rated) >= 10 else 0.3

    pos = w.clip(lower=0) + 0.1  # what they liked, plus a little of everything they watched
    return {
        "n_logged": len(user),
        "n_matched": len(seen),
        "n_rated": len(rated),
        "mean_rating": user["rating"].mean(),
        "affinities": affinities,
        "quality_sensitivity": float(np.clip(quality_corr if np.isfinite(quality_corr) else 0.3, 0, 1)),
        "pop_mean": float(np.average(seen["log_votes"], weights=pos)),
        "pop_std": float(max(seen["log_votes"].std(), 0.3)),
        "runtime_mean": float(np.average(seen["runtime"].fillna(seen["runtime"].median()), weights=pos)),
        "runtime_std": float(max(seen["runtime"].std(), 15)),
        "seen_ids": set(user["tmdb_id"].dropna().astype(int)),
        "watchlist": user[user["on_watchlist"]],
    }


# ---------------------------------------------------------------- scoring


def _feature_score(values: pd.Series, aff: pd.DataFrame, limit: int) -> np.ndarray:
    """Mean affinity of a film's known feature values, scaled by how many were known."""
    lookup = dict(zip(aff["value"], aff["affinity"]))
    out = np.zeros(len(values))
    for i, vals in enumerate(values):
        hits = [lookup[v] for v in _as_list(vals, limit) if v in lookup]
        if hits:
            # mean, damped when only one or two values are known
            out[i] = np.sum(hits) / (len(hits) + 1)
    return out


def _z(x: np.ndarray) -> np.ndarray:
    s = np.nanstd(x)
    return (x - np.nanmean(x)) / s if s > 0 else np.zeros_like(x)


def compute_components(catalog: pd.DataFrame, profile: dict) -> pd.DataFrame:
    """One column per signal for every catalog film, z-scored over the whole catalog.

    Seen films are NOT removed here, so the same numbers serve both recommending
    (filter afterwards) and testing (compare a seen film's score with its real rating).
    """
    c = catalog.reset_index(drop=True)
    comps = pd.DataFrame(index=c.index)
    for col, (_, lim) in FEATURES.items():
        comps[col] = _z(_feature_score(c[col], profile["affinities"][col], lim))
    comps["popularity_fit"] = _z(-np.abs((c["log_votes"] - profile["pop_mean"]) / profile["pop_std"]).to_numpy())
    comps["quality"] = _z(c["bayes_rating"].to_numpy()) * profile["quality_sensitivity"]
    rt = c["runtime"].fillna(profile["runtime_mean"])
    comps["runtime_fit"] = _z(-np.abs((rt - profile["runtime_mean"]) / profile["runtime_std"]).to_numpy())
    wl = profile["watchlist"]
    comps["watchlist"] = c["id"].isin(wl["tmdb_id"].dropna().astype(int)).astype(float) * 2.0
    comps.insert(0, "id", c["id"].to_numpy())
    return comps


def combine(comps: pd.DataFrame, weights: dict | None = None) -> pd.Series:
    """Weighted sum of signal columns (accepts plain or s_-prefixed column names)."""
    weights = {**WEIGHTS, **(weights or {})}
    total = 0.0
    for k, w in weights.items():
        col = k if k in comps.columns else f"s_{k}"
        if col in comps.columns and w:
            total = total + comps[col] * w
    return total


def score_catalog(catalog: pd.DataFrame, profile: dict, weights: dict | None = None,
                  exclude_seen: bool = True) -> pd.DataFrame:
    comps = compute_components(catalog, profile)
    c = catalog.reset_index(drop=True)
    out = pd.concat([c[["id", "title", "year", "genres", "directors", "vote_average", "vote_count", "runtime"]],
                     comps.drop(columns="id").add_prefix("s_")], axis=1)
    out["score"] = combine(comps, weights)
    out["percentile"] = out["score"].rank(pct=True) * 100
    if exclude_seen:
        out = out[~out["id"].isin(profile["seen_ids"])]
    return out.sort_values("score", ascending=False).reset_index(drop=True)


def explain(row: pd.Series, top: int = 3) -> list[str]:
    s = {k[2:]: row[k] * WEIGHTS.get(k[2:], 0) for k in row.index if k.startswith("s_")}
    return [f"{k} {v:+.2f}" for k, v in sorted(s.items(), key=lambda kv: -kv[1])[:top]]


# ---------------------------------------------------------------- evaluation


def spearman(a, b) -> float:
    """Rank correlation without needing scipy. Accepts Series or arrays."""
    a, b = pd.Series(np.asarray(a, float)), pd.Series(np.asarray(b, float))
    return a.rank().corr(b.rank())


