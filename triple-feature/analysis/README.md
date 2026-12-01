# Scoring test bench

Steps 1–2 of the recommendation engine (see SPEC.md §5): build a catalog of every TMDB film with 50+ votes, then score each one for a Letterboxd user.

## Setup (once)
1. Paste your TMDB **API Read Access Token** after `TMDB_TOKEN=` in `analysis/.env`, and your Letterboxd username after `LETTERBOXD_USER=`.
2. Put your Letterboxd export `.zip` (letterboxd.com → Settings → Data → Export) in `analysis/data/letterboxd/`.

## Run
```powershell
cd analysis
.venv\Scripts\python tmdb_fetch.py --limit 200   # smoke test: lists the full catalog (a few min), details only 200
.venv\Scripts\python tmdb_fetch.py               # full catalog, resumable (Ctrl+C is safe)
.venv\Scripts\jupyter notebook analysis.ipynb    # pick the "Python (movie-suggestions)" kernel
```

## Files
- `tmdb_fetch.py`: catalog download (discover → details → `data/catalog.parquet`)
- `letterboxd.py`: CSV export + RSS loaders, title/year matching to the catalog
- `scoring.py`: taste profile, per-signal scores, `WEIGHTS`, holdout evaluation, ablation
- `analysis.ipynb`: the test bench (regenerate with `python build_notebook.py`)
