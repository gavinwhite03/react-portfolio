# Signals (v1): 93 per film

Every signal is computed for one user and one film, using only that user's *training* history.
A learned model (ridge regression, fitted on the user's ratings) weights them, and the output is
turned into a **match score out of 10**: the share of the catalog the film beats for this user
(8.7 = a better match than 87% of all films).

"Weight" below means how strongly a logged film counts: your rating minus your average,
divided by your rating spread, plus a bonus for likes and rewatches.

## 1. Taste per feature: 26 signals
For each of 13 features: **genre, keyword, mg_cluster** (one of 80 "microgenres": films grouped by shared keywords), **director, cast** (top 8), **writer, company, collection** (franchise), **language, country, decade, runtime** (band), **certification** (US rating: G/PG/PG-13/R).

| Signal | Checks |
|---|---|
| `part_affinity_<feature>` | How much you **like** films with this film's feature values: average of the *positive* weights of films you've logged that share them, shrunk toward 0 when you've seen few |
| `part_aversion_<feature>` | How much you **dislike** them: the same, using only *negative* weights. Kept separate, because loving some horror and hating other horror is different from being neutral |

## 2. What you never watch: 7 signals
| Signal | Checks |
|---|---|
| `part_avoidance_<feature>` for genre, mg_cluster, decade, company, language, country, certification | How often you watch films with these values compared with how common they are in the catalog (log ratio). Negative = you steer clear of it, even without rating anything |

## 3. Film-level and comfort zone: 19 signals
| Signal | Checks |
|---|---|
| `part_quality` | Crowd rating, adjusted for vote count (few votes pulled toward average) |
| `mean_rating` | Raw TMDB average rating |
| `part_credibility` | log10(vote count): how established the film is |
| `part_discovery` | How much more obscure the film is than what you usually watch |
| `band_core` / `band_wide` | Inside your usual popularity range (tight / loose) |
| `band_low` / `band_high` | Far more obscure / far more mainstream than you usually go |
| `qual_band` | Distance from the crowd-rating level you usually watch |
| `bandg_tight` / `bandg_loose` | Inside your usual quality range (tight / loose) |
| `year_z` | Newer or older than your typical film |
| `part_era` | Distance from your typical era (either direction) |
| `runtime_dist` | Distance from your typical runtime |
| `pop_era` | Popularity compared with other films from the same year (a cult classic from 1975 vs. a 2023 blockbuster) |
| `hype` | Current buzz compared with all-time votes (trending now vs. old favorite) |
| `is_doc` / `is_anim` / `is_short` | Documentary / animation / under 60 minutes |

## 4. Collaborations: 2 signals
| Signal | Checks |
|---|---|
| `part_collab` | Your average rating (above or below your average) for films sharing **both** the director and a cast member (e.g. Chazelle + Gosling) |
| `part_collab_n` | How many such films you've rated |

## 5. Most similar films you've rated: content (`reg_*`), 10 signals
Similarity uses genres, keywords, director, cast, writers, companies, collection, language, country, decade, runtime and certification.

| Signal | Checks |
|---|---|
| `reg_knn1` / `3` / `10` / `25` | How you rated the 1 / 3 / 10 / 25 most similar films you've rated (similarity-weighted, relative to your average) |
| `reg_cen` | The same across *all* your rated films, weighted by similarity |
| `reg_load` | How similar the closest 10 are: how much evidence the kNN signals have |
| `reg_knn_neg3` / `neg10` | Similarity to the 3 / 10 closest films you **disliked** |
| `reg_wl_max` | Similarity to the closest film on your watchlist |
| `reg_wl_cos` | Similarity to your watchlist as a whole |

## 6. Most similar films you've rated: plot text (`txt_*`), 10 signals
The same 10 signals as section 5, but similarity comes from the **plot overview and tagline** (TF-IDF word matching). It catches similar *stories* that don't share tags.

## 7. TMDB recommendation graph (`rec_*`), 6 signals
Our stand-in for collaborative filtering (`ials`): TMDB builds "if you liked X, try Y" lists from its users' behavior.

| Signal | Checks |
|---|---|
| `rec_in_mean` | Average rating (relative to your average) of films you've rated that **recommend this film** |
| `rec_in_pos` / `rec_in_neg` | How many films you liked / disliked recommend it |
| `rec_out_mean` | How you rated the films **this film recommends** |
| `rec_n` | Total number of links between this film and your rated films (evidence) |
| `rec_wl` | How many watchlist films recommend it |

## 8. Percentile versions: 13 signals
`reg_knn1/3/10/25/neg3/neg10_pct`, `txt_knn1/3/10/25/neg3/neg10_pct` and `rec_in_mean_pct`: the same signal, expressed as a percentile against a fixed 3,000-film catalog sample. This gives the model a version where outliers can't dominate.

## Not available with our data
- `award_tier`: TMDB has no awards data.
- `cohort` (users similar to you): needs other users' ratings; the TMDB rec graph is the stand-in.
- `mood`: will come from keyword clusters plus the Mood question once the questions are wired in.
