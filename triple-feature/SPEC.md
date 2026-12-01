# Movie Suggestions: Product & Technical Spec

A mobile-first web app that reads a user's Letterboxd history, asks a few questions about tonight, and reveals up to 5 movie picks in a Spotify Wrapped-style sequence. The look borrows from films with strong colored lighting: neon magenta haze, cyan rain on glass, red gel against deep blue.

---

## 1. Decisions so far

| Area | Decision |
|---|---|
| User data | Letterboxd **CSV export upload** first; if they don't have one, **profile link → RSS feed** |
| Public data | **TMDB**: metadata, ratings, popularity, images, similar films, streaming providers |
| Flow order | **Questions first**, then taste insights, then picks |
| Copy | **Claude API** writes the insights and the "why this pick" text |
| Stack | **Next.js (App Router) + TypeScript on Vercel** |
| Storage | Temporary only: nothing about the user is stored on the server |
| Already-seen films | Excluded; **watchlist films get a boost** |
| Reveal | One pick at a time, full screen, then a summary grid |
| Streaming | Show where each pick is streaming (TMDB / JustWatch); country auto-detected, user can change it |
| Questions | Adaptive: 4–6 questions, skipping ones their history already answers |
| Share image | 5 picks + 2–3 headline taste stats |
| Recommendation engine | Draft only; to be revised step by step |
| Lighting | **A different lighting scene on each page**; answers (especially Mood) shift the tint |
| Backgrounds | Abstract haze and grain on question pages; color-graded TMDB backdrops on pick reveals |
| Device | Mobile-first vertical story pages, scaled up for desktop |

---

## 2. User flow

```
Landing → Import → Loading/analysis → Q1…Q6 → Taste recap (3–4 pages) → Pick 1…5 reveals → Summary grid
```

1. **Landing.** One headline, one button. A short note on privacy: "Your data never leaves this session."
2. **Import.**
   - Main option: drop the Letterboxd export `.zip`, or the individual CSVs. A short how-to explains where to find it: letterboxd.com → Settings → Data → Export.
   - Fallback: "No export? Paste your profile link" (a username or `letterboxd.com/<user>` both work) → RSS.
   - If they used RSS, show a note: "Using your last ~50 diary entries. Upload your export for sharper picks."
3. **Loading / analysis.** An animated scene with live counters ("Matched 412 films… Found 38 directors…") while matching against TMDB runs. This page doubles as the first taste of the visual style.
4. **Questions (4–6, adaptive; see §3).** One question per page. Each page also carries a one-line data hint drawn from their history (e.g. "Your average watch runs 118 min") so it still feels personal before the recap. Questions can be skipped, and there's a "Skip to picks" escape on every page.
5. **Taste recap (3–4 pages).** Wrapped-style insights written by Claude from computed stats: top director, signature decade, highest-rated genre, a contrarian take ("You rated *X* 2★; the world gives it 4.3★").
6. **Pick reveals (up to 5).** Full-screen backdrop, title, year, runtime, a "why" written for this user, a match score, where to stream it, and links to TMDB and Letterboxd. A "Swap this one" button replaces just this pick with the next-best candidate.
7. **Summary grid.** All 5 posters and a "Start over" button, plus a **shareable image**: the 5 posters with titles and 2–3 headline taste stats (e.g. top director, signature decade), styled in their Mood scene. It's rendered on the server with Next's `ImageResponse`, sized for stories (1080×1920), and generated on demand, never stored.

**Streaming country:** detected automatically from Vercel's geo header (`x-vercel-ip-country`), falling back to the browser locale. The results pages show the current country (e.g. "Streaming in 🇺🇸 US") with a dropdown to change it, which reloads the providers.

---

## 3. The questions

Each answer becomes a set of **filters** (hard rules that remove films) and **weights** (soft score adjustments). See §5.

