/** One film from the user's Letterboxd history (CSV export or RSS), as sent to the server. */
export type UserFilm = {
  name: string;
  year: number | null;
  rating: number | null; // 0.5–5
  liked: boolean;
  watched: boolean;
  rewatches: number;
  watchlist: boolean;
  ratedOn: string | null; // ISO date
  tmdbId?: number | null; // RSS gives it directly
};

export type Tier = "hidden gem" | "middle" | "well-known";

/** A film in the ~150-film session pool. */
export type PoolFilm = {
  id: number;
  title: string;
  year: number;
  runtime: number;
  genres: string[];
  directors: string[];
  lang: string;
  voteAvg: number;
  publicRating: number; // out of 5
  mlRatings: number;
  popularityZ: number;
  tier: Tier;
  onWatchlist: boolean;
  /** more widely seen than the discovery band (a new pick, not from the watchlist): only offered if the user opts in */
  mainstream: boolean;
  shelf: number;
  fit: number;
  predicted: number; // predicted stars
  microgenre: string;
  depth: number;
  baseScore: number;
  poster: string;
  backdrop: string;
  overview: string;
  tagline: string;
  writers: string[];
  countries: string[];
  cert: string;
  cast: string[]; // top 5 billed
  /** The user's highly rated films most similar to this one (how people who rate like them see it). */
  because: { title: string; year: number; rating: number }[];
  /** Actors in this film the user consistently rates highly. */
  favActors: { name: string; films: number; avg: number; best: string }[];
  /** Two actors in this film who share the screen in films the user loved. */
  pair: { a: string; b: string; films: string[]; avg: number } | null;
};

export type InsightGroup = "all" | "laugh" | "romcom" | "feel" | "edge" | "adventure" | "animated" | "true";
export type Insight = { kind: string; group: InsightGroup; kicker: string; big: string; line: string };

export type ProfileStats = {
  films: number; // rows in the user's history
  matched: number; // matched to the catalog
  rated: number;
  avgRating: number | null;
  watchlist: number;
  tasteCenters: number;
  topDirector: { name: string; films: number; avg: number } | null;
  topDecade: { decade: number; share: number } | null;
  avgRuntime: number | null;
  contrarian: { title: string; year: number; rating: number; publicRating: number } | null;
};

export type PoolResponse = { pool: PoolFilm[]; stats: ProfileStats; insights: Insight[] };
