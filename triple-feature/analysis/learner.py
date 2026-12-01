"""Learn how much each signal matters for THIS user, from their ratings.

Nested cross-validation keeps it honest:
  outer fold  - hidden films we report on (same 5 folds as the v0 evaluation)
  inner folds - inside the outer training set, each film's signals are computed by a profile
                that didn't see it; the model is fit on those. Without this, kNN signals would
                find the film itself as its own nearest neighbor and the model would cheat.
"""

from __future__ import annotations

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingRegressor
from sklearn.linear_model import RidgeCV
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

from evaluation import _rated
from signals import SignalSpace, features_for

META = ["tmdb_id", "rating", "user_mean"]


def make_model(kind: str = "ridge"):
    if kind == "ridge":
        return make_pipeline(StandardScaler(), RidgeCV(alphas=np.logspace(-1, 4.5, 30)))
    if kind == "gbm":
        return HistGradientBoostingRegressor(max_depth=3, learning_rate=0.03, max_iter=300, min_samples_leaf=15,
                                             l2_regularization=1.0, random_state=0)
    raise ValueError(kind)


def _folds(user: pd.DataFrame, k: int, seed: int) -> list[pd.Index]:
    order = _rated(user).sample(frac=1, random_state=seed).index
    return np.array_split(order, k)


def oof_features(space: SignalSpace, user: pd.DataFrame, k: int = 5, seed: int = 0) -> pd.DataFrame:
    """Signals for every rated film, each computed by a profile that never saw that film."""
    return pd.concat([features_for(space, user.drop(index=f), user.loc[f]) for f in _folds(user, k, seed)],
                     ignore_index=True)


def fit(train_feats: pd.DataFrame, kind: str = "ridge", drop: list[str] | None = None):
    X = train_feats.drop(columns=META + (drop or []))
    y = train_feats["rating"] - train_feats["user_mean"]
    return make_model(kind).fit(X, y), list(X.columns)


def predict(model, cols: list[str], feats: pd.DataFrame) -> np.ndarray:
    """Raw preference (internal units: stars above/below your average)."""
    return model.predict(feats[cols])


def to_score10(raw: np.ndarray, ref_raw: np.ndarray) -> np.ndarray:
    """Match score out of 10 = share of the catalog this film beats, for this user.

    8.7 means a better match than 87% of catalog films. ref_raw is the model's output on a
    fixed random sample of ~3,000 catalog films scored with the same profile.
    """
    ref = np.sort(ref_raw)
    return np.round(10 * np.searchsorted(ref, raw) / len(ref), 1)


def ref_films(space: SignalSpace) -> pd.DataFrame:
    return pd.DataFrame({"tmdb_id": space.c["id"].to_numpy()[space.ref]})


def nested_cv(space: SignalSpace, dev: pd.DataFrame, k_outer: int = 5, k_inner: int = 5, seed: int = 0) -> list[dict]:
    """Returns one dict per outer fold with inner (training) and outer (test) feature tables."""
    folds = []
    for f in _folds(dev, k_outer, seed):
        train = dev.drop(index=f)
        folds.append({
            "inner": oof_features(space, train, k_inner, seed + 1),
            "outer": features_for(space, train, dev.loc[f]),
            "ref": features_for(space, train, ref_films(space)),  # catalog sample, for the /10 scale
        })
    return folds


def evaluate_folds(folds: list[dict], kind: str = "ridge", drop: list[str] | None = None) -> pd.DataFrame:
    """Out-of-fold match score (/10) for every dev film."""
    parts = []
    for fd in folds:
        model, cols = fit(fd["inner"], kind, drop)
        o = fd["outer"][["tmdb_id", "rating"]].copy()
        o["raw"] = predict(model, cols, fd["outer"])
        o["score10"] = to_score10(o["raw"].to_numpy(), predict(model, cols, fd["ref"]))
        parts.append(o)
    return pd.concat(parts, ignore_index=True)


def coefficients(folds: list[dict]) -> pd.DataFrame:
    """Ridge weights on standardized signals, averaged over outer folds (comparable across signals)."""
    rows = []
    for fd in folds:
        model, cols = fit(fd["inner"], "ridge")
        rows.append(pd.Series(model[-1].coef_, index=cols))
    c = pd.concat(rows, axis=1)
    return pd.DataFrame({"weight": c.mean(1), "sd_across_folds": c.std(1)}).sort_values("weight", key=np.abs, ascending=False)


FAMILY_PREFIXES = {
    "affinity (likes)": "part_affinity_",
    "aversion (dislikes)": "part_aversion_",
    "avoidance (never watch)": "part_avoidance_",
    "content kNN (reg_*)": "reg_",
    "text kNN (txt_*)": "txt_",
    "TMDB rec graph (rec_*)": "rec_",
    "quality / crowd": ("part_quality", "mean_rating", "part_credibility"),
    "comfort bands / era / hype": ("part_discovery", "band_", "qual_band", "bandg_", "year_z", "part_era",
                                   "runtime_dist", "pop_era", "hype"),
    "format flags": ("is_doc", "is_anim", "is_short"),
    "collab": ("part_collab",),
}


