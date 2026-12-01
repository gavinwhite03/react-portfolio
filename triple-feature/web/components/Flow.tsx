"use client";
/* eslint-disable @next/next/no-img-element -- TMDB images are already sized by the CDN */

import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  answer as applyAnswer,
  BY_KEY,
  finalThree,
  isDone,
  nextQuestion,
  type Pick,
  type Question,
  type Answer,
  type QuestionKey,
  type SessionState,
  spreadBecause,
  swapPick,
  viableOptions,
  wantsNew,
  allowsMainstream,
  animationCap,
  widerPools,
  pickable,
} from "@/lib/engine/questions";
import { withBase } from "@/lib/basePath";
import { GROUPS, insightKey, pickInsights } from "@/lib/engine/taste";
import { MOODS } from "@/lib/engine/moods";

// Insights shown in recent sessions (this browser only), so the recap varies from run to run
const RECENT_KEY = "recent-insights";
function recentInsights(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]") as string[]);
  } catch {
    return new Set();
  }
}
function rememberInsights(ins: Insight[]) {
  try {
    const keep = [...ins.map(insightKey), ...recentInsights()].slice(0, 16);
    localStorage.setItem(RECENT_KEY, JSON.stringify([...new Set(keep)]));
  } catch {}
}
import type { FilmExtras, Provider } from "@/lib/tmdb/film";
import type { CopyPick, CopyResponse } from "@/lib/copy/claude";
import type { Insight, InsightGroup, PoolResponse, ProfileStats, UserFilm } from "@/lib/engine/types";
import { filmsFromExport, readExportFiles } from "@/lib/letterboxd/parseExport";
import { Theater } from "./Theater";
import { Theater3D, webglAvailable } from "./Theater3D";

const noSubscribe = () => () => {};

type Step =
  | { kind: "landing" }
  | { kind: "import" }
  | { kind: "loading" }
  | { kind: "questions" }
  | { kind: "recap"; i: number }
  | { kind: "reveal"; i: number }
  | { kind: "summary" };

const SLOT_COPY: Record<Pick["slot"], { label: string; line: string }> = {
  "well-known": { label: "The crowd favorite", line: "Widely loved, and squarely in your taste." },
  middle: { label: "The sweet spot", line: "Known, but not overplayed. People who rate like you rate this high." },
  "hidden gem": { label: "The hidden gem", line: "Far fewer people have seen this one. The ones with your taste loved it." },
  "from your watchlist": { label: "From your watchlist", line: "You already wanted to see it. Tonight's the night." },
};

const img = (path: string, size: "w92" | "w185" | "w342" | "w780" | "w1280") => (path ? `https://image.tmdb.org/t/p/${size}${path}` : "");