**The question set adapts to the user's history.** Before the questions, the profile is checked for strong patterns, and questions whose answer is already obvious are skipped or reshaped:
- **Era:** if ≥ 70% of their highly rated films come from one era, skip the question and use that as a soft preference. Otherwise ask it.
- **Runtime:** if their history covers a narrow runtime band, reshape the question as a confirmation: "You usually stick to under 2 hours. Same tonight?"
- **Comfort vs. stretch:** if their history is very broad (many genres and countries), frame the stretch end around what's still missing from it.
- Mood, Easy vs. deep, and Context are always asked, because they're about tonight rather than long-term taste.
- With RSS-only data (~50 films), patterns are less reliable, so fewer questions are skipped.
- A user sees 4–6 questions. Skipped questions show up later in the recap as an insight ("We didn't ask about era: 82% of your 5★ films are post-2010").

| # | Question | Options | How it's used |
|---|---|---|---|
| 1 | **Mood tonight** | Neon & tense · Warm & funny · Slow & devastating · Weird & dreamlike · Big & thrilling | Maps to sets of genres and TMDB keywords. Also sets the lighting tint for the rest of the flow |
| 2 | **Easy watch vs. deep thinker** | Slider, 1–5 | Low end favors comedy, action, animation and lighter keywords. High end favors drama and mystery, keywords like *philosophy*, *existentialism*, *nonlinear timeline*, and longer, more acclaimed films |
| 3 | **Comfort vs. stretch** | Slider, 1–5 | How much a film's closeness to their taste counts versus how new it is: unfamiliar genres, directors, countries and languages |
| 4 | **Era** | Classic (<1980) · 80s–90s · 2000s · Recent (2015+) · Any | A hard filter, or a soft preference when "Any" |
| 5 | **Runtime** | Under 100 min · Normal · Epic (150+) · Any | A hard filter |
| 6 | **Context + popularity** | Who's watching: Alone · Date · Group. Then: Crowd favorite · Hidden gem · Either | Context changes genre weights (date → romance and comedy up, gore down; group → crowd-pleasers). Popularity uses TMDB's vote count as a percentile |

---

## 4. Data pipeline

### 4.1 Input parsing (in the browser)
- Parse the `.zip` and CSVs **in the browser** with `jszip` and `papaparse`. Only the rows we need are sent to the server, and nothing is written to disk.
- Files used from the export:
  - `ratings.csv`: Name, Year, Rating (0.5–5)
  - `watched.csv`: every film they've logged (used to exclude seen films)
  - `diary.csv`: watch dates and rewatches (for recency and comfort films)
  - `likes/films.csv`: liked films (a positive signal even without a rating)
  - `watchlist.csv`: films to boost
- **RSS fallback:** a server route fetches `https://letterboxd.com/<user>/rss/` and parses the XML. Each item includes `tmdb:movieId`, `letterboxd:memberRating`, `letterboxd:watchedDate` and `letterboxd:rewatch`, so no TMDB matching is needed. RSS has no watchlist, so the watchlist boost is unavailable in this mode.

### 4.2 Matching films to TMDB
- CSV rows have only a title, a year and a `boxd.it` short link, so we match them with TMDB search (`/search/movie?query=&year=`). Try the year ±1 if the exact year finds nothing.
- **Cap the work:** match all rated and liked films plus the 150 most recent watched-only films, at most ~500 films. Run requests in parallel batches of about 20 to stay under TMDB's rate limit.
- For each matched film, fetch `/movie/{id}?append_to_response=keywords,credits,watch/providers,recommendations` in a single request.
- **Caching:** TMDB data is public, so we cache it (Next `fetch` with `revalidate: 86400`, plus Vercel's Data Cache). Repeat lookups of popular films become nearly free. This is the only caching, and none of it is user data.

### 4.3 Where state lives (temporary storage)
- The user's parsed history, answers and results live **only in browser memory** (React state, or a Zustand store). Closing the tab deletes everything.
- Server routes are **stateless**: each request carries what it needs and nothing is saved. No database, no accounts.
- Optional: keep things in `sessionStorage` so a page refresh doesn't lose progress (it's cleared when the tab closes).