def family_ablation(folds: list[dict], metric, kind: str = "ridge") -> pd.DataFrame:
    """Refit without each signal family. Positive delta = better without it."""
    cols = [c for c in folds[0]["inner"].columns if c not in META]
    base = metric(evaluate_folds(folds, kind))
    rows = [{"family": "(all on)", "n_signals": len(cols), "spearman": base, "delta": 0.0}]
    for name, pref in FAMILY_PREFIXES.items():
        pref = (pref,) if isinstance(pref, str) else pref
        drop = [c for c in cols if c.startswith(pref)]
        if not drop:
            continue
        sc = metric(evaluate_folds(folds, kind, drop))
        rows.append({"family": f"without {name}", "n_signals": len(drop), "spearman": sc, "delta": sc - base})
    return pd.DataFrame(rows).sort_values("delta", ascending=False).reset_index(drop=True)


def score_metrics(ratings, score10, n_boot: int = 1000, seed: int = 0) -> dict:
    """How well a /10 match score lines up with the ratings you actually gave.

    spearman      rank agreement between score and your stars (0 = random, 1 = perfect)
    auc_love_vs_dislike  chance a film you loved (4.5-5) outscores one you disliked (<=2.5)
    avg score by star band  ideally rising steeply from left to right
    """
    r = np.asarray(ratings, float)
    s = np.asarray(score10, float)
    from evaluation import spearman
    rng = np.random.default_rng(seed)
    boots = [spearman(r[i], s[i]) for i in (rng.integers(0, len(r), len(r)) for _ in range(n_boot))]
    loved, disliked = s[r >= 4.5], s[r <= 2.5]
    auc = (np.mean([(a > b) + 0.5 * (a == b) for a in loved for b in disliked])
           if len(loved) and len(disliked) else np.nan)
    top = s >= np.quantile(s, 0.8)
    out = {
        "n": len(r),
        "spearman": spearman(r, s),
        "spearman_95ci": f"{np.nanpercentile(boots, 2.5):.2f} to {np.nanpercentile(boots, 97.5):.2f}",
        "auc_love_vs_dislike": auc,
        "top20%_avg_rating": r[top].mean(),
        "top20%_share_4plus": (r[top] >= 4).mean(),
    }
    for label, lo, hi in (("<=2.5", 0, 2.5), ("3-3.5", 3, 3.5), ("4", 4, 4), ("4.5-5", 4.5, 5)):
        band = s[(r >= lo) & (r <= hi)]
        out[f"avg_score_{label}"] = band.mean() if len(band) else np.nan
    return out


def recommend(space: SignalSpace, user: pd.DataFrame, top: int = 10, kind: str = "ridge",
              min_runtime: int = 40) -> pd.DataFrame:
    """Train on all of the user's ratings, score every unseen catalog film, return the best matches."""
    model, cols = fit(oof_features(space, user), kind)
    c = space.c
    seen = set(user["tmdb_id"].dropna().astype(int))
    import config
    cand = c[~c["id"].isin(seen) & (c["runtime"].fillna(0) >= min_runtime) & ~c["id"].isin(config.new_release_ids(c))]
    feats = features_for(space, user, pd.DataFrame({"tmdb_id": cand["id"].to_numpy()}))
    raw = predict(model, cols, feats)
    ref_raw = predict(model, cols, features_for(space, user, ref_films(space)))
    out = cand[["id", "title", "year", "directors", "genres", "vote_average", "vote_count"]].reset_index(drop=True)
    out["score10"] = to_score10(raw, ref_raw)
    out["raw"] = raw
    if kind == "ridge":
        scaler, ridge = model[0], model[-1]
        contrib = (feats[cols].to_numpy() - scaler.mean_) / scaler.scale_ * ridge.coef_
        names = np.array(cols)
        out["top_reasons"] = [", ".join(names[np.argsort(-row)[:3]]) for row in contrib]
    return out.sort_values("raw", ascending=False).head(top).reset_index(drop=True)


def cached(name: str, fn, *key_parts):
    """Run fn() once and reuse the result from data/<name>.pkl until the code or key_parts change."""
    import hashlib
    import pickle
    from pathlib import Path
    here = Path(__file__).parent
    code = b"".join((here / f).read_bytes() for f in ("signals.py", "learner.py", "scoring.py")
                    if (here / f).exists())
    key = hashlib.md5(code + repr(key_parts).encode()).hexdigest()
    path = here / "data" / f"{name}.pkl"
    if path.exists():
        k, v = pickle.load(path.open("rb"))
        if k == key:
            return v
    v = fn()
    pickle.dump((key, v), path.open("wb"), protocol=pickle.HIGHEST_PROTOCOL)
    return v


def blind_test(space: SignalSpace, user: pd.DataFrame, kind: str = "gbm") -> tuple[dict, pd.DataFrame]:
    """Final exam for the enjoyment model: train on all dev ratings, score the locked blind films."""
    import json
    from datetime import datetime
    import evaluation as ev
    dev, blind = ev.make_blind_split(user)
    model, cols = fit(oof_features(space, dev), kind)
    feats = features_for(space, dev, blind)
    ref = features_for(space, dev, ref_films(space))
    out = blind[["name", "year", "rating"]].reset_index(drop=True)
    out["raw"] = predict(model, cols, feats)
    out["score10"] = to_score10(out["raw"].to_numpy(), predict(model, cols, ref))
    rep = score_metrics(out["rating"], out["score10"])
    with ev.BLIND_LOG.open("a", encoding="utf-8") as f:
        f.write(json.dumps({"at": datetime.now().isoformat(), "version": "v1", "kind": kind,
                            "spearman": float(rep["spearman"])}) + "\n")
    return rep, out.sort_values("raw", ascending=False).reset_index(drop=True)