export default function Flow() {
  const [step, setStep] = useState<Step>({ kind: "landing" });
  // the black "Take your seat" intro comes first; the theater loads behind it
  const [seated, setSeated] = useState(false);
  // The 3D auditorium when the browser can draw it (and the model loads); otherwise the flat CSS theater
  const canGl = useSyncExternalStore(noSubscribe, webglAvailable, () => false);
  const [threeOff, setThreeOff] = useState(false);
  const is3d = canGl && !threeOff;
  const [source, setSource] = useState<"export" | "rss">("export");
  const [data, setData] = useState<PoolResponse | null>(null);
  const [session, setSession] = useState<SessionState | null>(null);
  const [history, setHistory] = useState<SessionState[]>([]); // earlier question states, for Back
  const [picks, setPicks] = useState<Pick[]>([]);
  const [shown, setShown] = useState<Set<number>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [insights, setInsights] = useState<Insight[]>([]);
  // Claude-written copy; until it arrives (or if it never does) the template copy shows.
  const [claudeInsights, setClaudeInsights] = useState<{ kicker: string; line: string }[] | null>(null);
  const [claudeWhy, setClaudeWhy] = useState<Record<number, string>>({});
  // what Claude is still writing: a placeholder shows there until it arrives (or the request gives up, then the
  // template copy shows)
  const [insightsPending, setInsightsPending] = useState(false);
  const [whyPending, setWhyPending] = useState<Set<number>>(new Set());
  const requestCopy = useCallback(
    (ins: Insight[], ps: Pick[], s: SessionState) => {
      const ids = ps.map((p) => p.id);
      if (ins.length) setInsightsPending(true);
      setWhyPending((w) => new Set([...w, ...ids]));
      const done = () => {
        if (ins.length) setInsightsPending(false);
        setWhyPending((w) => new Set([...w].filter((id) => !ids.includes(id))));
      };
      fetch(withBase("/api/copy"), {
        method: "POST",
        signal: AbortSignal.timeout(20000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          insights: ins.map(({ kind, kicker, big, line }) => ({ kind, kicker, big, line })),
          picks: ps.map(toCopyPick),
          profile: { rated: data?.stats.rated ?? 0, avgRating: data?.stats.avgRating ?? null },
          answers: s.answers.map((a) => ({ question: BY_KEY[a.key].text, answer: a.label })),
        }),
      })
        .then((r) => (r.status === 200 ? (r.json() as Promise<CopyResponse>) : null))
        .then((c) => {
          if (!c) return;
          if (ins.length && c.insights.length === ins.length) setClaudeInsights(c.insights);
          if (c.picks.length) setClaudeWhy((w) => ({ ...w, ...Object.fromEntries(c.picks.map((x) => [x.id, x.why])) }));
        })
        .catch(() => {}) // template copy stays
        .finally(done);
    },
    [data],
  );

  const question = useMemo(() => (session && !isDone(session) ? nextQuestion(session) : null), [session]);

  const start = useCallback(async (films: UserFilm[], src: "export" | "rss") => {
    setSource(src);
    setError(null);
    setStep({ kind: "loading" });
    const minDelay = new Promise((r) => setTimeout(r, 2600));
    try {
      const res = await fetch(withBase("/api/pool"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ films }) });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Something went wrong.");
      setData(body as PoolResponse);
      // the counts count up, then the line under them changes: leave it all up long enough to read
      await Promise.all([minDelay, new Promise((r) => setTimeout(r, 4500))]);
      setSession({ pool: (body as PoolResponse).pool, answers: [] });
      setHistory([]);
      setStep({ kind: "questions" });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong.");
      setStep({ kind: "import" });
    }
  }, [setStep]);

  const finish = useCallback(
    (s: SessionState) => {
      const p = spreadBecause(finalThree(pickable(s), undefined, animationCap(s), data ? widerPools(s, data.pool) : []));
      setPicks(p);
      setShown(new Set(p.map((x) => x.id)));
      // Insights lean toward the genre the session went for (the mood answer, else what the picks share),
      // and are drawn at random so each session shows different ones.
      const ins = data ? pickInsights(data.insights, sessionGroup(s, p), 4, recentInsights()) : [];
      rememberInsights(ins);
      setInsights(ins);
      setClaudeInsights(null);
      requestCopy(ins, p, s); // Claude writes while the recap plays
      p.forEach((x) => getExtras(x.id)); // cast photos + reviews load meanwhile too
      setStep({ kind: "recap", i: 0 });
    },
    [setStep, data, requestCopy],
  );

  const onAnswer = (key: QuestionKey, label: string) => {
    const next = applyAnswer(session!, key, label);
    setHistory((h) => [...h, session!]);
    setSession(next);
    if (isDone(next)) finish(next);
  };

  const back = () => {
    if (!history.length) return setStep({ kind: "import" }); // first question: back to the upload
    setSession(history[history.length - 1]);
    setHistory((h) => h.slice(0, -1));
  };

  // `fromWatchlist`: the user asked for something new, but only watchlist films are left and they said that's fine
  const swap = (i: number, fromWatchlist = false) => {
    if (!session || !data) return;
    const repl = swapPick(picks, i, session.pool, data.pool, shown, wantsNew(session) && !fromWatchlist, !allowsMainstream(session), animationCap(session));
    if (!repl) return;
    getExtras(repl.id);
    // Re-share the comparisons with the full candidate lists from the pool
    const full = new Map(data.pool.map((f) => [f.id, f.because]));
    const next = spreadBecause(picks.map((p, j) => (j === i ? repl : p)).map((p) => ({ ...p, because: full.get(p.id) ?? p.because })));
    setPicks(next);
    setShown((s) => new Set([...s, repl.id]));
    if (!claudeWhy[repl.id]) requestCopy([], [next[i]], session);
  };

  const restart = () => {
    setData(null);
    setSession(null);
    setPicks([]);
    setClaudeInsights(null);
    setClaudeWhy({});
    setStep({ kind: "landing" });
  };

  const recapCards = insights.map((x, i) => (
    <Stat
      key={`${x.kind}-${x.group}-${x.big}`}
      kicker={claudeInsights?.[i]?.kicker ?? x.kicker}
      big={x.big}
      line={claudeInsights?.[i]?.line ?? x.line}
      pending={insightsPending && !claudeInsights?.[i]}
      small={x.big.length > 7}
    />
  ));
  // Landing, upload and loading play on the closed curtain; once the history is in, the curtains open and
  // everything after plays on the screen
  const open = !["landing", "import", "loading"].includes(step.kind);
  const key = step.kind === "questions" ? `q-${session?.answers.length}` : step.kind === "recap" || step.kind === "reveal" ? `${step.kind}-${step.i}` : step.kind;
  const backdrop = (
    <AnimatePresence>
      {step.kind === "reveal" && picks[step.i] && (
        <motion.div
          key={picks[step.i].id}
          className="duotone"
          initial={{ opacity: 0, scale: 1.04 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.7, ease: "easeOut" }}
        >
          {picks[step.i].backdrop && <img src={img(picks[step.i].backdrop, "w1280")} alt="" />}
          <div className="fade" />
        </motion.div>
      )}
    </AnimatePresence>
  );
  // On the 3D screen every page is laid out wide (the screen is 2.39:1) and fitted to its height, never scrolled
  const layout = is3d
    ? "max-w-[1180px] px-8 py-6"
    : open
      ? "max-w-[460px] px-4 pt-5 pb-[calc(var(--seats)*0.3_+_16px)] sm:px-6"
      : `min-h-dvh ${step.kind === "landing" ? "max-w-[1180px]" : "max-w-[460px]"} px-5 pt-[calc(var(--valance)_+_18px)] pb-[calc(var(--seats)_+_20px)]`;

  const screens = (
      <div className="@container flex min-h-full flex-col">
        <AnimatePresence mode="wait" initial={false}>
          <motion.main
            key={key}
            className={`relative mx-auto flex w-full flex-1 flex-col ${layout}`}
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            transition={{ duration: 0.38, ease: "easeOut" }}
          >
          {step.kind === "landing" && <Landing onStart={() => setStep({ kind: "import" })} />}
          {step.kind === "import" && <ImportScreen error={error} onFilms={start} />}
          {step.kind === "loading" && <Loading stats={data?.stats ?? null} />}
          {step.kind === "questions" && session && question && (
            <QuestionScreen
              question={question}
              session={session}
              stats={data!.stats}
              number={session.answers.length + 1}
              onAnswer={onAnswer}
              onBack={back}
              onSkip={() => finish(session)}
            />
          )}
          {step.kind === "recap" && (
            <Story
              index={step.i}
              total={recapCards.length}
              onNext={() => setStep(step.i + 1 < recapCards.length ? { kind: "recap", i: step.i + 1 } : { kind: "reveal", i: 0 })}
              onSkip={() => setStep({ kind: "reveal", i: 0 })}
            >
              {recapCards[step.i]}
              {source === "rss" && step.i === 0 && (
                <p className="caption mt-6 text-sm text-[var(--ink-dim)]"><span>Using your recent diary entries. Upload your export for sharper picks.</span></p>
              )}
            </Story>
          )}
          {step.kind === "reveal" && picks[step.i] && (
            <Reveal
              pick={picks[step.i]}
              why={claudeWhy[picks[step.i].id]}
              thinking={whyPending.has(picks[step.i].id)}
              index={step.i}
              total={picks.length}
              canSwap={
                !!session &&
                !!data &&
                swapPick(picks, step.i, session.pool, data.pool, shown, wantsNew(session), !allowsMainstream(session), animationCap(session)) !== null
              }
              watchlistLeft={
                !!session &&
                !!data &&
                wantsNew(session) &&
                swapPick(picks, step.i, session.pool, data.pool, shown, false, !allowsMainstream(session), animationCap(session)) !== null
              }
              onSwap={(fromWatchlist) => swap(step.i, fromWatchlist)}
              onNext={() => setStep(step.i + 1 < picks.length ? { kind: "reveal", i: step.i + 1 } : { kind: "summary" })}
            />
          )}
          {step.kind === "summary" && (
            <Summary picks={picks} answers={session?.answers ?? []} onOpen={(i) => setStep({ kind: "reveal", i })} onRestart={restart} />
          )}
          </motion.main>
        </AnimatePresence>
      </div>
  );

  return (
    <div className="relative min-h-dvh">
      {is3d ? (
        <Theater3D lights={step.kind === "landing" ? "up" : "down"} seated={seated} backdrop={backdrop} onFail={() => setThreeOff(true)}>
          {screens}
        </Theater3D>
      ) : (
        <Theater open={open} backdrop={backdrop}>
          {screens}
        </Theater>
      )}
      <Intro seated={seated} onEnter={() => setSeated(true)} />
    </div>
  );
}