### 4.4 API routes
| Route | Purpose |
|---|---|
| `POST /api/match` | Takes `{title, year}[]` and returns TMDB IDs plus film details (streams progress for the loading page) |
| `GET /api/rss?user=` | Fetches and parses the Letterboxd RSS feed |
| `POST /api/recommend` | Takes the taste profile, answers and exclusion list; returns ranked candidates |
| `POST /api/copy` | Calls Claude to write the recap insights and each pick's "why" |
| `GET /api/share` | Generates the shareable summary image |

---

## 5. Recommendation engine

> **Under revision, step by step.** Steps 1–2 below are decided and being tested in `analysis/`. Everything after them (§5.1–5.3) is the older draft.

### Decided steps
1. **Build a local catalog of every TMDB movie with 50+ votes.** `analysis/tmdb_fetch.py` walks TMDB's discover endpoint in release-date windows (each query is capped at 10k results, so windows split until they fit), then fetches details with keywords and credits for each film. The output is `catalog.parquet`. It's public data, so storing it doesn't break the "no stored user data" rule, and it replaces most of the per-request TMDB calls in §4.2 (user films are matched against the local catalog first).
2. **Score every unseen catalog film for the user.** There's one score per signal (genre, keywords, director, writers, cast, cinematographer, composer, country, language, decade, popularity fit, quality × how much they agree with the crowd, runtime fit, watchlist), combined with tunable weights. Each signal is checked with a holdout test: hide 20% of their ratings and measure whether the scores would have predicted them. A signal-by-signal ablation shows which signals actually help.

### Earlier draft (pending revision)

Deterministic and explainable. Claude writes the words but doesn't pick the films, so every claim it makes is backed by data.

### 5.1 Taste profile
- **Weight per film:** `w = rating − user's average rating`. A like with no rating counts +0.5; a watched film with no rating counts 0. Rewatches add +0.3.
- Build weighted profiles over **genres, keywords, directors, top-3 cast, decade, original language and runtime band**. Normalize each into a vector.
- **Also stored for insights:** top director by count × average rating, signature decade, average runtime, how far their ratings are from TMDB's on average (their contrarian streak), and their most-rewatched films.

### 5.2 Candidate pool (~300–600 films)
1. TMDB `recommendations` for their top ~20 films by weight
2. TMDB `discover` queries driven by their top genres and keywords combined with the Mood mapping
3. Every film on their watchlist (CSV only)
4. A "stretch" pool: well-rated films from genres and countries they rarely watch (used when the Comfort/Stretch slider is high)

Then remove: anything in `watched.csv` or the RSS feed, films with fewer than ~50 votes (unless "Hidden gem" was chosen, which lowers the threshold), and films that fail the hard filters (era, runtime).

### 5.3 Scoring
```
score = a·tasteSimilarity        // cosine similarity of film features vs. the taste profile
      + b·moodMatch              // overlap with the Mood genre/keyword set
      + c·depthMatch             // fit with the easy ↔ deep slider
      + d·noveltyBonus           // grows with the Comfort/Stretch slider
      + e·popularityFit          // crowd favorite ↔ hidden gem
      + f·contextFit             // alone / date / group adjustments
      + g·quality                // TMDB vote average, adjusted for vote count
      + watchlistBoost           // fixed bonus if on their watchlist
```
- The Comfort/Stretch slider moves weight between `a` and `d`.
- **Diversity:** choose the final 5 with MMR (maximal marginal relevance) so they don't all share a director or subgenre. Keep the next ~10 in reserve for "Swap this one".
- For each pick, record the top 2–3 reasons it scored well, e.g. `similarTo: [Drive, Nightcrawler]`, `mood: neon`, `onWatchlist`. These are passed to Claude.

---

