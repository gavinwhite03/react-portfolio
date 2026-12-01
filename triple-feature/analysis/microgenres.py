"""Keyword microgenres -> an 'easy watch (-) vs. something to think about (+)' depth score per film.

The signal space clusters every film's TMDB keywords into 80 microgenres (signals.SignalSpace, KMeans on keyword
TF-IDF). The meaningful clusters (20+ films) are labeled below on a -2 (easy) .. +2 (deep) scale. Cluster 3 is a
13k-film catch-all and tiny clusters are noise, so they get no label.

A film's depth = similarity-weighted average depth of the 3 labeled microgenres its keywords are closest to
(cosine between the film's keyword TF-IDF vector and each microgenre's centroid), shrunk toward 0 when the
similarities are weak (so one stray keyword can't make a film "deep"). This works for films in the
catch-all too, because it uses their own keywords rather than their cluster id.

Cluster ids come from the cached signal space (data/space.pkl, KMeans random_state=0). If the catalog changes and
the space is rebuilt, ids can shift: check_labels() warns when a cluster's top keywords no longer match its label.
"""

from __future__ import annotations

import numpy as np
import pandas as pd
from sklearn.feature_extraction.text import TfidfTransformer
from sklearn.preprocessing import normalize

# cluster id: (label, depth -2..+2, a keyword that should be prominent in it, for check_labels)
MICROGENRES = {
    1: ("grief and loss", 1.0, "grief"),        # noisy: also holds family films with "death" keywords
    2: ("beach and summer", -1.0, "beach"),
    6: ("anime", 0.5, "anime"),
    7: ("Christmas / Hallmark", -2.0, "christmas"),
    10: ("neo-noir and detectives", 1.0, "neo-noir"),
    11: ("literary adaptations", 0.5, "based on novel or book"),
    12: ("aliens", 0.0, "alien"),
    13: ("family comedy", -2.0, "family"),
    14: ("racism and civil rights", 2.0, "racism"),
    15: ("space", 0.0, "space"),
    16: ("kidnapping and hostages", 0.0, "kidnapping"),
    17: ("weddings", -1.0, "wedding"),
    18: ("biopics", 1.0, "biography"),
    21: ("war and soldiers", 1.5, "soldier"),
    23: ("vampires", -1.0, "vampire"),
    24: ("marriage in crisis", 1.5, "husband wife relationship"),
    25: ("feudal Japan", 0.5, "japan"),
    26: ("love stories", -0.5, "love"),
    28: ("women's stories", 1.0, "feminism"),
    29: ("martial arts", -1.0, "martial arts"),
    31: ("classic cartoon animals", -2.0, "cartoon cat"),
    33: ("film noir", 1.0, "film noir"),
    34: ("World War II and the Holocaust", 2.0, "world war ii"),
    35: ("serial killers", 0.5, "serial killer"),
    38: ("possession and demons", 0.0, "exorcism"),
    39: ("silent and early cinema", 1.0, "silent film"),
    40: ("magic and wizards", -1.0, "magic"),
    41: ("LGBTQ+ stories", 1.0, "gay theme"),
    42: ("stand-up comedy", -1.0, "stand-up comedy"),
    43: ("sequels and spin-offs", -1.0, "sequel"),
    44: ("musicals", -1.0, "musical"),
    45: ("revenge", 0.0, "revenge"),
    47: ("sports", -0.5, "sports"),
    48: ("cops and buddy cops", -0.5, "police"),
    49: ("New York stories", 0.0, "new york city"),
    50: ("gangsters and the mob", 0.5, "gangster"),
    51: ("remakes", -0.5, "remake"),
    52: ("murder mysteries", 0.5, "murder"),
    54: ("survival", 0.0, "survival"),
    57: ("Christmas and holidays", -2.0, "christmas"),
    58: ("superheroes", -1.0, "superhero"),
    59: ("cartoon shorts", -2.0, "short film"),
    61: ("friendship", -0.5, "friendship"),
    62: ("crowd-pleasers and parody", -1.5, "parody"),
    65: ("pregnancy and parenthood", 1.0, "pregnancy"),
    66: ("writers", 1.0, "writer"),
    67: ("sexual violence", 2.0, "rape"),
    68: ("black-and-white classics", 1.0, "black and white"),
    69: ("true stories", 1.0, "based on true story"),
    75: ("found footage", 0.0, "found footage"),
    76: ("3D animation and toys", -2.0, "3d animation"),
    77: ("coming of age", 0.5, "coming of age"),
    78: ("slashers", -0.5, "slasher"),
    79: ("time travel", -0.5, "time travel"),
}


def _keyword_space(space):
    """Normalized keyword TF-IDF per film, the keyword vocabulary, and each film's microgenre id."""
    from signals import _lists
    kw = normalize(TfidfTransformer().fit_transform(space.F["keyword"]))
    vocab = sorted({str(k) for ks in _lists(space.c["keywords"], 30) for k in ks})
    labels = np.asarray(space.F["mg_cluster"].argmax(1)).ravel()
    has = np.asarray(space.F["mg_cluster"].sum(1)).ravel() > 0
    return kw, vocab, np.where(has, labels, -1)


def check_labels(space) -> list[str]:
    """Warn if a labeled cluster's expected keyword is no longer among its 25 most common keywords."""
    kw, vocab, labels = _keyword_space(space)
    K = (space.F["keyword"] > 0).tocsc()
    problems = []
    for cid, (name, _, expect) in MICROGENRES.items():
        rows = np.where(labels == cid)[0]
        if len(rows) == 0:
            problems.append(f"cluster {cid} ({name}) is empty")
            continue
        share = np.asarray(K[rows].mean(0)).ravel()
        top = {vocab[i] for i in np.argsort(-share)[:25]}
        if expect not in top:
            problems.append(f"cluster {cid} ({name}): '{expect}' not among its top keywords")
    return problems


def film_depth(space, top_k: int = 3, min_sim: float = 0.05, shrink: float = 0.25) -> pd.DataFrame:
    """Per film: depth (-2..+2, 0 = neutral or no keyword signal) and its closest labeled microgenre."""
    kw, vocab, labels = _keyword_space(space)
    ids = sorted(MICROGENRES)
    cent = np.vstack([np.asarray(kw[labels == c].mean(0)).ravel() for c in ids])
    cent = normalize(cent)
    sims = np.asarray(kw @ cent.T)                                # films x labeled microgenres
    depth_vec = np.array([MICROGENRES[c][1] for c in ids])
    top = np.argsort(-sims, axis=1)[:, :top_k]
    s = np.take_along_axis(sims, top, 1)
    s = np.where(s >= min_sim, s, 0)
    # Weak keyword matches are pulled toward neutral: a film needs strong similarity to get an extreme score.
    depth = (s * depth_vec[top]).sum(1) / (s.sum(1) + shrink)
    best = top[:, 0]
    return pd.DataFrame({
        "id": space.c["id"].to_numpy(),
        "depth": depth,
        "microgenre": [MICROGENRES[ids[b]][0] if sims[i, b] >= min_sim else None for i, b in enumerate(best)],
        "microgenre_sim": sims[np.arange(len(best)), best],
    })
