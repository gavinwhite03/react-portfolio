"""Download every TMDB movie with at least MIN_VOTES votes into a local catalog.

Phase 1 (discover): walks /discover/movie in release-date windows. TMDB caps each
query at 500 pages (10,000 results), so any window with more results is split in
half until it fits.
Phase 2 (details): one /movie/{id} call per film with keywords + credits appended,
trimmed to the fields we score on.
Phase 3 (build): writes data/catalog.parquet.

Both phases are resumable: re-running skips work already saved to disk.

Usage:
    python tmdb_fetch.py                 # all phases
    python tmdb_fetch.py --phase details # one phase
    python tmdb_fetch.py --limit 200     # quick smoke test (first N films only)
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import random
import time
from datetime import date, timedelta
from pathlib import Path

import httpx
import pandas as pd
from dotenv import load_dotenv
from tqdm import tqdm

ROOT = Path(__file__).parent
DATA = ROOT / "data"
DISCOVER_FILE = DATA / "discover.jsonl"
DISCOVER_DONE = DATA / "discover_windows_done.json"
DETAILS_FILE = DATA / "details.jsonl"
CATALOG_FILE = DATA / "catalog.parquet"


def read_jsonl(path):
    """Yield rows from a .jsonl file, skipping lines left half-written by an interrupted run."""
    import json as _json
    for line in open(path, encoding="utf-8"):
        try:
            yield _json.loads(line)
        except ValueError:
            continue

API = "https://api.themoviedb.org/3"
MIN_VOTES = 50
MAX_RESULTS_PER_QUERY = 10_000  # 500 pages x 20
CONCURRENCY = 16
RATE_PER_SEC = 35  # TMDB allows roughly 40-50/s per IP; stay under it


# ---------------------------------------------------------------- HTTP client


class RateLimiter:
    def __init__(self, rate: float):
        self.interval = 1.0 / rate
        self.next_time = 0.0
        self.lock = asyncio.Lock()

    async def wait(self):
        async with self.lock:
            now = time.monotonic()
            if self.next_time > now:
                await asyncio.sleep(self.next_time - now)
                now = self.next_time
            self.next_time = now + self.interval


class TMDB:
    def __init__(self):
        load_dotenv(ROOT / ".env")
        token = os.getenv("TMDB_TOKEN", "").strip()
        api_key = os.getenv("TMDB_API_KEY", "").strip()
        if not token and not api_key:
            raise SystemExit(
                "No TMDB credentials. Put TMDB_TOKEN (API Read Access Token) or "
                "TMDB_API_KEY in analysis/.env"
            )
        # A 32-char hex value is a v3 API key, not a Read Access Token, whichever variable it's in.
        if token and len(token) == 32 and all(ch in "0123456789abcdef" for ch in token.lower()):
            api_key, token = token, ""
        headers = {"accept": "application/json"}
        self.params = {}
        if token:
            headers["Authorization"] = f"Bearer {token}"
        else:
            self.params["api_key"] = api_key
        self.client = httpx.AsyncClient(base_url=API, headers=headers, timeout=30)
        self.sem = asyncio.Semaphore(CONCURRENCY)
        self.limiter = RateLimiter(RATE_PER_SEC)

    async def get(self, path: str, **params) -> dict | None:
        params = {**self.params, **params}
        for attempt in range(8):
            async with self.sem:
                await self.limiter.wait()
                try:
                    r = await self.client.get(path, params=params)
                except (httpx.TransportError, httpx.TimeoutException):
                    r = None
            if r is not None:
                if r.status_code == 200:
                    return r.json()
                if r.status_code == 404:
                    return None
                if r.status_code == 401:
                    raise SystemExit("TMDB rejected the credentials (401). Check analysis/.env")
                if r.status_code == 429:
                    await asyncio.sleep(float(r.headers.get("Retry-After", 2)))
                    continue
            await asyncio.sleep(min(30, 2**attempt) + random.random())
        print(f"  giving up on {path} {params.get('page', '')}")
        return None

    async def close(self):
        await self.client.aclose()


# ---------------------------------------------------------------- Phase 1


def discover_params(start: date, end: date, page: int) -> dict:
    return {
        "include_adult": "false",
        "include_video": "false",
        "vote_count.gte": MIN_VOTES,
        "sort_by": "primary_release_date.asc",
        "primary_release_date.gte": start.isoformat(),
        "primary_release_date.lte": end.isoformat(),
        "page": page,
    }


async def plan_windows(tmdb: TMDB, start: date, end: date) -> list[tuple[date, date, int]]:
    """Split [start, end] until every window has <= 10k results."""
    first = await tmdb.get("/discover/movie", **discover_params(start, end, 1))
    total = (first or {}).get("total_results", 0)
    if total == 0:
        return []
    if total <= MAX_RESULTS_PER_QUERY or start == end:
        return [(start, end, total)]
    mid = start + (end - start) / 2
    left, right = await asyncio.gather(
        plan_windows(tmdb, start, mid), plan_windows(tmdb, mid + timedelta(days=1), end)
    )
    return left + right


async def run_discover(tmdb: TMDB):
    DATA.mkdir(exist_ok=True)
    done = set(json.loads(DISCOVER_DONE.read_text())) if DISCOVER_DONE.exists() else set()
    end = date.today() + timedelta(days=365 * 2)
    print("Planning date windows...")
    windows = await plan_windows(tmdb, date(1870, 1, 1), end)
    total = sum(w[2] for w in windows)
    print(f"{len(windows)} windows, ~{total:,} films with >= {MIN_VOTES} votes")

    with DISCOVER_FILE.open("a", encoding="utf-8") as out:
        for start, stop, count in tqdm(windows, desc="windows"):
            key = f"{start}_{stop}"
            if key in done:
                continue
            pages = min(500, -(-count // 20))
            results = await asyncio.gather(
                *(tmdb.get("/discover/movie", **discover_params(start, stop, p)) for p in range(1, pages + 1))
            )
            for res in results:
                for m in (res or {}).get("results", []):
                    out.write(json.dumps(m) + "\n")
            out.flush()
            done.add(key)
            DISCOVER_DONE.write_text(json.dumps(sorted(done)))


def discovered_ids() -> list[int]:
    seen, ids = set(), []
    if DISCOVER_FILE.exists():
        for line in DISCOVER_FILE.open(encoding="utf-8"):
            mid = json.loads(line)["id"]
            if mid not in seen:
                seen.add(mid)
                ids.append(mid)
    return ids


# ---------------------------------------------------------------- Phase 2


def trim_details(d: dict) -> dict:
    credits = d.get("credits") or {}
    crew = credits.get("crew") or []

    def crew_names(pred, limit=5):
        out = []
        for c in crew:
            if pred(c) and c["name"] not in out:
                out.append(c["name"])
        return out[:limit]

    cast = sorted(credits.get("cast") or [], key=lambda c: c.get("order", 99))[:10]
    release = d.get("release_date") or ""
    return {
        "id": d["id"],
        "imdb_id": d.get("imdb_id"),
        "title": d.get("title"),
        "original_title": d.get("original_title"),
        "release_date": release or None,
        "year": int(release[:4]) if release[:4].isdigit() else None,
        "runtime": d.get("runtime") or None,
        "genres": [g["name"] for g in d.get("genres") or []],
        "keywords": [k["name"] for k in (d.get("keywords") or {}).get("keywords", [])],
        "original_language": d.get("original_language"),
        "spoken_languages": [l["iso_639_1"] for l in d.get("spoken_languages") or []],
        "countries": [c["iso_3166_1"] for c in d.get("production_countries") or []],
        "companies": [c["name"] for c in d.get("production_companies") or []][:5],
        "collection": (d.get("belongs_to_collection") or {}).get("name"),
        "budget": d.get("budget") or None,
        "revenue": d.get("revenue") or None,
        "vote_average": d.get("vote_average"),
        "vote_count": d.get("vote_count"),
        "popularity": d.get("popularity"),
        "directors": crew_names(lambda c: c.get("job") == "Director"),
        "writers": crew_names(lambda c: c.get("department") == "Writing"),
        "cinematographers": crew_names(lambda c: c.get("job") == "Director of Photography", 2),
        "composers": crew_names(lambda c: c.get("job") in ("Original Music Composer", "Music"), 2),
        "cast": [c["name"] for c in cast],
        "overview": d.get("overview"),
        "tagline": d.get("tagline"),
        "poster_path": d.get("poster_path"),
        "backdrop_path": d.get("backdrop_path"),
    }


async def fetch_details(tmdb: TMDB, movie_id: int) -> dict | None:
    d = await tmdb.get(f"/movie/{movie_id}", append_to_response="keywords,credits")
    return trim_details(d) if d else None


async def run_details(tmdb: TMDB, limit: int | None):
    ids = discovered_ids()
    if limit:
        ids = ids[:limit]
    done = set()
    if DETAILS_FILE.exists():
        done = {r["id"] for r in read_jsonl(DETAILS_FILE)}
    todo = [i for i in ids if i not in done]
    print(f"{len(ids):,} films discovered, {len(done):,} already detailed, {len(todo):,} to fetch")

    batch = 500
    with DETAILS_FILE.open("a", encoding="utf-8") as out, tqdm(total=len(todo), desc="details") as bar:
        for i in range(0, len(todo), batch):
            chunk = todo[i : i + batch]
            for row in await asyncio.gather(*(fetch_details(tmdb, m) for m in chunk)):
                if row:
                    out.write(json.dumps(row) + "\n")
            out.flush()
            bar.update(len(chunk))


# ---------------------------------------------------------------- Phase 3


def build_catalog():
    rows = {}
    for r in read_jsonl(DETAILS_FILE):
        rows[r["id"]] = r  # last write wins
    df = pd.DataFrame(rows.values())
    df = df[df["vote_count"].fillna(0) >= MIN_VOTES].reset_index(drop=True)
    df.to_parquet(CATALOG_FILE, index=False)
    print(f"Wrote {CATALOG_FILE} with {len(df):,} films")


# ---------------------------------------------------------------- main


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--phase", choices=["discover", "details", "build", "all"], default="all")
    ap.add_argument("--limit", type=int, help="only detail the first N discovered films")
    args = ap.parse_args()

    if args.phase in ("discover", "details", "all"):
        tmdb = TMDB()
        try:
            if args.phase in ("discover", "all"):
                await run_discover(tmdb)
            if args.phase in ("details", "all"):
                await run_details(tmdb, args.limit)
        finally:
            await tmdb.close()
    if args.phase in ("build", "all"):
        build_catalog()


if __name__ == "__main__":
    asyncio.run(main())