## 6. Claude API usage
- **One server-side call per run**, in `/api/copy`, after the picks are chosen. The input is compact JSON: profile stats, answers, and the 5 picks with their reasons. The output is structured JSON with insight cards (headline and body) and each pick's `why` (≤ 2 sentences).
- **Model:** `claude-sonnet-5-5` for quality; `claude-haiku-5-5` if cost or speed matters more. Confirm pricing and limits before launch.
- **Prompt rules:** second person; reference real films from their history; no spoilers; only claim things present in the provided data; tone like a smart friend who works at a video store, not marketing copy.
- **Fallback:** if the call fails or times out (~8s), use template copy so the flow never breaks.
- The API key lives only in a Vercel environment variable (`ANTHROPIC_API_KEY`). Add per-IP rate limiting on `/api/copy` to keep costs bounded.

---

## 7. Design system

### 7.1 Lighting scenes
Each page is a "scene": a dark base, one or two colored light sources, haze and grain.

| Scene | Base | Key light | Rim/accent | Used for |
|---|---|---|---|---|
| **Hologram** | `#0d0418` | magenta `#ff2bd6` | violet `#7b2cff` | Landing, Mood |
| **Rain glass** | `#020b16` | cyan `#00c8ff` | amber `#ffb347` | Import, Era |
| **Red gel** | `#05030f` | red `#ff1a2e` | cobalt `#1f3cff` | Deep thinker, Recap |
| **Sodium** | `#120804` | orange `#ff7a1a` | teal `#00b3a4` | Runtime, Context |

- The **Mood** answer sets an accent tint that carries through the recap and reveals.
- Technique: layered radial gradients for the light sources, a blurred, drifting haze layer (CSS `filter: blur` on animated blobs, or a small WebGL shader if performance allows), an SVG noise overlay for grain, and subtle scanlines on Hologram scenes.
- **Pick reveals:** TMDB backdrop at full bleed, run through a duotone gradient map in the scene's colors (CSS `mix-blend-mode`), with vignetting and grain. Letterbox bars (2.39:1) slide in on desktop.

### 7.2 Type & motion
- Display type: a condensed, high-contrast face (e.g. *Bebas Neue* or *Anton*) with a neon text-glow. Body type: *Inter*.
- **Framer Motion** for page transitions: a light sweep, and a hue cross-fade between scenes. Big stats count up. Tap or swipe to advance, Wrapped-style, with progress dots at the top.
- Respect `prefers-reduced-motion` (turn off haze drift and use fades instead), and keep text contrast at WCAG AA or better even over glow.

---

## 8. Project structure

```
app/
  page.tsx                 # landing
  import/page.tsx
  flow/page.tsx            # questions → recap → reveals → grid (one client-side state machine)
  api/{match,rss,recommend,copy,share}/route.ts
components/
  scenes/                  # Scene, Haze, Grain, Duotone
  questions/               # Slider, ChoiceCards, ...
  reveal/                  # PickCard, SummaryGrid
lib/
  letterboxd/              # csv + rss parsers
  tmdb/                    # client, matching, caching
  engine/                  # profile, candidates, scoring, mmr
  copy/                    # Claude prompt + template fallback
  store.ts                 # Zustand session store
```

**Environment variables:** `TMDB_API_KEY` (a TMDB "API Read Access Token"), `ANTHROPIC_API_KEY`.

---

## 9. Legal & attribution
- TMDB requires its logo and the line "This product uses the TMDB API but is not endorsed or certified by TMDB." Streaming data needs "Powered by JustWatch".
- Add "Not affiliated with Letterboxd." We only read the user's own export, or their public RSS feed, which Letterboxd provides for this purpose. No scraping.

---

## 10. Build phases
1. **Visual prototype:** scenes, transitions and question pages with fake data. Tune the look on a phone.
2. **Data:** CSV and RSS parsing, TMDB matching with progress, taste profile.
3. **Engine:** candidates, scoring, MMR, swapping a pick.
4. **Copy:** Claude integration plus template fallback.
5. **Polish:** streaming providers, share image, reduced motion, error states (empty or private profile, bad zip, no matches), deploy to Vercel.

