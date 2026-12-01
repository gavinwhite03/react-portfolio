/**
 * The mood options, each with a follow-up sub-genre question (comedy -> raunchy / family-friendly / rom-com ...).
 * Shared by the questions and by the pool's floor, which makes sure every option has films behind it.
 * Sub-genres are built from TMDB genres, the age rating, the keyword microgenre and the depth score.
 */
export type Traits = { genres: string[]; cert: string | null; microgenre: string | null; depth: number; lang: string | null };
type Rule = (t: Traits) => boolean;
export type SubGenre = { label: string; rule: Rule };
export type Mood = { key: string; label: string; rule: Rule; question: string; subs: SubGenre[] };

const g = (t: Traits, ...xs: string[]) => xs.some((x) => t.genres.includes(x));
const mg = (t: Traits, ...xs: string[]) => !!t.microgenre && xs.includes(t.microgenre);
const kid = (t: Traits) => t.cert === "G" || t.cert === "PG";
const TRUE_STORY = ["biopics", "true stories", "racism and civil rights", "war and soldiers", "World War II and the Holocaust", "sports"];
const adult = (t: Traits) => t.cert === "R" || t.cert === "NC-17";
/**
 * A film you'd describe as a comedy first (TMDB lists a film's main genre first): Horrible Bosses is "Comedy, Crime",
 * Reservoir Dogs "Crime, Drama". Kept out of the other moods: someone in the mood for crime wants the second one.
 * Whodunits are the exception: Knives Out is "Comedy, Crime, Mystery", and it belongs with the mysteries.
 */
export const comedyFirst = (genres: string[]) => genres[0] === "Comedy" && !genres.includes("Mystery");

export const MOODS: Mood[] = [
  {
    key: "laugh",
    label: "Comedy",
    rule: (t) => g(t, "Comedy"),
    question: "What kind of comedy?",
    subs: [
      { label: "Raunchy", rule: (t) => adult(t) && !g(t, "Drama", "Family", "Animation", "Romance", "History", "Documentary") },
      { label: "Family-friendly", rule: (t) => g(t, "Animation") || ((g(t, "Family") || kid(t)) && !g(t, "Drama", "Documentary")) },
      { label: "Rom-com", rule: (t) => g(t, "Romance") },
      { label: "Dark or satirical", rule: (t) => !kid(t) && !g(t, "Romance", "Family") && (g(t, "Crime", "Thriller", "War", "Horror") || t.depth >= 0.5) },
    ],
  },
  {
    key: "feel",
    label: "Drama or romance",
    rule: (t) => g(t, "Drama", "Romance") && !g(t, "Comedy", "Animation"),
    question: "What kind of drama?",
    subs: [
      { label: "A love story", rule: (t) => g(t, "Romance") },
      { label: "A tearjerker", rule: (t) => mg(t, "grief and loss", "marriage in crisis", "pregnancy and parenthood") && !g(t, "Thriller", "War") },
      { label: "Coming of age", rule: (t) => mg(t, "coming of age") || (mg(t, "friendship", "beach and summer") && !g(t, "War", "History")) },
      { label: "Something inspiring", rule: (t) => g(t, "Music") || mg(t, "sports", "biopics", "true stories", "racism and civil rights", "musicals") },
    ],
  },
  {
    key: "edge",
    label: "Thriller, crime or horror",
    rule: (t) => g(t, "Thriller", "Crime", "Mystery", "Horror") && !comedyFirst(t.genres),
    question: "What kind of thrill?",
    subs: [
      { label: "Horror", rule: (t) => g(t, "Horror") && !g(t, "Animation", "Comedy", "War") },
      // not the comedy whodunits either (they're under "A mystery")
      { label: "Crime and heists", rule: (t) => g(t, "Crime") && !g(t, "Horror") && t.genres[0] !== "Comedy" },
      { label: "A mystery", rule: (t) => g(t, "Mystery") || mg(t, "murder mysteries", "neo-noir and detectives", "film noir") },
      { label: "Psychological thriller", rule: (t) => g(t, "Thriller") && !g(t, "Horror", "Crime", "Action", "History", "War") && !mg(t, ...TRUE_STORY) },
    ],
  },
  {
    key: "adventure",
    label: "Action, sci-fi or fantasy",
    rule: (t) => g(t, "Action", "Adventure", "Science Fiction", "Fantasy") && !comedyFirst(t.genres),
    question: "Which of these?",
    subs: [
      { label: "Superheroes", rule: (t) => mg(t, "superheroes") },
      { label: "Sci-fi", rule: (t) => g(t, "Science Fiction") && !mg(t, "superheroes") },
      { label: "Fantasy", rule: (t) => g(t, "Fantasy") && !mg(t, "superheroes") },
      { label: "Pure action", rule: (t) => g(t, "Action") && !g(t, "Science Fiction", "Fantasy") },
    ],
  },
  {
    key: "animated",
    label: "Animation",
    rule: (t) => g(t, "Animation"),
    question: "What kind of animation?",
    subs: [
      { label: "Family-friendly", rule: (t) => kid(t) || g(t, "Family") },
      { label: "Anime", rule: (t) => mg(t, "anime") || t.lang === "ja" },
      { label: "Grown-up", rule: (t) => adult(t) || t.cert === "PG-13" || t.depth >= 0.8 },
    ],
  },
  {
    key: "true",
    label: "True story or history",
    rule: (t) => g(t, "History", "War", "Documentary") && !comedyFirst(t.genres),
    question: "What kind of true story?",
    subs: [
      { label: "War", rule: (t) => g(t, "War") },
      { label: "A biopic", rule: (t) => mg(t, "biopics", "sports") || g(t, "Music") },
      { label: "Documentary", rule: (t) => g(t, "Documentary") },
      { label: "Historical drama", rule: (t) => g(t, "History") && !g(t, "War", "Documentary") },
    ],
  },
];

/** Films kept in the pool per mood and per sub-genre (new discoveries only), so every option can show. */
export const MOOD_FLOOR = 6;
export const SUB_FLOOR = 4;
