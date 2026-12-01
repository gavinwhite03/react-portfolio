/**
 * Claude writes the recap insights and each pick's "why you'll like it" (SPEC §6). Claude only rewords facts the
 * engine computed; it never picks films. If the call fails, times out or is refused, the caller keeps the
 * template copy, so the flow never breaks.
 */
import Anthropic from "@anthropic-ai/sdk";

// ---------------------------------------------------------------- request / response shapes

export type CopyInsight = { kind: string; kicker: string; big: string; line: string };
export type CopyPick = {
  id: number;
  title: string;
  year: number;
  genres: string[];
  directors: string[];
  cast: string[];
  tagline: string;
  overview: string;
  slot: string; // "well-known" | "middle" | "hidden gem" | "from your watchlist"
  publicRating: number;
  because: { title: string; rating: number }[];
  favActors: { name: string; films: number; avg: number; best: string }[];
  pair: { a: string; b: string; films: string[]; avg: number } | null;
};
export type CopyRequest = {
  insights: CopyInsight[];
  picks: CopyPick[];
  profile: { rated: number; avgRating: number | null };
  answers: { question: string; answer: string }[];
};
export type CopyResponse = {
  insights: { kicker: string; line: string }[]; // same order as the request
  picks: { id: number; why: string }[];
  source: "claude";
};

const MODEL = process.env.CLAUDE_MODEL || "claude-opus-5-5";

const SYSTEM = `You write the copy for a movie-recommendation app with a neo-noir, cinematic voice. Readers are
film fans who log their watches on Letterboxd. Write in second person, like a smart friend who works at a
video store: specific, warm, a little dry. Never marketing copy, no exclamation marks, no emoji.

Hard rules:
- Use ONLY facts in the provided JSON. Never invent films, ratings, awards, actors, or plot details.
- No spoilers: nothing past the premise in the overview, no endings, twists, or deaths.
- Never mention predicted scores, algorithms, MovieLens, "data", or "the model".
- Film titles appear exactly as given.

Insights: for each input insight, rewrite "kicker" (2 to 4 words, a label) and "line" (one or two sentences,
max 30 words) around the given "big" value. The big value is already displayed huge right above the line, so
the line must not contain it again; build on it instead. Keep every other number exactly as given. Each insight
stands alone (no "this one" referring to something not shown). Return them in the same order.

Picks: for each pick, write "why" in 2 or 3 short sentences (hard limit 55 words) on why this person will like it.
Ground it in the evidence: the films in "because" (their own highly rated films that are most like this one;
name at most two, only if the genres genuinely connect), favorite actors (with their numbers; "best" is the
film with that actor the reader rated highest, not the actor's best work, so phrase it as theirs), and an actor
pair they loved together. Mention the slot's angle in passing (hidden gem = few people have seen it; watchlist =
they already wanted to see it). If the evidence is thin, lean on the premise and tone instead of stretching.`;

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["insights", "picks"],
  properties: {
    insights: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["kicker", "line"],
        properties: { kicker: { type: "string" }, line: { type: "string" } },
      },
    },
    picks: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "why"],
        properties: { id: { type: "integer" }, why: { type: "string" } },
      },
    },
  },
} as const;

let client: Anthropic | null = null;
const getClient = () => (client ??= new Anthropic({ timeout: 15_000, maxRetries: 1 }));

export const claudeConfigured = () => !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);

/** Returns Claude's copy, or null on any failure (caller keeps the template copy). */
export async function writeCopy(req: CopyRequest): Promise<CopyResponse | null> {
  if (!claudeConfigured()) return null;
  try {
    const response = await getClient().beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      // Short, factual rewriting: low effort keeps it fast; thinking stays adaptive (always on for this model).
      output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
      // If a safety classifier declines, the API re-runs the request on a fallback model in the same call.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: SYSTEM,
      messages: [{ role: "user", content: JSON.stringify(req) }],
    });
    if (response.stop_reason === "refusal" || response.stop_reason === "max_tokens") return null;
    const text = response.content.find((b) => b.type === "text");
    if (!text || text.type !== "text") return null;
    const out = JSON.parse(text.text) as Omit<CopyResponse, "source">;
    // Keep only well-formed entries that line up with the request
    if (!Array.isArray(out.insights) || !Array.isArray(out.picks)) return null;
    const ids = new Set(req.picks.map((p) => p.id));
    return {
      insights: out.insights.length === req.insights.length ? out.insights.filter((x) => x.kicker && x.line) : [],
      picks: out.picks.filter((p) => ids.has(p.id) && typeof p.why === "string" && p.why.length > 20),
      source: "claude",
    };
  } catch (e) {
    if (e instanceof Anthropic.RateLimitError) console.warn("copy: Claude rate limited, using template copy");
    else if (e instanceof Anthropic.AuthenticationError) console.error("copy: invalid ANTHROPIC_API_KEY");
    else if (e instanceof Anthropic.APIError) console.error(`copy: Claude API error ${e.status}`, e.message);
    else console.error("copy: falling back to template copy", e);
    return null;
  }
}
