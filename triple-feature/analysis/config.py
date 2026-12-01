"""Shared settings."""

from datetime import date, timedelta

import pandas as pd

# Films released within this many days of today count as "new releases": they're never
# recommended (people already know about them) and are left out of evaluation sets.
NEW_RELEASE_DAYS = 365
# Also drop new releases from the user's training history? False keeps them as taste evidence.
DROP_NEW_RELEASES_FROM_TRAINING = True

# How much the personal CF signals count (taste center = ratings vs. the user's own average,
# kNN = ratings vs. crowd expectation), as a multiplier on their learned weights. 1 = as learned.
PERSONAL_WEIGHT = 1.0

# Popularity sweet spot, in standard deviations of popularity (cf.popularity_z): the higher of
# log10(MovieLens ratings) and log10(TMDB votes), each standardized. For MovieLens alone (mean 213 ratings,
# sd 0.80 in log10), (0.5, 2.0) is roughly 540 to 8,500 ratings: enough to trust the quality, but not the
# top ~4.5% everyone knows. TMDB votes keep recent films (after MovieLens ends, ~2023) from looking obscure.
# The final 3-film suggestion takes one film from each third of this band. None = no popularity filter.
POP_BAND_Z = (0.5, 2.0)


def new_release_ids(catalog: pd.DataFrame, days: int | None = None, today: date | None = None) -> set[int]:
    days = NEW_RELEASE_DAYS if days is None else days
    cutoff = pd.Timestamp((today or date.today()) - timedelta(days=days))
    rd = pd.to_datetime(catalog["release_date"], errors="coerce")
    return set(catalog.loc[rd >= cutoff, "id"].astype(int))


def apply_training_policy(user: pd.DataFrame, catalog: pd.DataFrame) -> pd.DataFrame:
    """Remove new releases from the user's history if DROP_NEW_RELEASES_FROM_TRAINING is on."""
    if not DROP_NEW_RELEASES_FROM_TRAINING:
        return user
    return user[~user["tmdb_id"].isin(new_release_ids(catalog))]
