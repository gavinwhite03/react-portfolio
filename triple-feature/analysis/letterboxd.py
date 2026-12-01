"""Load a user's Letterboxd history (CSV export or RSS) and match it to the TMDB catalog.

Every loader returns a DataFrame with one row per film:
    name, year, rating (0.5-5 or NaN), liked, watched, rewatches,
    last_watched, on_watchlist, review, tmdb_id (from RSS only, else NaN)
"""

from __future__ import annotations

import io
import re
import unicodedata
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

import httpx
import numpy as np
import pandas as pd

COLUMNS = ["name", "year", "rating", "liked", "watched", "rewatches", "last_watched", "on_watchlist", "review", "tmdb_id", "rated_on"]


# ---------------------------------------------------------------- CSV export


def _read_export_files(path: Path) -> dict[str, pd.DataFrame]:
    """Read every CSV from a Letterboxd export (zip file or extracted folder)."""
    files: dict[str, pd.DataFrame] = {}
    if path.is_file() and path.suffix == ".zip":
        with zipfile.ZipFile(path) as z:
            for n in z.namelist():
                if n.endswith(".csv") and not n.startswith("deleted/") and not n.startswith("orphaned/"):
                    files[n] = pd.read_csv(io.BytesIO(z.read(n)))
    else:
        for p in path.rglob("*.csv"):
            rel = p.relative_to(path).as_posix()
            if not rel.startswith(("deleted/", "orphaned/")):
                files[rel] = pd.read_csv(p)
    return files


def load_export(path: str | Path) -> pd.DataFrame:
    path = Path(path)
    if path.is_dir():
        zips = sorted(path.glob("*.zip"))
        if zips and not any(path.glob("*.csv")):
            path = zips[-1]
    files = _read_export_files(path)
    if "watched.csv" not in files:
        raise FileNotFoundError(f"No watched.csv in {path}. Is this a Letterboxd export?")

    def key(df):
        return list(zip(df["Name"].astype(str), pd.to_numeric(df["Year"], errors="coerce")))

    films: dict[tuple, dict] = {}

    def row(k):
        if k not in films:
            films[k] = dict(name=k[0], year=k[1], rating=np.nan, liked=False, watched=False,
                            rewatches=0, last_watched=pd.NaT, on_watchlist=False, review=None, tmdb_id=np.nan,
                            rated_on=pd.NaT)
        return films[k]

    for k in key(files["watched.csv"]):
        row(k)["watched"] = True

    if "ratings.csv" in files:
        df = files["ratings.csv"]
        rated_on = pd.to_datetime(df["Date"], errors="coerce")
        for k, r, d in zip(key(df), df["Rating"], rated_on):
            row(k)["rating"] = float(r)
            row(k)["watched"] = True
            row(k)["rated_on"] = d

    if "diary.csv" in files:
        df = files["diary.csv"]
        dates = pd.to_datetime(df.get("Watched Date", df["Date"]), errors="coerce")
        rewatch = df.get("Rewatch", pd.Series([None] * len(df))).astype(str).str.lower().eq("yes")
        for k, d, rw in zip(key(df), dates, rewatch):
            f = row(k)
            f["watched"] = True
            f["rewatches"] += int(rw)
            if pd.notna(d) and (pd.isna(f["last_watched"]) or d > f["last_watched"]):
                f["last_watched"] = d

    likes = files.get("likes/films.csv")
    if likes is not None:
        for k in key(likes):
            row(k)["liked"] = True

    if "watchlist.csv" in files:
        for k in key(files["watchlist.csv"]):
            row(k)["on_watchlist"] = True

    if "reviews.csv" in files and "Review" in files["reviews.csv"]:
        df = files["reviews.csv"]
        for k, text in zip(key(df), df["Review"]):
            if isinstance(text, str):
                row(k)["review"] = text

    out = pd.DataFrame(films.values(), columns=COLUMNS)
    # A watchlist entry for a film already watched is stale; Letterboxd removes it on log anyway.
    out.loc[out["watched"], "on_watchlist"] = False
    return out


