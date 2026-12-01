# Movie Suggestions: web app

The app itself. See the [project README](../README.md) for how it works and the decisions behind it.

```powershell
npm install
npm run dev
```

Needs `.env.local` with `TMDB_API_KEY` and, for the Claude copy, `ANTHROPIC_API_KEY` (see the project README).

- `components/Flow.tsx`: the session (import, questions, recap, picks)
- `components/Theater3D.tsx`: the 3D theatre and the projected page
- `lib/engine/`: the recommendation engine (pool, questions, moods, taste insights)
- `lib/copy/claude.ts`: the Claude-written copy
- `app/api/`: `pool`, `copy`, `film` (cast, reviews, streaming), `rss`
- `data/`: the engine's static data (public TMDB and MovieLens aggregates), exported from `../analysis`
- `public/theater/`: the theatre model and its baked lightmap
- `scripts/`: the Blender export and bake, plus engine checks (run with `npx tsx scripts/<name>.mts`)
