"""Honest evaluation of the scoring: does a film's score predict how you actually rated it?

Protocol
  1. Lock away a BLIND TEST set of rated films once (saved to data/blind_test.json).
     Nothing about those films (rating, like, rewatches, review) is visible while tuning.
  2. Tune on the remaining DEV films with k-fold cross-validation: each fold is hidden in
     turn, the profile is learned from the rest, and the hidden films are scored.
     Seen films are NOT excluded when scoring: we compare each hidden film's predicted
     score with how you actually rated it.
  3. Scores become predicted stars through a straight line fitted on dev only.
  4. Run the blind test only once you're done tuning. Every run is logged to
     data/blind_test_runs.log, so it's obvious if the test set is being overused.
"""

from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path

import numpy as np
import pandas as pd

from scoring import WEIGHTS, build_profile, compute_components, combine, spearman

DATA = Path(__file__).parent / "data"
BLIND_FILE = DATA / "blind_test.json"
BLIND_LOG = DATA / "blind_test_runs.log"


def _rated(user: pd.DataFrame) -> pd.DataFrame:
    return user[user["in_catalog"] & user["rating"].notna()]


# ---------------------------------------------------------------- split


def make_blind_split(user: pd.DataFrame, frac: float = 0.2, seed: int = 2026, mode: str = "random",
                     path: Path | None = None) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Return (dev_user, test_films). The split is created once, then reused on every call.

    mode="random": a random 20% of rated films.
    mode="recent": the 20% most recently rated films (predict the future from the past).
    Delete data/blind_test.json to make a new split (only do this for a fresh start).
    """
    rated = _rated(user)
    path = path or BLIND_FILE
    if path.exists():
        test_ids = set(json.loads(path.read_text())["tmdb_ids"])
    else:
        n = max(1, int(round(len(rated) * frac)))
        test = rated.sort_values("rated_on").tail(n) if mode == "recent" else rated.sample(n=n, random_state=seed)
        test_ids = {int(i) for i in test["tmdb_id"]}
        path.parent.mkdir(exist_ok=True)
        path.write_text(json.dumps({"mode": mode, "seed": seed, "created": datetime.now().isoformat(),
                                    "tmdb_ids": sorted(test_ids)}, indent=1))
    is_test = user["tmdb_id"].isin(test_ids)
    # The whole row is removed from dev, so the test film's like, rewatches and review are hidden too.
    return user[~is_test].copy(), user[is_test & user["rating"].notna()].copy()


# ---------------------------------------------------------------- scoring held-out films


def score_heldout(train: pd.DataFrame, catalog: pd.DataFrame, heldout: pd.DataFrame) -> pd.DataFrame:
    """Learn a profile from `train`, return signal columns (s_*) for the `heldout` films."""
    comps = compute_components(catalog, build_profile(train, catalog))  # no seen-film exclusion
    t = heldout[["tmdb_id", "name", "year", "rating"]].merge(comps, left_on="tmdb_id", right_on="id")
    return t.drop(columns="id").rename(columns={c: f"s_{c}" for c in comps.columns if c != "id"})


def cv_components(dev_user: pd.DataFrame, catalog: pd.DataFrame, k: int = 5, seed: int = 0) -> pd.DataFrame:
    """Out-of-fold signals for every rated dev film: each scored by a profile that never saw it.

    Signals don't depend on WEIGHTS, so compute this once and try any weights instantly.
    """
    order = _rated(dev_user).sample(frac=1, random_state=seed).index
    parts = [score_heldout(dev_user.drop(index=f), catalog, dev_user.loc[f]) for f in np.array_split(order, k)]
    return pd.concat(parts, ignore_index=True)


# ---------------------------------------------------------------- metrics


def fit_calibration(scores, ratings) -> tuple[float, float]:
    b, a = np.polyfit(np.asarray(scores, float), np.asarray(ratings, float), 1)
    return a, b


def to_stars(scores, calib) -> np.ndarray:
    a, b = calib
    return np.clip(a + b * np.asarray(scores, float), 0.5, 5.0)


def metrics(ratings, scores, calib, n_boot: int = 1000, seed: int = 0) -> dict:
    ratings, scores = np.asarray(ratings, float), np.asarray(scores, float)
    pred = to_stars(scores, calib)
    rng = np.random.default_rng(seed)
    boots = [spearman(ratings[i], scores[i])
             for i in (rng.integers(0, len(ratings), len(ratings)) for _ in range(n_boot))]
    top = scores >= np.quantile(scores, 0.8)
    return {
        "n": len(ratings),
        "spearman": spearman(ratings, scores),
        "spearman_95ci": f"{np.nanpercentile(boots, 2.5):.2f} to {np.nanpercentile(boots, 97.5):.2f}",
        "mae_stars": np.mean(np.abs(pred - ratings)),
        "rmse_stars": np.sqrt(np.mean((pred - ratings) ** 2)),
        "top20%_avg_rating": ratings[top].mean(),
        "top20%_share_4plus": (ratings[top] >= 4).mean(),
    }


def report(scored: pd.DataFrame, catalog: pd.DataFrame, weights: dict | None = None,
           calib_from: pd.DataFrame | None = None) -> pd.DataFrame:
    """Model vs. two baselines. The model has to beat both to be worth anything.

    Calibration (score -> stars) is fitted on `calib_from` (dev OOF), never on the set being scored.
    """
    calib_from = scored if calib_from is None else calib_from
    tmdb = catalog.set_index("id")["vote_average"]
    model_cal = fit_calibration(combine(calib_from, weights), calib_from["rating"])
    crowd_cal = fit_calibration(tmdb.loc[calib_from["tmdb_id"]], calib_from["rating"])
    mean = calib_from["rating"].mean()
    r = scored["rating"].to_numpy(float)
    return pd.DataFrame({
        "model": metrics(r, combine(scored, weights), model_cal),
        "baseline: TMDB rating": metrics(r, tmdb.loc[scored["tmdb_id"]].to_numpy(), crowd_cal),
        "baseline: your average": {"n": len(r), "spearman": np.nan, "spearman_95ci": "",
                                   "mae_stars": np.mean(np.abs(r - mean)),
                                   "rmse_stars": np.sqrt(np.mean((r - mean) ** 2)),
                                   "top20%_avg_rating": np.nan, "top20%_share_4plus": np.nan},
    }).T


def ablation(oof: pd.DataFrame, weights: dict | None = None) -> pd.DataFrame:
    """Switch each signal off, on dev OOF only.

    d_spearman > 0 means the model is better WITHOUT that signal.
    alone = how well that signal predicts your ratings by itself.
    """
    w = {**WEIGHTS, **(weights or {})}
    base = spearman(oof["rating"], combine(oof, w))
    rows = [{"signal": "(all on)", "spearman": base, "d_spearman": 0.0, "alone": np.nan}]
    for k in w:
        if f"s_{k}" in oof.columns and k != "watchlist":
            sp = spearman(oof["rating"], combine(oof, {**w, k: 0}))
            rows.append({"signal": f"without {k}", "spearman": sp, "d_spearman": sp - base,
                         "alone": spearman(oof["rating"], oof[f"s_{k}"])})
    return pd.DataFrame(rows).sort_values("d_spearman", ascending=False).reset_index(drop=True)


def film_table(scored: pd.DataFrame, weights: dict | None, calib) -> pd.DataFrame:
    """Per film: your rating vs. predicted stars, and which signals pushed it up or down."""
    w = {**WEIGHTS, **(weights or {})}
    out = scored[["name", "year", "rating"]].copy()
    out["predicted"] = np.round(to_stars(combine(scored, w), calib) * 2) / 2
    out["error"] = out["predicted"] - out["rating"]
    sig = [c for c in scored.columns if c.startswith("s_")]
    contrib = scored[sig].mul([w.get(c[2:], 0) for c in sig], axis=1)
    out["pushed up by"] = [", ".join(f"{c[2:]} {v:+.1f}" for c, v in r.nlargest(2).items()) for _, r in contrib.iterrows()]
    out["pushed down by"] = [", ".join(f"{c[2:]} {v:+.1f}" for c, v in r.nsmallest(2).items()) for _, r in contrib.iterrows()]
    return out.sort_values("error", key=np.abs, ascending=False).reset_index(drop=True)


# ---------------------------------------------------------------- the final exam


def blind_test(user: pd.DataFrame, catalog: pd.DataFrame, weights: dict | None = None,
               k: int = 5) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Train on every dev film, score the locked test films, compare with your real ratings."""
    dev, test = make_blind_split(user)
    oof = cv_components(dev, catalog, k=k)          # used only to calibrate score -> stars
    test_scored = score_heldout(dev, catalog, test)  # the profile never saw these films
    rep = report(test_scored, catalog, weights, calib_from=oof)
    calib = fit_calibration(combine(oof, weights), oof["rating"])
    BLIND_LOG.parent.mkdir(exist_ok=True)
    with BLIND_LOG.open("a", encoding="utf-8") as f:
        f.write(json.dumps({"at": datetime.now().isoformat(), "weights": {**WEIGHTS, **(weights or {})},
                            "spearman": float(rep.loc["model", "spearman"]),
                            "mae": float(rep.loc["model", "mae_stars"])}) + "\n")
    return rep, film_table(test_scored, weights, calib)