// ---------------------------------------------------------------- intro

/** All black, before you go in. Entering fades the black away as you walk down the row to your seat. */
function Intro({ seated, onEnter }: { seated: boolean; onEnter: () => void }) {
  const reduced = useReducedMotion();
  const d = reduced ? 0 : 1;
  return (
    <AnimatePresence>
      {!seated && (
        <motion.section
          key="intro"
          className="intro fixed inset-0 z-50 flex flex-col items-center justify-center bg-black px-6 text-center"
          exit={{ opacity: 0 }}
          transition={{ duration: 1.4 * d, delay: 0.35 * d, ease: "easeInOut" }}
          aria-label="Take your seat"
        >
          <motion.div
            className="flex flex-col items-center"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.35 * d } }}
            transition={{ duration: 1.6 * d, ease: "easeOut" }}
          >
            <h1 className="display text-[clamp(2.8rem,9vw,6.5rem)] leading-none text-white">Take your seat</h1>
            <motion.p
              className="mt-5 max-w-[40ch] text-balance text-[clamp(1rem,2.2vw,1.25rem)] text-[var(--ink-dim)]"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 1.2 * d, delay: 0.9 * d }}
            >
              Your new favorite movie is about to be found.
            </motion.p>
            <motion.button
              className="intro-enter mono mt-12 text-xs uppercase tracking-[0.32em]"
              onClick={onEnter}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 1 * d, delay: 1.8 * d }}
            >
              Enter the theatre
            </motion.button>
          </motion.div>
          <motion.p
            className="mono absolute inset-x-6 bottom-8 text-[0.66rem] uppercase tracking-[0.22em] text-[var(--ink-dim)]"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.35 * d } }}
            transition={{ duration: 1 * d, delay: 2.4 * d }}
          >
            Best experienced on a computer
          </motion.p>
        </motion.section>
      )}
    </AnimatePresence>
  );
}

// ---------------------------------------------------------------- landing

function Landing({ onStart }: { onStart: () => void }) {
  return (
    <div className="flex flex-1 flex-col">
      <header className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <span className="h-7 w-10 bg-[var(--key)]" />
          <span className="text-sm font-medium">Triple Feature</span>
        </div>
        <span className="hidden text-sm text-[var(--ink-dim)] sm:block">Now showing: your three</span>
      </header>
      <TitleLetters />
      <div>
        <div className="flex items-baseline gap-4">
          <span className="blanka text-2xl sm:text-3xl">TRIPLE FEATURE</span>
          <span className="text-[var(--ink-dim)] sm:text-lg">Find your three</span>
        </div>
        <h1 className="display title mt-1 text-[2.3rem] sm:text-[3.4rem]">Three films for tonight</h1>
        <p className="caption mt-3 max-w-[46ch] text-[var(--ink-dim)]">
          <span>Picked from your Letterboxd history by people who rate films the way you do. Press play, bring your history, and we&apos;ll find them.</span>
        </p>
        <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-3">
          <button className="btn-primary flex items-center gap-2.5 text-base" onClick={onStart}>
            <svg viewBox="0 0 12 14" className="h-3.5 w-3" aria-hidden>
              <path d="M0 0l12 7-12 7z" fill="currentColor" />
            </svg>
            Play
          </button>
          <p className="kicker plain !text-[0.68rem]">Your history stays on your device. Nothing is stored on our servers.</p>
        </div>
      </div>
    </div>
  );
}

/** The big spaced-out title on the curtain, in the spotlight. */
function TitleLetters() {
  return (
    <div className="movie-letters blanka title my-auto flex w-full items-center justify-between py-[min(2.5rem,calc(var(--vh,1vh)*4.5))] pl-[calc(var(--vw,1vw)*4)] text-[length:min(calc(var(--vw,1vw)*14.5),calc(var(--vh,1vh)*17))] leading-none sm:px-[calc(var(--vw,1vw)*4)] sm:text-[length:min(calc(var(--vw,1vw)*12.5),calc(var(--vh,1vh)*17))] lg:text-[length:min(10.5rem,calc(var(--vh,1vh)*17))]" aria-hidden>
      <span className="relative">
        <span className="absolute -left-[0.22em] -top-[0.24em] h-[1.36em] w-[1.36em] border border-[color-mix(in_srgb,var(--key)_45%,transparent)] bg-[rgba(13,10,11,0.45)]" />
        <span className="relative">T</span>
      </span>
      <span>R</span>
      <span>I</span>
      <span>P</span>
      <span>L</span>
      <span>E</span>
    </div>
  );
}

// ---------------------------------------------------------------- import

/**
 * The imported history is kept on this device only (localStorage), so a returning visitor skips the import.
 * Nothing goes to the server except for the one request that builds the pool.
 */
const SAVED_KEY = "letterboxd-history";
type Saved = { films: UserFilm[]; src: "export" | "rss"; savedAt: string };
function loadSaved(): Saved | null {
  try {
    const raw = localStorage.getItem(SAVED_KEY);
    const s = raw ? (JSON.parse(raw) as Saved) : null;
    return s && Array.isArray(s.films) && s.films.length ? s : null;
  } catch {
    return null;
  }
}
function saveHistory(films: UserFilm[], src: "export" | "rss") {
  try {
    localStorage.setItem(SAVED_KEY, JSON.stringify({ films, src, savedAt: new Date().toISOString() } satisfies Saved));
  } catch {} // private mode / full storage: just import again next time
}
function forgetHistory() {
  try {
    localStorage.removeItem(SAVED_KEY);
  } catch {}
}

const EXPORT_PAGE = "https://letterboxd.com/settings/data/";

