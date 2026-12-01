"""Second pass over the catalog: TMDB recommendations (a collaborative signal built from
TMDB users' behavior, our stand-in for iALS) and the US age certification.

Writes data/enrich.jsonl (resumable) and data/enrich.parquet.
Usage: python tmdb_enrich.py [--limit N]
"""

import argparse
import asyncio
import json

import pandas as pd
from tqdm import tqdm

from tmdb_fetch import CATALOG_FILE, DATA, TMDB, read_jsonl

ENRICH_JSONL = DATA / "enrich.jsonl"
ENRICH_FILE = DATA / "enrich.parquet"


def us_cert(release_dates: dict) -> str | None:
    for country in (release_dates or {}).get("results", []):
        if country.get("iso_3166_1") == "US":
            certs = [r.get("certification") for r in country.get("release_dates", []) if r.get("certification")]
            return certs[0] if certs else None
    return None


async def fetch(tmdb: TMDB, mid: int) -> dict | None:
    d = await tmdb.get(f"/movie/{mid}", append_to_response="recommendations,release_dates")
    if not d:
        return None
    recs = [r["id"] for r in (d.get("recommendations") or {}).get("results", [])]
    return {"id": mid, "rec_ids": recs, "cert_us": us_cert(d.get("release_dates"))}


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int)
    args = ap.parse_args()
    ids = pd.read_parquet(CATALOG_FILE, columns=["id"])["id"].tolist()[: args.limit]
    done = {r["id"] for r in read_jsonl(ENRICH_JSONL)} if ENRICH_JSONL.exists() else set()
    todo = [i for i in ids if i not in done]
    print(f"{len(ids):,} films, {len(todo):,} to enrich")
    tmdb = TMDB()
    try:
        with ENRICH_JSONL.open("a", encoding="utf-8") as out, tqdm(total=len(todo), desc="enrich") as bar:
            for i in range(0, len(todo), 500):
                chunk = todo[i : i + 500]
                for row in await asyncio.gather(*(fetch(tmdb, m) for m in chunk)):
                    if row:
                        out.write(json.dumps(row) + "\n")
                out.flush()
                bar.update(len(chunk))
    finally:
        await tmdb.close()
    rows = {r["id"]: r for r in read_jsonl(ENRICH_JSONL)}
    pd.DataFrame(rows.values()).to_parquet(ENRICH_FILE, index=False)
    print(f"Wrote {ENRICH_FILE} with {len(rows):,} films")


if __name__ == "__main__":
    asyncio.run(main())