# ---------------------------------------------------------------- RSS


NS = {"letterboxd": "https://letterboxd.com", "tmdb": "https://themoviedb.org"}


def load_rss(username: str) -> pd.DataFrame:
    username = username.strip().rstrip("/").split("/")[-1]
    r = httpx.get(f"https://letterboxd.com/{username}/rss/", headers={"User-Agent": "movie-suggestions-test/0.1"},
                  follow_redirects=True, timeout=20)
    r.raise_for_status()
    root = ET.fromstring(r.content)
    films: dict = {}
    for item in root.iter("item"):
        title = item.findtext("letterboxd:filmTitle", namespaces=NS)
        if not title:
            continue  # list or other non-diary entry
        year = item.findtext("letterboxd:filmYear", namespaces=NS)
        rating = item.findtext("letterboxd:memberRating", namespaces=NS)
        tmdb_id = item.findtext("tmdb:movieId", namespaces=NS)
        watched = pd.to_datetime(item.findtext("letterboxd:watchedDate", namespaces=NS), errors="coerce")
        rewatch = (item.findtext("letterboxd:rewatch", namespaces=NS) or "").lower() == "yes"
        liked = (item.findtext("letterboxd:memberLike", namespaces=NS) or "").lower() == "yes"
        k = int(tmdb_id) if tmdb_id else (title, year)
        f = films.setdefault(k, dict(name=title, year=float(year) if year else np.nan, rating=np.nan, liked=False,
                                     watched=True, rewatches=0, last_watched=pd.NaT, on_watchlist=False,
                                     review=None, tmdb_id=float(tmdb_id) if tmdb_id else np.nan,
                                     rated_on=watched if rating else pd.NaT))
        if rating and np.isnan(f["rating"]):  # feed is newest-first; keep the latest rating
            f["rating"] = float(rating)
        f["liked"] |= liked
        f["rewatches"] += int(rewatch)
        if pd.notna(watched) and (pd.isna(f["last_watched"]) or watched > f["last_watched"]):
            f["last_watched"] = watched
    return pd.DataFrame(films.values(), columns=COLUMNS)


# ---------------------------------------------------------------- Matching


def norm_title(s: str) -> str:
    s = unicodedata.normalize("NFKD", str(s)).encode("ascii", "ignore").decode()
    s = s.lower().replace("&", " and ")
    s = re.sub(r"[^a-z0-9 ]+", " ", s)
    s = re.sub(r"^(the|a|an) ", "", s.strip())
    return re.sub(r"\s+", " ", s).strip()


def match_to_catalog(user: pd.DataFrame, catalog: pd.DataFrame) -> pd.DataFrame:
    """Fill tmdb_id by title+year against the local catalog (title or original title, year +/-1).

    Films not in the catalog (fewer than 50 TMDB votes, or titled differently) stay NaN.
    Ambiguous matches prefer exact year, then the most-voted film.
    """
    user = user.copy()
    idx: dict[tuple[str, int], list[tuple[int, int]]] = {}
    for mid, t, ot, y, vc in catalog[["id", "title", "original_title", "year", "vote_count"]].itertuples(index=False):
        if pd.isna(y):
            continue
        for title in {norm_title(t), norm_title(ot)}:
            idx.setdefault((title, int(y)), []).append((vc, mid))

    def find(name, year):
        if pd.isna(year):
            return np.nan
        t = norm_title(name)
        for dy in (0, -1, 1):
            hits = idx.get((t, int(year) + dy))
            if hits:
                return max(hits)[1]
        return np.nan

    missing = user["tmdb_id"].isna()
    user.loc[missing, "tmdb_id"] = [find(n, y) for n, y in zip(user.loc[missing, "name"], user.loc[missing, "year"])]
    user["in_catalog"] = user["tmdb_id"].isin(catalog["id"])
    return user
