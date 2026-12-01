"""Recent-ratings test: hide your N most recent ratings, score every rated film, compare ranks.

- The N most recently rated films are hidden: the model trains only on older ratings.
- Every other rated film gets an out-of-fold score (5-fold within the older ratings), so no
  film is ever scored by a model that saw its rating.
- All rated films are sorted by score (predicted rank) and by your stars (actual rank; ties share
  the average rank). The table shows where each hidden film landed in both.
New releases (config.NEW_RELEASE_DAYS) are never hidden or ranked, since we'd never recommend them.
Runs on the dev set by default so the locked blind test films stay untouched.
"""

from __future__ import annotations

import numpy as np
import pandas as pd

import learner as ln
from evaluation import _rated, spearman
from signals import SignalSpace, features_for


def recent_test(space: SignalSpace, user: pd.DataFrame, n_hidden: int = 30, kind: str = "ridge",
                catalog: pd.DataFrame | None = None) -> tuple[pd.DataFrame, dict]:
    import config
    new_ids = config.new_release_ids(catalog if catalog is not None else space.c)
    rated = _rated(user)
    eligible = rated[~rated["tmdb_id"].isin(new_ids)]          # new releases are never hidden or ranked
    hidden_idx = eligible.sort_values("rated_on").tail(n_hidden).index
    train = config.apply_training_policy(user.drop(index=hidden_idx), catalog if catalog is not None else space.c)
    # New-release ratings stay in training (as taste evidence) unless config says otherwise,
    # but they are not part of the folds that get scored.
    always_train = train[train["tmdb_id"].isin(new_ids)].index

    # Hidden films: model trained on all older ratings.
    model, cols = ln.fit(ln.oof_features(space, train), kind)
    h = features_for(space, train, user.loc[hidden_idx])
    ref = features_for(space, train, ln.ref_films(space))
    hidden = h[["tmdb_id", "rating"]].copy()
    hidden["raw"] = ln.predict(model, cols, h)
    hidden["score10"] = ln.to_score10(hidden["raw"].to_numpy(), ln.predict(model, cols, ref))
    hidden["hidden"] = True

    # Older films: out-of-fold scores within the training set.
    parts = []
    for f in ln._folds(train.drop(index=always_train), 5, 0):
        tr = train.drop(index=f)
        m, c = ln.fit(ln.oof_features(space, tr), kind)
        X = features_for(space, tr, train.loc[f])
        r = ln.predict(m, c, features_for(space, tr, ln.ref_films(space)))
        p = X[["tmdb_id", "rating"]].copy()
        p["raw"] = ln.predict(m, c, X)
        p["score10"] = ln.to_score10(p["raw"].to_numpy(), r)
        parts.append(p)
    older = pd.concat(parts, ignore_index=True)
    older["hidden"] = False

    allr = pd.concat([hidden, older], ignore_index=True)
    allr["actual_rank"] = allr["rating"].rank(ascending=False, method="average")
    allr["predicted_rank"] = allr["raw"].rank(ascending=False, method="first").astype(int)
    if catalog is not None:
        tmdb = catalog.set_index("id")["vote_average"]
        allr["tmdb_rank"] = tmdb.loc[allr["tmdb_id"]].rank(ascending=False, method="first").astype(int).to_numpy()
    names = (user.dropna(subset=["tmdb_id"]).assign(tid=lambda d: d["tmdb_id"].astype(int))
             .drop_duplicates("tid").set_index("tid")[["name", "year", "rated_on"]])
    allr = allr.join(names, on="tmdb_id")
    allr["rank_error"] = allr["predicted_rank"] - allr["actual_rank"]

    hid = allr[allr["hidden"]]
    n = len(allr)
    rng = np.random.default_rng(0)
    rand_err = np.mean([np.abs(rng.permutation(n)[: len(hid)] + 1 - hid["actual_rank"].to_numpy()).mean()
                        for _ in range(2000)])
    summary = {
        "films ranked": n,
        "hidden": len(hid),
        "new releases left out of ranking": int(rated["tmdb_id"].isin(new_ids).sum()),
        "spearman (hidden 30: score vs stars)": spearman(hid["rating"], hid["raw"]),
        "avg rank error, model": hid["rank_error"].abs().mean(),
        "avg rank error, random guess": rand_err,
    }
    if catalog is not None:
        summary["spearman (hidden 30: TMDB rating vs stars)"] = spearman(hid["rating"], tmdb.loc[hid["tmdb_id"]])
        summary["avg rank error, TMDB rating"] = (hid["tmdb_rank"] - hid["actual_rank"]).abs().mean()
    return allr, summary