function ImportScreen({ error, onFilms }: { error: string | null; onFilms: (f: UserFilm[], src: "export" | "rss") => void }) {
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);
  const [user, setUser] = useState("");
  // Read on first render: this screen only appears after a click, never in the server-rendered page
  const [saved, setSaved] = useState<Saved | null>(loadSaved);
  const input = useRef<HTMLInputElement>(null);

  const accept = (films: UserFilm[], src: "export" | "rss") => {
    saveHistory(films, src);
    onFilms(films, src);
  };

  const handleFiles = async (list: FileList | null) => {
    if (!list?.length) return;
    setBusy(true);
    setLocalError(null);
    try {
      accept(filmsFromExport(await readExportFiles([...list])), "export");
    } catch (e) {
      setLocalError(e instanceof Error ? e.message : "Couldn't read that file.");
      setBusy(false);
    }
  };

  const loadRss = async () => {
    setBusy(true);
    setLocalError(null);
    try {
      const res = await fetch(withBase(`/api/rss?user=${encodeURIComponent(user)}`));
      const body = await res.json();
      if (!res.ok) throw new Error(body.error);
      accept(body.films, "rss");
    } catch (e) {
      setLocalError(e instanceof Error ? e.message : "Couldn't load that profile.");
      setBusy(false);
    }
  };

  const err = localError ?? error;
  const savedOn = saved && new Date(saved.savedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return (
    <div className="flex flex-1 flex-col gap-6 @3xl:grid @3xl:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)] @3xl:content-center @3xl:gap-x-12">
     <div className="flex flex-col gap-6">
      <p className="kicker self-start">Step 1 · Your history</p>
      <h1 className="display title text-[2.4rem]"><span className="ribbon">Bring your Letterboxd.</span></h1>

      {saved && (
        <div className="slab flex flex-col gap-3 px-5 py-4">
          <p className="mono text-[0.62rem] uppercase tracking-[0.2em] text-[var(--key)]">Welcome back</p>
          <p className="text-sm text-[var(--ink-dim)]">
            Your history from {savedOn} is saved on this device ({saved.films.length.toLocaleString()} films
            {saved.src === "rss" ? ", recent diary only" : ""}).
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <button className="btn-primary" disabled={busy} onClick={() => onFilms(saved.films, saved.src)}>
              Use my saved history
            </button>
            <button
              className="btn-ghost"
              onClick={() => {
                forgetHistory();
                setSaved(null);
              }}
            >
              Forget it
            </button>
          </div>
          <p className="text-xs text-[var(--ink-faint)]">Watched more since then? Import a fresh export below.</p>
        </div>
      )}

      {err && <p className="mono border-l-2 border-red-500 bg-black px-4 py-3 text-xs uppercase tracking-[0.08em] text-red-300">! {err}</p>}
     </div>
     <div className="flex flex-col gap-6">
      {/* the export in three steps; the link opens Letterboxd's data page directly */}
      <ol className="slab space-y-3 px-5 py-4 text-sm">
        <li className="flex gap-3">
          <span className="mono text-[var(--key)]">1</span>
          <span>
            Open your{" "}
            <a className="font-semibold text-white underline decoration-[var(--key)] underline-offset-4" href={EXPORT_PAGE} target="_blank" rel="noreferrer">
              Letterboxd data settings ↗
            </a>{" "}
            <span className="text-[var(--ink-faint)]">(sign in there if asked)</span>
          </span>
        </li>
        <li className="flex gap-3">
          <span className="mono text-[var(--key)]">2</span>
          <span>Tap <b>Export your data</b>. A .zip downloads straight away.</span>
        </li>
        <li className="flex gap-3">
          <span className="mono text-[var(--key)]">3</span>
          <span>Come back here and choose it below. No need to unzip.</span>
        </li>
      </ol>

      <button
        type="button"
        onClick={() => input.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          handleFiles(e.dataTransfer.files);
        }}
        disabled={busy}
        className="slab -mt-3 flex flex-col items-center gap-2 px-6 py-8 text-center"
        style={drag ? ({ "--slab-fill": "color-mix(in srgb, var(--key) 25%, #000)" } as React.CSSProperties) : undefined}
      >
        <span className="display text-3xl">{busy ? "Reading…" : "Choose your export"}</span>
        <span className="mono text-xs uppercase tracking-[0.14em] text-[var(--ink-dim)]">from downloads or files · or drop it here</span>
      </button>
      {/* MIME types as well as extensions: some phone pickers grey out a .zip matched by extension alone */}
      <input
        ref={input}
        type="file"
        accept=".zip,.csv,application/zip,application/x-zip-compressed,text/csv"
        multiple
        hidden
        onChange={(e) => handleFiles(e.target.files)}
      />

      <div className="mono mt-2 flex items-center gap-3 text-[0.68rem] uppercase tracking-[0.2em] text-white">
        <span className="h-px flex-1 bg-[var(--key)]" />
        <span className="bg-black px-2 py-1">or just your username</span>
        <span className="h-px flex-1 bg-[var(--key)]" />
      </div>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (user.trim()) loadRss();
        }}
      >
        <input className="field" placeholder="Letterboxd username or profile link" value={user} onChange={(e) => setUser(e.target.value)} disabled={busy} />
        <button className="btn-primary !px-5" disabled={busy || !user.trim()}>
          Go
        </button>
      </form>
      <p className="caption -mt-3 text-xs text-[var(--ink-dim)]"><span>Your profile has to be public for this. It&apos;s quicker, but only reads your ~50 most recent diary entries and no watchlist.</span></p>
     </div>
    </div>
  );
}

// ---------------------------------------------------------------- loading

