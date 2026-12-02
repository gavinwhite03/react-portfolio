# Triple Feature

A web app that reads your Letterboxd history, asks a few questions about tonight, and picks three films for you. The
whole thing plays out inside a 3D movie theatre: you walk in, take your seat, and each page is projected onto the
screen.

It also has **Rerate** at `/triple-feature/rerate`, a quick way to rerate your whole Letterboxd history and export a
CSV that changes ratings only, leaving your diary as it is. See [Rerate](#rerate).

```
web/        the app (Next.js 16, React 19, TypeScript, three.js)
analysis/   the research bench (Python): catalog download, model experiments, and the export of the app's data
SPEC.md     the original product spec (early sections are superseded where this README differs)
```

## Running it

```powershell
cd web
npm install
npm run dev
```

`web/.env.local` needs:

| Variable | What for |
|---|---|
| `TMDB_API_KEY` | cast photos, reviews and streaming services for each pick (a v3 key or a v4 read token) |
| `ANTHROPIC_API_KEY` | the Claude-written copy (optional: without it, template copy is used) |
| `CLAUDE_MODEL` | optional model override |

The engine data in `web/data/` (~58 MB) is committed, so the app runs without the Python side. To rebuild it, see
[analysis/README.md](analysis/README.md) and `analysis/export_app_data.py`. The analysis notebooks, charts and CSVs
are built from a personal Letterboxd history, so they aren't committed. The notebooks regenerate from the
`build_*_notebook.py` scripts.

## How a session works

1. **Landing.** All black: "Take your seat". "Enter the theatre" walks you down the aisle to your seat and the
   projector warms up. The house lights are on; **Play** dims them.
2. **Import.** Drop your Letterboxd export `.zip` (parsed in the browser), or type a username to use the public RSS
   feed (last ~50 diary entries, no watchlist). The history is saved in `localStorage` on your device only, so you can
   skip this next time.
3. **Loading.** Live counts while `POST /api/pool` matches your films and builds your pool (about 1 s; the counts stay
   up for a few seconds so they can be read).
4. **Questions.** Adaptive: up to 7 questions, each chosen to split what's left of your pool.
5. **Recap.** A few insights about your taste. Claude writes them; each card shows only a loading line until its
   text is ready.
6. **Three picks**, one at a time, then a summary. Each can be swapped.

## The data and the decisions behind it

All the data on the server is public (TMDB metadata, MovieLens rating aggregates). **Nothing about the user is
stored on the server**: routes are stateless, and the history lives in the browser. There's no Letterboxd scraping:
we only read the user's own export or their public RSS feed.

### The model

- **Catalog:** every TMDB film with 50+ votes (`analysis/tmdb_fetch.py`). 9,000 of them have enough MovieLens ratings
  to be recommended.
- **Predicted stars** blend collaborative filtering with quality: the user's mean + SVD taste-direction similarity +
  item-kNN on their own ratings + item bias + TMDB quality. The blend weights are fit per user with ridge regression on
  out-of-fold predictions of their own ratings.
- **kNN without the 490 MB rating matrix:** a uint8 similarity table from the 9,000 recommendable films to the 5,000
  most-rated films (which cover ~92% of what people rate). It matches exact kNN at r = 0.99.
- **Taste centers:** k-means over the films you rated above expectation (k chosen by silhouette). Each center
  becomes a "shelf" of on-theme films.
- New releases (last 365 days) are never recommended and are left out of training.

### The pool (~150 films per session)

| Part | Rule |
|---|---|
| Discoveries (80) | Popularity z-score 0.5–2.0, on-theme for one of your taste centers (top 10% fit), predicted at or above your average for that kind of film, public rating ≥ 3.5. Filled round-robin across shelves and popularity tiers |
| Mainstream (up to 30) | Popularity z-score 2.0–2.6 (think *Citizen Kane*, *8 Mile*, *Lock, Stock*), the same bar. **Opt-in** (see below) |
| Watchlist (up to 70) | Any popularity: you already chose them |
| Mood floor | Every mood and sub-genre option gets a few films, even ones your taste centers miss |

Films shorter than 40 minutes and anything you've already watched are excluded.

### Questions and picks

- **Watchlist or something new** comes first. Choosing "Something new" also holds for swaps: a swap never brings in a
  watchlist film. If only watchlist films are left, the swap shows a notice and lets you take one anyway.
- **"Okay with something a little more mainstream?"** comes next whenever the pool has mainstream films ("The kind
  of pick an entry-level film bro gives you."). Mainstream films are only offered on a yes, including in swaps;
  skipping the questions leaves them out.
- **Comedies stay in their lane.** A film whose main genre is Comedy (TMDB lists the main genre first: *Horrible
  Bosses* is "Comedy, Crime", *Reservoir Dogs* "Crime, Drama") is kept out of the thriller/crime, action and true-story
  moods. Comedy whodunits (Comedy + Mystery, like *Knives Out*) count as mysteries, but not as "Crime and heists".
- The other questions (mood, then its sub-genre; depth, runtime, era, comfort, company, subtitles) are picked by how
  evenly they'd split the pool.
- **The final three** are one well-known, one middle and one hidden gem (mainstream films can fill the well-known
  slot). A watchlist-only pool gives the three best watchlist films.

### "Because you loved..."

Each pick is explained with your best-loved films that are most like it: item-kNN similarity (divided by how similar
a film is to everything, so blockbusters don't match everything), taste-space closeness, and genre overlap. A
favorite only counts if it's in the same territory: animation, documentary and horror must agree, comedy must agree on
being the main genre, and the two must share a defining genre. The three picks share their favorites out, so they
don't all cite the same film.

### Copy

`POST /api/copy` sends Claude only the computed facts (insights; per pick its because-films, favorite actors, premise
and slot) and gets structured JSON back. Template copy is the fallback for any failure: no key, timeout, refusal, or
the 30 requests per hour per IP limit.

## The 3D theatre

`web/components/Theater3D.tsx`, built on three.js.

### The model

The room comes from a Blender model of a theatre (the `.blend` source isn't in the repo). `web/scripts/export-theater.py`
exports it for the web:

- Cameras, lights and decorative bolts are removed, and the screen gets a plain matte surface.
- **The seats are drawn instanced.** The model has one seat repeated by array modifiers (204 seats, about 28M
  triangles at full detail). The export keeps one seat, decimated to 5%, and writes its 204 placements to
  `theater.json`.
- Draco mesh compression; textures capped at 1024 px.

```powershell
& "C:\Program Files\Blender Foundation\Blender 4.1\blender.exe" -b "Theater 3d Model.blend" --python scripts/export-theater.py -- public/theater/theater.glb 0.05
```

### Putting the page on the screen

The page is ordinary HTML, projected onto the screen with a single CSS `matrix3d` homography computed from the screen's
corners each frame. Every page is scaled to fit the screen (no scrolling on a movie screen), and it's re-measured as
the content changes. The screen is a little taller than the model's 2.39:1 (about 2.1:1) to give pages more room.

**Zoom to screen** flies the camera in until the screen fills the window, then swaps to a flat full-window page and
**unloads the 3D scene** entirely (you can't see it anyway). "Back to seat" rebuilds it without the walk-in.

### Lighting (baked)

The room's lighting is baked into a lightmap in Blender, so the browser doesn't compute it per pixel. A rendered frame
costs about **14 ms** of GPU time against **29 ms** with live lights, about 2.1× less (1918×1794, measured with a WebGL
timer query).

`web/scripts/bake-theater.py`:
- Gives every room object a second UV map laid out for the lightmap.
- Bakes with Cycles, with every surface temporarily white matte, since the lightmap stores light only and the browser
  multiplies in each surface's own color. It uses COMBINED rather than DIFFUSE, because Blender's diffuse pass came back
  empty on this model.
- Leaves the seats out of the trace: their 28M triangles made it impractically slow.
- Packs **three light groups into one image**, so the browser can still fade and tint each one separately:
  - **R:** the six ceiling fixtures
  - **G:** light thrown back off the screen
  - **B:** ambient occlusion

`web/scripts/pack-bake.mjs` converts the PNG to near-lossless WebP. Lossy WebP would blur the channels into each other.

```powershell
& "C:\Program Files\Blender Foundation\Blender 4.1\blender.exe" -b "Theater 3d Model.blend" --python scripts/bake-theater.py -- out.blend bake.png 1024 96
node scripts/pack-bake.mjs bake.png public/theater/bake.webp
```

Then export from `out.blend` (it carries the lightmap UVs). The 1024 px, 96-sample bake takes about 13 minutes on a
CPU.

In the browser, room surfaces use an unlit material whose shader mixes the three channels, each scaled by a color set
per frame (`FIX_GAIN`, `SCR_GAIN`):
- **House lights up:** warm light from the fixtures.
- **After Play:** the room drops almost to black. The fixtures' red LEDs still glow but light nothing, and only a faint
  wash from the screen remains.
- **Exit signs:** a soft red glow around each one, computed per pixel from distance (they're not in the bake). Its color
  is `EXIT_GLOW`.

If the lightmap can't load, the room falls back to live lighting: a spotlight and a glow at each modeled fixture.

### Keeping it cheap

- The scene only re-renders while something changes (the lights fading, mouse parallax, walking in, zooming), at
  about 30 fps.
- It renders at full quality (4× MSAA) when still and at a lighter buffer while moving.
- The page's text isn't moved every frame, so the browser doesn't re-rasterize it constantly.

## Rerate

A separate page, at `/triple-feature/rerate`, for rerating your whole history quickly. Drop your export `.zip`, then:

1. **Filters.** Choose which films to rerate: only ratings set before a date ("over a year ago") and/or only some
   star levels. Everything else keeps its rating.
2. **Benchmarks.** One "bar" film per rating, the film that just earns it (a suggestion is filled in for each). Bar
   films are the fixed reference, so they're skipped in the quick pass and edge check.
3. **Quick pass.** One film at a time, one key each: `←` half a star lower, `→` half a star higher (Shift for a full
   star), Space keep, `↑` not sure. Best tier first, oldest rating first. A "not sure" film is placed on the spot:
   it gets the highest rating whose bar it matches or beats, walking one rating at a time from where it is now
   (usually 1 to 3 questions, `←` yes / `→` no).
4. **Edge check.** Per rating, two screens: tap the films that deserve half a star more, then the ones that deserve
   half a star less. Films the edge check just moved aren't offered straight back.
5. **Review & export.** Before/after chart, every film at its new rating, a change table, and the CSV downloads.

Optional tools: a **tier board** (drag or select films between ratings, or send them to the benchmark check) and
**head-to-head** ranking of one rating at a time (binary insertion), with buttons to move a ranked tier's best film up
or its worst film down.

The CSV has only `LetterboxdURI, Title, Year, Rating`, and only for films whose rating changed. Films are matched by
their `boxd.it` link, and there's deliberately no `WatchedDate`, so the import changes film ratings and leaves diary
entries, reviews and tags as they are. Diary entries keep the rating you gave on the day. A three-film test batch
(diary films first) lets you check that before importing everything. Progress and undo history live in the page, and
the session is saved in `localStorage`. Posters come from the bundled catalog (`POST /api/posters`), with no TMDB call.
Code: `lib/rerate/model.ts`, `components/Rerate.tsx`.

## Attribution

This product uses the TMDB API but is not endorsed or certified by TMDB. Streaming data is provided by JustWatch. Not
affiliated with Letterboxd. Rating data from MovieLens (GroupLens Research).
