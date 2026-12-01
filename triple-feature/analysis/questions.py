"""Session pool + adaptive questions that narrow ~150 candidates down to a final 3.

Flow
  1. build_pool(): ~150 films for this user. About half from the watchlist, half new discoveries (from the
     bookshelf: on theme for a taste center, above the user's quality floor, inside the popularity sweet spot).
     Nothing the public rates below MIN_PUBLIC_RATING (MovieLens average, 5-star scale) is included.
  2. Session: each step asks the unasked question that splits the remaining pool most evenly (highest entropy),
     skipping questions whose answer is obvious (one option covers almost everything) or that can't be answered
     without emptying the pool. Every question has an "either" option.
  3. When the pool is small (or questions run out), final_three() picks the final 3: for new discoveries, a
     well-known film, a middle film and a hidden gem (thirds of the popularity sweet spot); for watchlist-only
     sessions, simply the 3 best (the user already wants to see them, so popularity doesn't matter).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

import numpy as np
import pandas as pd

import cf as cfm
import config

MIN_PUBLIC_RATING = 3.5      # MovieLens average (TMDB / 2 when a film isn't in MovieLens)
N_DISCOVERY = 80
N_WATCHLIST = 70
DISCOVERY_FIT_QUANTILE = 0.90   # discoveries must be in the closest 10% of candidates to their taste center
MIN_OPTION_SIZE = 3          # an answer must leave at least this many films
OBVIOUS_SHARE = 0.85         # skip a question if one answer already covers this share of the pool
STOP_AT = 12                 # stop asking once the pool is this small
MAX_QUESTIONS = 6


# ---------------------------------------------------------------- the pool


def public_rating(m: cfm.CF, catalog: pd.DataFrame, ids) -> pd.Series:
    """Average public rating out of 5: raw MovieLens mean (un-shrunk from the film bias), else TMDB / 2."""
    ids = np.asarray(ids)
    ml_mean = pd.Series(m.mu + m.b_i * (m.n_items_rated + m.item_reg) / m.n_items_rated, index=m.items)
    tmdb = catalog.set_index("id")["vote_average"] / 2
    ml = ml_mean.reindex(ids).to_numpy()
    return pd.Series(np.where(np.isnan(ml), tmdb.reindex(ids).to_numpy(), ml), index=ids)


DEPTH_PLUS = {"Drama", "History", "War", "Documentary", "Mystery"}
DEPTH_MINUS = {"Comedy", "Animation", "Family", "Action", "Adventure"}
GENRE_DEPTH_WEIGHT = 0.3     # share of the depth score that comes from genres/runtime (the rest: keyword microgenres)


def depth_score(row) -> float:
    """Secondary 'easy (-) vs. deep (+)' score from genres, runtime and crowd rating (see microgenres.py for the main one)."""
    g = set(row["genres"])
    return (len(g & DEPTH_PLUS) - len(g & DEPTH_MINUS) + (row["runtime"] >= 125) * 0.8
            + (row["vote_average"] - 7.0) * 0.5)


def build_pool(m: cfm.CF, catalog: pd.DataFrame, user: pd.DataFrame, n_discovery: int = N_DISCOVERY,
               n_watchlist: int = N_WATCHLIST, seed: int = 0) -> pd.DataFrame:
    shelves, info = cfm.bookshelf(m, catalog, user, per_shelf=None, fit_quantile=DISCOVERY_FIT_QUANTILE)
    names = {i["shelf"]: i["name"] for i in info}

    # --- discoveries: round-robin over (shelf, tier) so every shelf and tier is represented
    disc = shelves[~shelves["on_watchlist"]].copy()
    disc = disc[public_rating(m, catalog, disc["id"]).to_numpy() >= MIN_PUBLIC_RATING]   # filter BEFORE choosing
    disc["tier"] = cfm.popularity_tier(m, disc["id"].to_numpy(), catalog).to_numpy()
    groups = {k: g.sort_values("shelf_score", ascending=False) for k, g in disc.groupby(["shelf", "tier"])}
    picked, depth = [], 0
    while len(picked) < n_discovery and any(len(g) > depth for g in groups.values()):
        for g in groups.values():
            if len(g) > depth and len(picked) < n_discovery:
                picked.append(g.iloc[depth])
        depth += 1
    disc = pd.DataFrame(picked)

    # --- watchlist: every eligible watchlist film (no popularity band: the user already chose them)
    allc, _ = cfm.recommend(m, catalog, user, top=10**7, pop_band=None)
    wl = allc[allc["on_watchlist"]].copy()
    wl = wl[public_rating(m, catalog, wl["id"]).to_numpy() >= MIN_PUBLIC_RATING]
    tc = m.taste_centers(config.apply_training_policy(user, catalog))
    centers = tc["centers"] / np.linalg.norm(tc["centers"], axis=1, keepdims=True)
    sims = m.item_dirs()[m.item_index.loc[wl["id"]].to_numpy()] @ centers.T
    wl["shelf"] = sims.argmax(1)
    wl["fit"] = sims.max(1)
    wl["shelf_name"] = wl["shelf"].map(names)
    wl["tier"] = cfm.popularity_tier(m, wl["id"].to_numpy(), catalog).to_numpy()
    wl = wl.sort_values("predicted_stars", ascending=False).head(n_watchlist)

    pool = pd.concat([disc, wl], ignore_index=True)
    c = catalog.set_index("id")
    for col in ("runtime", "original_language", "keywords"):
        pool[col] = c[col].reindex(pool["id"]).to_numpy()
    pool["public_rating"] = public_rating(m, catalog, pool["id"]).to_numpy()
    pool["popularity_z"] = cfm.popularity_z(m, catalog, pool["id"].to_numpy()).to_numpy()
    pool["ml_ratings"] = pool["id"].map(pd.Series(m.n_items_rated, index=m.items)).fillna(0).astype(int)
    pool = pool[pool["public_rating"] >= MIN_PUBLIC_RATING].reset_index(drop=True)
    # Easy vs. deep: keyword microgenres (main) + genres/runtime (secondary)
    import microgenres as mg
    import signals as sg
    space = sg.load_space(catalog, pd.read_parquet(Path(__file__).parent / "data" / "enrich.parquet"))
    md = mg.film_depth(space).set_index("id")
    pool["microgenre"] = md["microgenre"].reindex(pool["id"]).to_numpy()
    pool["microgenre_depth"] = md["depth"].reindex(pool["id"]).fillna(0).to_numpy()
    pool["depth"] = pool["microgenre_depth"] + GENRE_DEPTH_WEIGHT * pool.apply(depth_score, axis=1)
    z = lambda v: (v - v.mean()) / (v.std() + 1e-9)
    pool["base_score"] = z(pool["predicted_stars"]) + 0.5 * z(pool["fit"])
    keep = ["id", "title", "year", "runtime", "genres", "directors", "original_language", "vote_average",
            "public_rating", "ml_ratings", "popularity_z", "tier", "on_watchlist", "shelf", "shelf_name", "fit",
            "predicted_stars", "microgenre", "microgenre_depth", "depth", "base_score"]
    return pool[keep]


# ---------------------------------------------------------------- questions


@dataclass
class Option:
    label: str
    test: Callable[[pd.DataFrame], pd.Series] | None   # None = "either / no preference"


@dataclass
class Question:
    key: str
    text: str
    options: list[Option]


has = lambda *gs: (lambda p: p["genres"].apply(lambda g: bool(set(g) & set(gs))))
ANY = Option("No preference", None)

QUESTIONS = [
    Question("watchlist", "Something from your watchlist, or something new?", [
        Option("From my watchlist", lambda p: p["on_watchlist"]),
        Option("Something new", lambda p: ~p["on_watchlist"]),
        Option("Either", None)]),
    Question("mood", "What are you in the mood for?", [
        Option("Laugh", has("Comedy")),
        Option("Feel something", lambda p: has("Drama", "Romance")(p) & ~has("Comedy", "Animation")(p)),
        Option("On the edge of my seat", has("Thriller", "Crime", "Mystery", "Horror")),
        Option("Big adventure", has("Action", "Adventure", "Science Fiction", "Fantasy")),
        Option("Animated", has("Animation")),
        Option("A true story", has("History", "War", "Documentary")),
        Option("Surprise me", None)]),
    Question("depth", "Easy watch or something to think about?", [
        Option("Easy watch", lambda p: p["depth"] <= p["depth"].median()),
        Option("Something to think about", lambda p: p["depth"] > p["depth"].median()),
        ANY]),
    Question("runtime", "How much time do you have?", [
        Option("Under 1h45", lambda p: p["runtime"] < 105),
        Option("About 2 hours", lambda p: p["runtime"].between(105, 135)),
        Option("Long is fine", lambda p: p["runtime"] > 120),
        ANY]),
    Question("era", "Any era?", [
        Option("Before 2000", lambda p: p["year"] < 2000),
        Option("2000s and early 2010s", lambda p: p["year"].between(2000, 2014)),
        Option("2015 or later", lambda p: p["year"] >= 2015),
        ANY]),
    Question("comfort", "Stay in your lane or try something a bit different?", [
        Option("Stay in my lane", lambda p: p["fit"] >= p["fit"].median()),
        Option("Something different", lambda p: p["fit"] < p["fit"].median()),
        ANY]),
    Question("company", "Who's watching?", [
        Option("Just me", None),
        Option("Date night", lambda p: has("Romance", "Comedy", "Drama")(p) & ~has("Horror", "War")(p)),
        Option("A group", lambda p: has("Comedy", "Action", "Adventure", "Animation")(p) & (p["popularity_z"] >= 1.0))]),
    Question("subtitles", "Are subtitles OK?", [
        Option("English only", lambda p: p["original_language"] == "en"),
        Option("Subtitles are fine", None)]),
]
BY_KEY = {q.key: q for q in QUESTIONS}


def _sizes(q: Question, pool: pd.DataFrame) -> list[int]:
    return [len(pool) if o.test is None else int(o.test(pool).sum()) for o in q.options]


def viable_options(q: Question, pool: pd.DataFrame) -> list[Option]:
    """Options that leave enough films (the 'either' option always qualifies)."""
    return [o for o, n in zip(q.options, _sizes(q, pool)) if o.test is None or n >= MIN_OPTION_SIZE]


def split_value(q: Question, pool: pd.DataFrame) -> float:
    """Entropy of how the pool divides among the real (filtering) options; 0 if the question is useless."""
    real = [n for o, n in zip(q.options, _sizes(q, pool)) if o.test is not None and n >= MIN_OPTION_SIZE]
    if not real:
        return 0.0
    if len(real) == 1:                      # yes/no style question: the split is "this" vs. "the rest"
        real = [real[0], len(pool) - real[0]]
    sizes = np.array(real, float)
    if sizes.min() <= 0 or sizes.max() >= OBVIOUS_SHARE * len(pool):
        return 0.0                          # one answer covers (almost) everything: not worth asking
    p = sizes / sizes.sum()
    return float(-(p * np.log(p)).sum())


# ---------------------------------------------------------------- session


@dataclass
class Session:
    pool: pd.DataFrame
    asked: list[str] = field(default_factory=list)
    answers: dict = field(default_factory=dict)
    history: list = field(default_factory=list)       # (question, answer, pool size after)

    @property
    def remaining(self) -> pd.DataFrame:
        return self.pool

    def done(self) -> bool:
        return len(self.pool) <= STOP_AT or len(self.asked) >= MAX_QUESTIONS or self.next_question() is None

    def next_question(self) -> Question | None:
        """Ask 'watchlist' first (it splits the pool by design), then whatever splits the rest best."""
        if "watchlist" not in self.asked and split_value(BY_KEY["watchlist"], self.pool) > 0:
            return BY_KEY["watchlist"]
        best = max(((split_value(q, self.pool), q) for q in QUESTIONS if q.key not in self.asked),
                   key=lambda t: t[0], default=(0, None))
        return best[1] if best[0] > 0 else None

    def answer(self, key: str, label: str):
        q = BY_KEY[key]
        opt = next(o for o in q.options if o.label == label)
        if opt.test is not None:
            mask = opt.test(self.pool)
            if mask.sum() >= MIN_OPTION_SIZE:
                self.pool = self.pool[mask].reset_index(drop=True)
        self.asked.append(key)
        self.answers[key] = label
        self.history.append((q.text, label, len(self.pool)))


def final_three(pool: pd.DataFrame) -> pd.DataFrame:
    """The final 3.

    - Only watchlist films left: the 3 best-scoring films, no popularity tiers (the user already wants them).
    - Otherwise: one well-known, one middle, one hidden gem. Tiers only constrain NEW discoveries; a watchlist film
      can fill any slot. An empty slot borrows the best unused film from the nearest tier (flagged).
    """
    pool = pool.sort_values("base_score", ascending=False)
    if pool["on_watchlist"].all():
        top = pool.head(3).copy()
        top["slot"], top["borrowed_from"] = "from your watchlist", None
        return top.reset_index(drop=True)
    names = [t[0] for t in cfm.TIERS]
    picks, used = [], set()
    for want in ("well-known", "middle", "hidden gem"):
        for tier in sorted(names, key=lambda t: abs(names.index(t) - names.index(want))):
            c = pool[((pool["tier"] == tier) | pool["on_watchlist"]) & ~pool["id"].isin(used)]
            if len(c):
                row = c.iloc[0].copy()
                row["slot"] = want
                row["borrowed_from"] = None if (tier == want or row["on_watchlist"]) else tier
                picks.append(row); used.add(row["id"])
                break
    return pd.DataFrame(picks).reset_index(drop=True)
