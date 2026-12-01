"""Run the dev-set analysis end to end and print every parameter and result.

Does NOT run the blind test (that stays locked until tuning is done).
Usage: python run_analysis.py [--weights '{"keywords": 0.5}']
"""

import argparse
import json

import numpy as np
import pandas as pd

import evaluation as ev
import letterboxd as lb
import scoring as sc

pd.set_option("display.width", 220)
pd.set_option("display.max_columns", 20)
pd.set_option("display.max_colwidth", 45)

ap = argparse.ArgumentParser()
ap.add_argument("--weights", default="{}")
args = ap.parse_args()
weights = json.loads(args.weights)

catalog = sc.prepare_catalog(pd.read_parquet("data/catalog.parquet"))
user = lb.match_to_catalog(lb.load_export("data/letterboxd"), catalog)


def section(t):
    print(f"\n===== {t} =====")


section("DATA")
rated = user[user["rating"].notna()]
print(f"catalog films: {len(catalog):,}")
print(f"your films: {len(user)} | rated {len(rated)} | liked {int(user.liked.sum())} | "
      f"watchlist {int(user.on_watchlist.sum())} | rewatched {int((user.rewatches > 0).sum())}")
w = user[user["watched"]]
print(f"watched matched to catalog: {w.in_catalog.sum()}/{len(w)} ({w.in_catalog.mean():.0%}) | "
      f"rated matched: {rated.in_catalog.sum()}/{len(rated)}")
print("rating distribution:", rated["rating"].value_counts().sort_index().to_dict())
print(f"mean {rated.rating.mean():.2f}, std {rated.rating.std():.2f}")
print("unmatched rated films (sample):",
      rated[~rated.in_catalog][["name", "year", "rating"]].head(12).values.tolist())

section("SPLIT")
dev, blind = ev.make_blind_split(user)
print(f"dev rated: {len(ev._rated(dev))} | blind test (locked): {len(blind)}")

section("PROFILE (dev only)")
prof = sc.build_profile(dev, catalog)
print(f"quality_sensitivity (corr of your stars with TMDB): {prof['quality_sensitivity']:.3f}")
print(f"pop_mean 10^{prof['pop_mean']:.2f} votes (std {prof['pop_std']:.2f}) | "
      f"runtime_mean {prof['runtime_mean']:.0f} (std {prof['runtime_std']:.0f})")
for col in ["genres", "directors", "keywords", "cast", "decade", "original_language", "countries"]:
    a = prof["affinities"][col]
    a = a[a["n"] >= 2]
    print(f"{col} TOP:", [(v, round(x, 2), n) for v, x, n in a[["value", "affinity", "n"]].head(6).values])
    print(f"{col} BOTTOM:", [(v, round(x, 2), n) for v, x, n in a[["value", "affinity", "n"]].tail(4).values])

section("CROSS-VALIDATION (5-fold, dev)")
oof = ev.cv_components(dev, catalog, k=5)
print(ev.report(oof, catalog, weights).round(3).to_string())

section("ABLATION (dev)")
print(ev.ablation(oof, weights).round(3).to_string())

section("BIGGEST MISSES (dev)")
calib = ev.fit_calibration(sc.combine(oof, weights), oof["rating"])
print(f"calibration: stars = {calib[0]:.2f} + {calib[1]:.3f} x score")
print(ev.film_table(oof, weights, calib).head(15).to_string())

section("BEST CALLS (dev)")
ft = ev.film_table(oof, weights, calib)
print(ft[ft.error.abs() <= 0.5].sort_values("rating", ascending=False).head(8)[["name", "year", "rating", "predicted"]].to_string())

oof.to_parquet("data/dev_oof.parquet")