function useCountUp(target: number | null, duration = 1200) {
  const [v, setV] = useState(0);
  const reduced = useReducedMotion();
  useEffect(() => {
    if (target == null) return;
    const ms = reduced ? 0 : duration;
    const t0 = performance.now();
    let raf = 0;
    const tick = (t: number) => {
      const p = ms ? Math.min(1, (t - t0) / ms) : 1;
      setV(Math.round(target * (1 - (1 - p) ** 3)));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, duration, reduced]);
  return v;
}

function Loading({ stats }: { stats: ProfileStats | null }) {
  const films = useCountUp(stats?.films ?? null);
  const matched = useCountUp(stats?.matched ?? null);
  const rated = useCountUp(stats?.rated ?? null);
  const rows = [
    ["films in your history", films],
    ["matched to the catalog", matched],
    ["ratings to learn from", rated],
  ] as const;
  return (
    <div className="flex flex-1 flex-col justify-center gap-8">
      <p className="kicker self-start">Developing your taste</p>
      <div className="flex flex-col gap-5 @3xl:grid @3xl:grid-cols-3">
        {rows.map(([label, v]) => (
          <div key={label} className="slab flex items-center gap-5 px-5 py-4 @3xl:flex-col @3xl:items-start @3xl:gap-2">
            <span className="display neon w-[4ch] text-right text-6xl tabular-nums @3xl:w-auto @3xl:text-left">{stats ? v : "--"}</span>
            <span className="mono text-xs uppercase tracking-[0.16em] text-[var(--ink-dim)]">{label}</span>
          </div>
        ))}
      </div>
      <p className="kicker plain">
        {"// "}
        {stats ? `Found ${stats.tasteCenters} distinct tastes. Comparing you with 200,000 MovieLens raters…` : "Reading your ratings…"}
      </p>
    </div>
  );
}

// ---------------------------------------------------------------- questions

function hint(key: QuestionKey, s: ProfileStats): string | null {
  switch (key) {
    case "watchlist":
      return null;
    case "mainstream":
      return "The kind of pick an entry-level film bro gives you. Confidently. Unprompted. At a party.";
    case "runtime":
      return s.avgRuntime ? `Your average watch runs ${s.avgRuntime} min.` : null;
    case "era":
      return s.topDecade ? `${Math.round(s.topDecade.share * 100)}% of your 4★+ films are from the ${s.topDecade.decade}s.` : null;
    case "comfort":
      return `Your history splits into ${s.tasteCenters} distinct tastes.`;
    case "depth":
      return "Based on each film's keywords, not just its genre.";
    default:
      return null;
  }
}

function QuestionScreen({
  question,
  session,
  stats,
  number,
  onAnswer,
  onBack,
  onSkip,
}: {
  question: Question;
  session: SessionState;
  stats: ProfileStats;
  number: number;
  onAnswer: (k: QuestionKey, label: string) => void;
  onBack: () => void;
  onSkip: () => void;
}) {
  const options = viableOptions(question, session.pool);
  const h = hint(question.key, stats);
  return (
    <div className="flex flex-1 flex-col">
      <div className="flex items-center justify-between">
        <button className="btn-ghost" onClick={onBack} aria-label={number === 1 ? "Back to upload" : "Back to the previous question"}>
          ← Back
        </button>
        <p className="kicker">Q.{String(number).padStart(2, "0")}</p>
      </div>
      <div className="mt-auto @3xl:my-auto @3xl:grid @3xl:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] @3xl:items-center @3xl:gap-12">
      <div className="pt-6 @3xl:pt-0">
        <h1 className="display title text-[2.1rem] sm:text-[2.6rem] @3xl:text-[2.8rem]"><span className="ribbon">{question.text}</span></h1>
        {h && <p className="caption mt-3 text-[var(--ink-dim)]"><span>{h}</span></p>}
      </div>
      <div className={`mt-7 flex flex-col gap-2.5 @3xl:mt-0 ${options.length > 4 ? "@3xl:grid @3xl:grid-cols-2" : ""}`}>
        {options.map((o, i) => (
          <motion.button
            key={o.label}
            className={`slab choice ${o.test ? "" : "any"}`}
            onClick={() => onAnswer(question.key, o.label)}
            initial={{ opacity: 0, x: -8 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ delay: 0.08 + i * 0.04 }}
          >
            <span>{o.label}</span>
          </motion.button>
        ))}
      </div>
      </div>
      <button className="btn-ghost mt-6 self-center" onClick={onSkip}>
        Skip to picks
      </button>
    </div>
  );
}

// ---------------------------------------------------------------- recap (template copy until the Claude step)

// Mood keys double as insight group names (laugh, feel, edge, ...)
const MOOD_GROUP: Record<string, InsightGroup> = Object.fromEntries(MOODS.map((m) => [m.label, m.key as InsightGroup]));

/** The genre group this session leaned toward: the mood answer, else the group most of the picks belong to. */
function sessionGroup(s: SessionState, picks: Pick[]): InsightGroup | null {
  const mood = s.answers.find((a) => a.key === "mood")?.label;
  if (s.answers.some((a) => a.label === "Rom-com")) return "romcom";
  if (mood && MOOD_GROUP[mood]) return MOOD_GROUP[mood];
  const counts = new Map<InsightGroup, number>();
  for (const p of picks)
    for (const [g, def] of Object.entries(GROUPS))
      if (p.genres.some((x) => def.genres.includes(x)) && (def.all ?? []).every((x) => p.genres.includes(x))) counts.set(g as InsightGroup, (counts.get(g as InsightGroup) ?? 0) + 1);
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  return top && top[1] >= 2 ? top[0] : null;
}

/**
 * A recap card: the kicker, the big number or names, and the explanation always underneath (long names need the
 * width). While Claude is still writing (`pending`) only the loading prompts show, so the card never appears half
 * written; it fades in whole once the text is ready.
 */
function Stat({
  kicker,
  big,
  line,
  small,
  pending,
}: {
  kicker: string;
  big: string;
  line: React.ReactNode;
  small?: boolean;
  pending?: boolean;
}) {
  const reduced = useReducedMotion();
  if (pending)
    return (
      <div className="caption text-xl text-[var(--ink-dim)] @3xl:text-2xl">
        <span>
          <Thinking />
        </span>
      </div>
    );
  return (
    <motion.div initial={{ opacity: 0, y: reduced ? 0 : 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.45 }}>
      <p className="kicker">{kicker}</p>
      <p className={`display title mt-3 ${small ? "text-[2.7rem] @3xl:text-[3.6rem]" : "text-[5rem] @3xl:text-[6.5rem]"}`}><span className="ribbon">{big}</span></p>
      <div className="caption mt-5 max-w-[34ch] text-xl text-[var(--ink-dim)] @3xl:max-w-[52ch] @3xl:text-2xl"><span>{line}</span></div>
    </motion.div>
  );
}

/** Stands in for the lines Claude is still writing: a few phrasings, cycled, so it reads as work in progress. */
const THINKING = [
  "Understanding what you like…",
  "Reading between your ratings…",
  "Connecting the dots in your history…",
  "Finding the thread through your favorites…",
  "Comparing notes with people who rate like you…",
];
function Thinking() {
  const reduced = useReducedMotion();
  const [i, setI] = useState(() => Math.floor(Math.random() * THINKING.length));
  useEffect(() => {
    const id = setInterval(() => setI((n) => (n + 1) % THINKING.length), 2200);
    return () => clearInterval(id);
  }, []);
  return (
    <span className="relative inline-flex items-center gap-2.5" role="status" aria-live="polite">
      <span className="thinking-dot h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--key)]" aria-hidden />
      <AnimatePresence mode="wait" initial={false}>
        <motion.span
          key={i}
          initial={{ opacity: 0, y: reduced ? 0 : 4 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: reduced ? 0 : -4 }}
          transition={{ duration: 0.3 }}
          className="italic"
        >
          {THINKING[i]}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

function Story({ index, total, onNext, onSkip, children }: { index: number; total: number; onNext: () => void; onSkip: () => void; children: React.ReactNode }) {
  return (
    <div className="flex flex-1 flex-col">
      <div className="progress">
        {Array.from({ length: total }, (_, i) => (
          <span key={i} className={i <= index ? "on" : ""} />
        ))}
      </div>
      <button className="flex flex-1 flex-col justify-center text-left" onClick={onNext} aria-label="Next">
        {children}
      </button>
      <div className="flex items-center justify-between">
        <button className="btn-ghost" onClick={onSkip}>
          Skip to picks
        </button>
        <button className="btn-primary" onClick={onNext}>
          Next
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- reveal

/** The facts Claude gets for one pick (it rewords these; it never sees the rest of the user's history). */
function toCopyPick(p: Pick): CopyPick {
  return {
    id: p.id,
    title: p.title,
    year: p.year,
    genres: p.genres,
    directors: p.directors,
    cast: p.cast,
    tagline: p.tagline,
    overview: p.overview,
    slot: p.slot,
    publicRating: Math.round(p.publicRating * 10) / 10,
    because: p.because.map((b) => ({ title: b.title, rating: b.rating })),
    favActors: p.favActors,
    pair: p.pair,
  };
}

/** Country for "where to watch", from the browser locale (en-GB -> GB); the server prefers the IP country when deployed. */
function localeRegion(): string {
  try {
    const tag = new Intl.Locale(navigator.language).maximize();
    return tag.region ?? "US";
  } catch {
    return "US";
  }
}

/** Cast photos, reviews and where to watch come from TMDB per film; fetched once per film per page load. */
const extrasCache = new Map<number, Promise<FilmExtras | null>>();
function getExtras(id: number) {
  let p = extrasCache.get(id);
  if (!p) {
    p = fetch(withBase(`/api/film/${id}?region=${localeRegion()}`))
      .then((r) => (r.ok ? (r.json() as Promise<FilmExtras>) : null))
      .catch(() => null);
    extrasCache.set(id, p);
  }
  return p;
}
function useExtras(id: number): FilmExtras | null | undefined {
  const [state, setState] = useState<{ id: number; x: FilmExtras | null } | null>(null);
  useEffect(() => {
    let live = true;
    getExtras(id).then((x) => live && setState({ id, x }));
    return () => {
      live = false;
    };
  }, [id]);
  return state?.id === id ? state.x : undefined;
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .map((w) => w[0])
    .slice(0, 2)
    .join("");
const list = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const fmtStars = (x: number) => `${Number.isInteger(x) ? x : x.toFixed(1)}★`;

/** "Why you'll like it", built from the evidence behind the pick (template copy until the Claude step). */
function whyLines(p: Pick): string[] {
  const out: string[] = [];
  const loved = p.because.map((b) => b.title);
  if (loved.length >= 2)
    out.push(`If ${list(loved.slice(0, 2))} hit for you, this should too: people who rate those the way you did rate this one highly.`);
  else if (loved.length === 1) out.push(`It sits right next to ${loved[0]} in your taste.`);
  if (p.pair) out.push(`${p.pair.a} and ${p.pair.b} together again. You loved them in ${list(p.pair.films.slice(0, 2))}.`);
  const solo = p.favActors.filter((a) => !p.pair || (a.name !== p.pair.a && a.name !== p.pair.b));
  if (solo[0]) out.push(`You rate ${solo[0].name} at ${fmtStars(solo[0].avg)} across ${solo[0].films} films (best: ${solo[0].best}).`);
  out.push(SLOT_COPY[p.slot].line);
  return out;
}

function Reveal({
  pick,
  why,
  thinking,
  index,
  total,
  canSwap,
  watchlistLeft,
  onSwap,
  onNext,
}: {
  pick: Pick;
  why?: string;
  thinking: boolean;
  index: number;
  total: number;
  /** a new film is available to swap in */
  canSwap: boolean;
  /** they asked for something new, but watchlist films are all that's left (only matters when !canSwap) */
  watchlistLeft: boolean;
  onSwap: (fromWatchlist: boolean) => void;
  onNext: () => void;
}) {
  const copy = SLOT_COPY[pick.slot];
  // the "only your watchlist left" notice, tied to the pick it was opened on so it closes when the pick changes
  const [noticeFor, setNoticeFor] = useState<number | null>(null);
  const notice = noticeFor === pick.id;
  const onlyWatchlist = !canSwap && watchlistLeft;
  const extras = useExtras(pick.id);
  const cast = extras?.cast.length ? extras.cast : pick.cast.map((name) => ({ name, character: "", profile: "" }));
  const fav = new Map(pick.favActors.map((a) => [a.name, a]));
  const inPair = (n: string) => !!pick.pair && (pick.pair.a === n || pick.pair.b === n);
  const meta = [String(pick.year), `${pick.runtime} min`, pick.cert, pick.genres.slice(0, 3).join(" / ")].filter(Boolean);
  // On a wide screen the details sit in tabs beside the title, so the page fits the screen; narrow, they stack
  const [tab, setTab] = useState<"cast" | "story" | "watch" | "reviews">("cast");
  const tabs = [
    ["cast", "Cast"],
    ["story", "Story"],
    ...(extras?.watch ? [["watch", "Where to watch"]] : []),
    ...(extras && extras.reviews.length ? [["reviews", "Reviews"]] : []),
  ] as [typeof tab, string][];
  const panel = (t: typeof tab) => (tab === t ? "@3xl:mt-0" : "@3xl:mt-0 @3xl:hidden");
  return (
    <div className="relative z-10 flex flex-1 flex-col">
      <div className="progress">
        {Array.from({ length: total }, (_, i) => (
          <span key={i} className={i <= index ? "on" : ""} />
        ))}
      </div>
      <AnimatePresence mode="wait">
        <motion.div
          key={pick.id}
          // Fixed top offset (not pushed to the bottom): every pick's title sits in the same place whatever the
          // length of the text below it, and nothing jumps when the cast and reviews load in
          className="pt-[calc(var(--vh,1vh)*18)] @3xl:grid @3xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] @3xl:items-start @3xl:gap-10 @3xl:pt-[calc(var(--vh,1vh)*5)]"
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -8 }}
          transition={{ duration: 0.35 }}
        >
         <div>
          <p className="kicker">
            Pick {index + 1}/{total} · {copy.label}
          </p>
          <h1 className="display title mt-3 text-[2.5rem] sm:text-[3.1rem]">
            <span className="ribbon">{pick.title}</span>
          </h1>
          {pick.tagline && <p className="caption mt-2 text-lg italic text-[var(--ink-dim)]">{pick.tagline}</p>}
          <p className="caption mono mt-3 text-xs uppercase tracking-[0.14em] text-[var(--ink-dim)]">{meta.join(" · ")}</p>

          {/* why you'll like it */}
          <div className="slab mt-5 px-5 py-4">
            <p className="mono text-[0.62rem] uppercase tracking-[0.2em] text-[var(--key)]">Why you&apos;ll like it</p>
            <div className="mt-2 space-y-2">
              {why ? (
                <motion.p key="claude" initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="text-[1.02rem] leading-snug">
                  {why}
                </motion.p>
              ) : thinking ? (
                <p className="text-[1.02rem] leading-snug text-[var(--ink-dim)]">
                  <Thinking />
                </p>
              ) : (
                whyLines(pick).map((l, i) => (
                  <p key={i} className={i === 0 ? "text-[1.05rem] font-semibold leading-snug" : "text-sm leading-relaxed text-[var(--ink-dim)]"}>
                    {l}
                  </p>
                ))
              )}
            </div>
            {pick.because.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-1.5">
                {pick.because.map((b) => (
                  <span key={b.title} className="mono border border-[color-mix(in_srgb,var(--key)_55%,transparent)] px-2 py-1 text-[0.66rem] uppercase tracking-[0.08em]">
                    {b.title} <span className="text-[var(--key)]">{fmtStars(b.rating)}</span>
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="mt-4 flex gap-2">
            <a className="btn-ghost" href={`https://letterboxd.com/tmdb/${pick.id}/`} target="_blank" rel="noreferrer">
              Letterboxd
            </a>
            <a className="btn-ghost" href={`https://www.themoviedb.org/movie/${pick.id}`} target="_blank" rel="noreferrer">
              TMDB
            </a>
          </div>
         </div>

         <div>
          <div className="mb-3 hidden gap-1 @3xl:flex" role="tablist">
            {tabs.map(([t, label]) => (
              <button
                key={t}
                role="tab"
                aria-selected={tab === t}
                onClick={() => setTab(t)}
                className={`mono px-3 py-2 text-[0.64rem] uppercase tracking-[0.16em] transition ${tab === t ? "bg-[var(--key)] text-[#2a0a0b]" : "bg-black/70 text-[var(--ink-dim)] hover:text-white"}`}
              >
                {label}
              </button>
            ))}
          </div>
          {/* cast */}
          <div className={`slab mt-3 px-5 py-4 ${panel("cast")}`}>
            <p className="mono text-[0.62rem] uppercase tracking-[0.2em] text-[var(--key)]">Starring</p>
            <ul className="mt-3 space-y-2.5">
              {cast.map(({ name, character, profile }) => {
                const f = fav.get(name);
                const duo = inPair(name);
                const hi = !!f || duo;
                return (
                  <li key={name} className="flex items-center gap-3">
                    <div className={`avatar ${hi ? "hi" : ""}`}>
                      {profile ? <img src={img(profile, "w185")} alt="" loading="lazy" /> : <span>{initials(name)}</span>}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className={hi ? "font-semibold text-white" : "text-[var(--ink)]"}>
                        {name}
                        {duo && <span className="mono ml-2 text-[0.6rem] uppercase tracking-[0.14em] text-[var(--key)]">duo</span>}
                      </p>
                      {character && <p className="truncate text-xs text-[var(--ink-faint)]">{character}</p>}
                    </div>
                    {f && <span className="mono shrink-0 text-right text-[0.64rem] leading-tight text-[var(--key)]">you: {fmtStars(f.avg)}<br />{f.films} films</span>}
                  </li>
                );
              })}
            </ul>
            <p className="mt-3 text-xs text-[var(--ink-faint)]">
              {pick.directors.length > 0 && <>Directed by {list(pick.directors)}. </>}
              {pick.writers.length > 0 && <>Written by {list(pick.writers)}.</>}
            </p>
          </div>

          {/* story + numbers */}
          <div className={`slab mt-3 px-5 py-4 ${panel("story")}`}>
            <p className="mono text-[0.62rem] uppercase tracking-[0.2em] text-[var(--key)]">The story</p>
            {pick.overview && <p className="mt-2 text-sm leading-relaxed text-[var(--ink-dim)]">{pick.overview}</p>}
            <div className="mono mt-3 flex flex-wrap gap-x-5 gap-y-1 text-[0.68rem] uppercase tracking-[0.1em] text-[var(--ink-dim)]">
              <span>
                Crowd <span className="text-white">{fmtStars(Math.round(pick.publicRating * 10) / 10)}</span>
              </span>
              <span>
                <span className="text-white">{pick.mlRatings.toLocaleString()}</span> ratings
              </span>
              {pick.countries.length > 0 && <span>{pick.countries.join(" / ")}</span>}
            </div>
          </div>

          {extras?.watch && <WhereToWatch watch={extras.watch} className={panel("watch")} />}

          {extras && extras.reviews.length > 0 && (
            <div className={`slab mt-3 px-5 py-4 ${panel("reviews")}`}>
              <p className="mono text-[0.62rem] uppercase tracking-[0.2em] text-[var(--key)]">What people are saying</p>
              <div className="mt-3 space-y-4">
                {extras.reviews.map((r) => (
                  <figure key={r.url}>
                    <blockquote className="border-l-2 border-[var(--key)] pl-3 text-sm leading-relaxed text-[var(--ink)] @3xl:line-clamp-4">&ldquo;{r.excerpt}&rdquo;</blockquote>
                    <figcaption className="mono mt-1.5 pl-3 text-[0.64rem] uppercase tracking-[0.12em] text-[var(--ink-faint)]">
                      <span className="text-[var(--key)]">{fmtStars(r.rating)}</span> · {r.author} ·{" "}
                      <a className="underline decoration-white/30 underline-offset-2 hover:text-white" href={r.url} target="_blank" rel="noreferrer">
                        full review
                      </a>
                    </figcaption>
                  </figure>
                ))}
              </div>
            </div>
          )}

         </div>
        </motion.div>
      </AnimatePresence>
      {notice && (
        <div className="slab mt-6 flex flex-wrap items-center justify-between gap-3 px-5 py-3 @3xl:mt-auto" role="status">
          <p className="text-sm text-[var(--ink-dim)]">
            We&apos;re out of new picks that fit. Only films from your watchlist are left.
          </p>
          <div className="flex items-center gap-4">
            <button className="btn-ghost" onClick={() => setNoticeFor(null)}>
              Keep this one
            </button>
            <button
              className="btn-ghost"
              onClick={() => {
                setNoticeFor(null);
                onSwap(true);
              }}
            >
              Show one from my watchlist
            </button>
          </div>
        </div>
      )}
      <div className={`flex items-center justify-between ${notice ? "mt-4 @3xl:pt-0" : "mt-8 @3xl:mt-auto @3xl:pt-6"}`}>
        <button
          className="btn-ghost"
          onClick={() => (onlyWatchlist ? setNoticeFor(pick.id) : onSwap(false))}
          disabled={!canSwap && !onlyWatchlist}
        >
          Swap this one
        </button>
        <button className="btn-primary" onClick={onNext}>
          {index + 1 < total ? "Next pick" : "See all three"}
        </button>
      </div>
    </div>
  );
}

const REGION_NAME = (code: string) => {
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
};

/** Streaming / rent / buy services in the visitor's country. TMDB's terms require crediting JustWatch for this data. */
function WhereToWatch({ watch, className = "" }: { watch: FilmExtras["watch"]; className?: string }) {
  const rows = ([["Stream", watch.stream], ["Rent or buy", watch.rentOrBuy]] as [string, Provider[]][]).filter(([, l]) => l.length);
  return (
    <div className={`slab mt-3 px-5 py-4 ${className}`}>
      <p className="mono text-[0.62rem] uppercase tracking-[0.2em] text-[var(--key)]">
        Where to watch <span className="text-[var(--ink-faint)]">· {REGION_NAME(watch.region)}</span>
      </p>
      {rows.length ? (
        <div className="mt-3 space-y-3">
          {rows.map(([label, list]) => (
            <div key={label} className="flex items-start gap-3">
              <span className="mono w-14 shrink-0 pt-1.5 leading-tight text-[0.64rem] uppercase tracking-[0.14em] text-[var(--ink-dim)]">{label}</span>
              <div className="flex flex-wrap gap-2">
                {list.map((p) => (
                  <a key={p.name} href={watch.link} target="_blank" rel="noreferrer" title={p.name} className="flex items-center gap-2 bg-[#111] py-1 pl-1 pr-2.5 text-xs transition hover:bg-[color-mix(in_srgb,var(--key)_25%,#000)]">
                    <img src={img(p.logo, "w92")} alt="" loading="lazy" className="h-7 w-7 rounded-[6px]" />
                    {p.name}
                  </a>
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <p className="mt-2 text-sm text-[var(--ink-dim)]">Not streaming, for rent or for sale in {REGION_NAME(watch.region)} right now.</p>
      )}
      <p className="mono mt-3 text-[0.58rem] uppercase tracking-[0.14em] text-[var(--ink-faint)]">Data from JustWatch via TMDB</p>
    </div>
  );
}

// ---------------------------------------------------------------- summary

function Summary({ picks, answers, onOpen, onRestart }: { picks: Pick[]; answers: Answer[]; onOpen: (i: number) => void; onRestart: () => void }) {
  return (
    <div className="flex flex-1 flex-col @3xl:grid @3xl:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)] @3xl:content-center @3xl:gap-x-10">
     <div>
      <p className="kicker">Tonight&apos;s lineup</p>
      <h1 className="display title mt-3 text-5xl"><span className="ribbon">Your three.</span></h1>
      <div className="mt-8 grid grid-cols-3 gap-3 @3xl:mt-5">
        {picks.map((p, i) => (
          // Column layout from the top (a button centers its content by default, so a long, wrapping title used to
          // push the other posters down); the title box grows so all three label rows share one baseline
          <button key={p.id} className="group flex flex-col justify-start text-left" onClick={() => onOpen(i)}>
            <div className="aspect-[2/3] w-full overflow-hidden border border-[var(--key)] bg-black p-1 shadow-[0_0_22px_color-mix(in_srgb,var(--key)_40%,transparent)]">
              {p.poster && <img src={img(p.poster, "w342")} alt={p.title} className="h-full w-full object-cover transition group-hover:scale-105" />}
            </div>
            <div className="mt-2 flex flex-1 flex-col bg-black">
              <p className="flex-1 px-2 py-1 text-sm font-semibold leading-tight">{p.title}</p>
              <p className="mono px-2 pb-1 text-[0.6rem] uppercase tracking-[0.12em] text-[var(--key)]">{SLOT_COPY[p.slot].label}</p>
            </div>
          </button>
        ))}
      </div>
     </div>

     <div className="flex flex-col">
      {/* the answers that led here, as a vertical path */}
      {answers.length > 0 && (
        <div className="slab mt-6 px-5 py-4 @3xl:mt-0">
          <p className="mono text-[0.62rem] uppercase tracking-[0.2em] text-[var(--key)]">How you got here</p>
          {/* one colour throughout: a dot per answer, a dotted line between, a checked square at the end */}
          <ol className="relative mt-3">
            {answers.map((a) => (
              <li key={a.key} className="relative flex gap-3 pb-3">
                <span className="absolute left-[6px] top-[17px] -bottom-[3px] border-l-2 border-dotted border-[color-mix(in_srgb,var(--key)_70%,transparent)]" />
                <span className="mx-[2px] mt-[4px] h-[10px] w-[10px] shrink-0 rounded-full bg-[var(--key)]" />
                <div className="min-w-0">
                  <p className="text-[0.7rem] leading-tight text-[var(--ink-faint)]">{BY_KEY[a.key].text}</p>
                  <p className="text-sm font-semibold leading-snug text-white">{a.label}</p>
                </div>
              </li>
            ))}
            <li className="relative flex items-center gap-3">
              <span className="flex h-[14px] w-[14px] shrink-0 items-center justify-center bg-[var(--key)] text-[#2a0a0b]">
                <svg viewBox="0 0 10 10" className="h-[9px] w-[9px]" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
                  <path d="M1.6 5.2l2.2 2.2L8.4 2.8" />
                </svg>
              </span>
              <p className="mono text-[0.68rem] uppercase tracking-[0.14em] text-white">Your three</p>
            </li>
          </ol>
        </div>
      )}

      <div className="mt-auto flex flex-col items-center gap-3 pt-10 @3xl:mt-5 @3xl:pt-0">
        <button className="btn-primary" onClick={onRestart}>
          Start over
        </button>
        <p className="caption text-center text-[0.66rem] text-[var(--ink-dim)]">
          <span>
          This product uses the TMDB API but is not endorsed or certified by TMDB. Ratings data: MovieLens (GroupLens). Not affiliated with
          Letterboxd.
          </span>
        </p>
      </div>
     </div>
    </div>
  );
}