## 11. Open questions
- **Recommendation engine (§5):** under revision, to be worked through step by step.

## 12. Web app (first build)

The app lives in `web/` (Next.js 16, App Router, TypeScript). Run it with `npm run dev` in `web/`.

**Engine port.** The recommendation engine from `analysis/` (CF + quality blend, taste centers, bookshelf, 150-film session pool, adaptive questions, final 3) is ported to TypeScript, so the whole app runs on Vercel with no Python service.
- `analysis/export_app_data.py` writes the static engine data to `web/data/` (~58 MB, all public TMDB + MovieLens aggregates): `films.json` (catalog for matching), `cf.json` (model constants, per-film bias / popularity / public rating / microgenre depth / display metadata), `cf_V.bin` (SVD item factors), `knn_sim.bin`.
- **kNN without the 490 MB rating matrix:** a uint8 similarity table from the 9,000 recommendable films to the 5,000 most-rated films (which cover ~92% of what a user rates). It matches the exact kNN signal at r = 0.99 (97% top-300 overlap); per-film top-K neighbor lists were tested and rejected (r = 0.54 at K = 100).
- Against the Python pool for the same export, the TS pool shares 126 of 150 films; predicted stars correlate 0.98. The remaining differences come from k-means and fold randomness.

**Request flow.** The export is parsed in the browser (`jszip`, `papaparse`). `POST /api/pool` matches films to the catalog and returns the pool plus profile stats, in about 1 s. It is stateless. The questions, final 3 and "Swap this one" all run client-side on the pool. `GET /api/rss?user=` is the RSS fallback.

**Changes from earlier sections.** The reveal shows **3 picks** (well-known / middle / hidden gem, or the 3 best watchlist films), not 5. Questions follow `analysis/questions.py`, not the §3 table.

**Look (current).** The background is a rain-on-glass video loop (`web/public/video/rain.mp4`, a 1.3 MB grayscale 720p re-encode) lit by one neon color per page. The color advances on every page change and cross-fades. Panels and buttons are black with clipped corners.

**Film page.** Predicted stars are not shown. The page has:
- **Why you'll like it**, built from the user's best-loved films most like the pick. The match combines item-kNN similarity, taste-space closeness and genre overlap.
- **The top 5 cast**, with actors the user rates highly marked.
- **Actor pairs** the user loved together, counted only across different franchises.
- Director, writers, tagline, certificate, crowd rating and synopsis.

**Recap insights.** These are genre-aware and vary per session. The server computes candidates for each mood genre group and for the whole history: volume, director, actor, duo, contrarian, "you saw something they didn't", signature decade, perfect scores and comfort rewatch. The client leads with the group the session leaned toward (the mood answer, else the picks' shared genre), shows at most one insight per kind, and draws them at random.

**Claude copy.** `POST /api/copy` (`lib/copy/claude.ts`) sends only the computed facts: the chosen insights, and per pick the because-films, favorite actors, pair, premise and slot. It uses `claude-opus-5-5` (override with `CLAUDE_MODEL`) at low effort, with JSON-schema structured output and server-side refusal fallback. Claude rewrites the insight labels and lines and writes each pick's "why". The template copy shows immediately and is replaced when Claude's arrives. Any failure (no key, timeout, refusal, rate limit of 30 requests per hour per IP) keeps the template. Needs `ANTHROPIC_API_KEY`.

**"Because you loved" selection.** Similarity is divided by the square root of a film's average similarity, so hugely popular films stop matching everything. A tone gate requires comedy, horror, animation and documentary status to agree. The three picks on screen share their candidate films out, so they don't cite the same favorite.

**Not built yet:** streaming providers, share image, sessionStorage persistence. The deploy story for the 45 MB `knn_sim.bin` is also open: commit it, or fetch it from blob storage at build time.
