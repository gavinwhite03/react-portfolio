"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BAR_LEVELS,
  LEVELS,
  answer,
  answerEdge,
  answerLadder,
  changes,
  clamp,
  edgeCandidates,
  edgeQuestions,
  fmt,
  importCsv,
  inScope,
  ladderQuestion,
  loadSession,
  members,
  moveToTier,
  nextLadder,
  queueUnsure,
  question,
  questionsLeft,
  quickRate,
  quickUnsure,
  reconcile,
  refreshBars,
  saveSession,
  scoped,
  sessionFromFiles,
  setBar,
  shiftEdge,
  stars,
  startQuick,
  testBatch,
  tierOrder,
  type Change,
  type RFilm,
  type Scope,
  type Session,
  type Step,
} from "@/lib/rerate/model";
import { withBase } from "@/lib/basePath";

const POSTER_KEY = "rerate:posters";
const img = (path: string | null | undefined, size: "w92" | "w185" | "w342") => (path ? `https://image.tmdb.org/t/p/${size}${path}` : "");

type Posters = Record<string, string | null>;
type Update = (f: (s: Session) => Session) => void;

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Keyboard shortcuts for a step; ignored while typing in a field. */
function useKeys(handler: (e: KeyboardEvent) => void) {
  const ref = useRef(handler);
  useEffect(() => {
    ref.current = handler;
  });
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      ref.current(e);
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);
}

const MAIN: { step: Step; label: string }[] = [
  { step: "setup", label: "Filters" },
  { step: "bars", label: "Benchmarks" },
  { step: "quick", label: "Quick pass" },
  { step: "edges", label: "Edges" },
  { step: "review", label: "Review & export" },
];
const TOOLS: { step: Step; label: string }[] = [
  { step: "board", label: "Tier board" },
  { step: "finetune", label: "Head-to-head" },
];

export default function Rerate() {
  const [session, setSession] = useState<Session | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [posters, setPosters] = useState<Posters>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const history = useRef<Session[]>([]);
  const [canUndo, setCanUndo] = useState(false);

  // Restore the saved session and poster cache (client only).
  useEffect(() => {
    const s = loadSession();
    let p: Posters = {};
    try {
      p = JSON.parse(localStorage.getItem(POSTER_KEY) ?? "{}");
    } catch {
      /* no cache */
    }
    queueMicrotask(() => {
      setSession(s);
      setPosters(p);
      setLoaded(true);
    });
  }, []);

  useEffect(() => {
    if (loaded) saveSession(session);
  }, [session, loaded]);

  // Fetch posters for films not in the cache.
  useEffect(() => {
    if (!session) return;
    const missing = session.films.filter((f) => !(f.uri in posters));
    if (!missing.length) return;
    let live = true;
    fetch(withBase("/api/posters"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ films: missing.map((f) => ({ name: f.name, year: f.year })) }) })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((d: { posters: (string | null)[] }) => {
        if (!live) return;
        setPosters((prev) => {
          const next = { ...prev };
          missing.forEach((f, i) => (next[f.uri] = d.posters[i] ?? null));
          try {
            localStorage.setItem(POSTER_KEY, JSON.stringify(next));
          } catch {
            /* fine */
          }
          return next;
        });
      })
      .catch(() => {
        /* posters are optional: titles show instead */
      });
    return () => {
      live = false;
    };
  }, [session, posters]);

  const update = useCallback<Update>((f) => {
    setSession((prev) => {
      if (!prev) return prev;
      const value = f(prev);
      if (value !== prev) {
        history.current = [...history.current.slice(-199), prev];
        setCanUndo(true);
      }
      return value;
    });
  }, []);

  const undo = useCallback(() => {
    const prev = history.current.pop();
    setCanUndo(history.current.length > 0);
    if (prev) setSession(prev);
  }, []);

  const onFiles = async (files: File[]) => {
    if (!files.length) return;
    setBusy(true);
    setError(null);
    try {
      const s = await sessionFromFiles(files);
      history.current = [];
      setCanUndo(false);
      setSession(s);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't read that file.");
    } finally {
      setBusy(false);
    }
  };

  const goto = useCallback(
    (step: Step) =>
      update((s) => {
        if (step === "finetune") return { ...reconcile(s), step };
        if (step === "bars") return { ...refreshBars(s), step };
        if (step === "quick") return { ...nextLadder(s), step };
        return { ...s, step };
      }),
    [update],
  );

  const startOver = () => {
    if (!confirm("Start over? This clears all your rerating on this device.")) return;
    history.current = [];
    setCanUndo(false);
    setSession(null);
  };

  if (!loaded) return <div className="min-h-screen" />;
  const changed = session ? changes(session).length : 0;

  return (
    <div className="mx-auto min-h-screen max-w-6xl px-4 pb-24 pt-6 sm:px-6">
      <header className="mb-6 space-y-3">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <div>
            <h1 className="font-[family-name:var(--font-blanka)] text-3xl tracking-wide text-[var(--key)]">Rerate</h1>
            <p className="text-sm text-[var(--ink-faint)]">Rerate your whole Letterboxd history. Your diary stays as it is.</p>
          </div>
          {session && (
            <div className="ml-auto flex items-center gap-2 text-sm">
              <span className="mr-1 text-[var(--ink-faint)]">{changed} changed</span>
              <button onClick={undo} disabled={!canUndo} className="rounded-full border border-white/15 px-3 py-1.5 enabled:hover:border-white/40 disabled:opacity-30">
                Undo
              </button>
              <button onClick={startOver} className="rounded-full border border-white/15 px-3 py-1.5 text-[var(--ink-dim)] hover:border-white/40">
                Start over
              </button>
            </div>
          )}
        </div>
        {session && (
          <nav className="-mx-4 flex items-center gap-1 overflow-x-auto px-4 text-sm [scrollbar-width:none] sm:mx-0 sm:px-0">
            {MAIN.map((t, i) => (
              <button
                key={t.step}
                onClick={() => goto(t.step)}
                className={`shrink-0 rounded-full px-3 py-1.5 transition ${session.step === t.step ? "bg-[var(--key)] font-semibold text-black" : "text-[var(--ink-dim)] hover:bg-white/5 hover:text-white"}`}
              >
                {i + 1}. {t.label}
              </button>
            ))}
            <span className="mx-2 h-5 w-px shrink-0 bg-white/15" />
            {TOOLS.map((t) => (
              <button
                key={t.step}
                onClick={() => goto(t.step)}
                className={`shrink-0 rounded-full border px-3 py-1 transition ${session.step === t.step ? "border-[var(--key)] text-[var(--key)]" : "border-white/10 text-[var(--ink-faint)] hover:text-white"}`}
              >
                {t.label}
              </button>
            ))}
          </nav>
        )}
      </header>

      {!session ? (
        <Upload busy={busy} error={error} onFiles={onFiles} />
      ) : session.step === "setup" ? (
        <Setup session={session} update={update} />
      ) : session.step === "quick" ? (
        <Quick session={session} posters={posters} update={update} undo={undo} goto={goto} />
      ) : session.step === "edges" ? (
        <Edges session={session} posters={posters} update={update} goto={goto} />
      ) : session.step === "bars" ? (
        <Bars session={session} posters={posters} update={update} />
      ) : session.step === "board" ? (
        <Board session={session} posters={posters} update={update} goto={goto} />
      ) : session.step === "finetune" ? (
        <FineTune session={session} posters={posters} update={update} undo={undo} />
      ) : (
        <Review session={session} posters={posters} />
      )}
    </div>
  );
}

// ================================================================ shared bits

function Poster({
  film,
  poster,
  size = "sm",
  selected,
  dim,
  badge,
  onClick,
  draggable,
  onDragStart,
}: {
  film: RFilm;
  poster: string | null | undefined;
  size?: "sm" | "md" | "lg";
  selected?: boolean;
  dim?: boolean;
  badge?: React.ReactNode;
  onClick?: () => void;
  draggable?: boolean;
  onDragStart?: (e: React.DragEvent) => void;
}) {
  const box = size === "lg" ? "w-40 sm:w-52" : size === "md" ? "w-[76px] sm:w-[88px]" : "w-[52px]";
  // A plain box when it isn't interactive, so it can sit inside other buttons.
  const Tag = onClick || draggable ? "button" : "div";
  return (
    <Tag
      type={Tag === "button" ? "button" : undefined}
      title={`${film.name}${film.year ? ` (${film.year})` : ""} · was ${stars(film.old)}`}
      onClick={onClick}
      draggable={draggable}
      onDragStart={onDragStart}
      className={`relative aspect-[2/3] shrink-0 overflow-hidden rounded-md bg-white/5 ring-offset-2 ring-offset-black transition ${box} ${selected ? "ring-2 ring-[var(--key)]" : "hover:brightness-110"} ${dim ? "opacity-35" : ""}`}
    >
      {poster ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={img(poster, size === "lg" ? "w342" : size === "md" ? "w185" : "w92")} alt="" className="h-full w-full object-cover" loading="lazy" draggable={false} />
      ) : (
        <span className={`flex h-full w-full items-center justify-center p-1 text-center leading-tight text-[var(--ink-dim)] ${size === "lg" ? "text-base" : size === "md" ? "text-[11px]" : "text-[9px]"}`}>
          {film.name}
        </span>
      )}
      {selected && <span className="absolute inset-0 bg-[var(--key)]/25" />}
      {badge}
    </Tag>
  );
}

function Delta({ from, to }: { from: number | null; to: number | null }) {
  if (to == null || from === to) return null;
  const up = from == null || to > from;
  return (
    <span className={`absolute right-0.5 top-0.5 rounded px-1 text-[9px] font-bold leading-4 ${up ? "bg-emerald-400 text-black" : "bg-rose-400 text-black"}`}>
      {from == null ? "new" : `${up ? "+" : "−"}${fmt(Math.abs(to - from))}`}
    </span>
  );
}

function FilmCaption({ film, rating, note }: { film: RFilm; rating?: number | null; note?: string }) {
  return (
    <div className="max-w-56 text-center">
      <div className="font-semibold leading-tight">{film.name}</div>
      <div className="text-xs text-[var(--ink-faint)]">
        {film.year ?? ""} · {note ?? `now ${stars(rating ?? null)}`} ·{" "}
        <a href={film.uri} target="_blank" rel="noreferrer" className="underline hover:text-white">
          Letterboxd
        </a>
      </div>
    </div>
  );
}

const Btn = ({ children, onClick, primary, disabled, className = "" }: { children: React.ReactNode; onClick: () => void; primary?: boolean; disabled?: boolean; className?: string }) => (
  <button
    onClick={onClick}
    disabled={disabled}
    className={`rounded-full px-4 py-2 text-sm transition disabled:opacity-35 ${primary ? "bg-[var(--key)] font-semibold text-black enabled:hover:brightness-110" : "border border-white/15 enabled:hover:border-white/40"} ${className}`}
  >
    {children}
  </button>
);

const Kbd = ({ children }: { children: React.ReactNode }) => <kbd className="ml-1.5 rounded border border-current/30 px-1 text-[10px] opacity-60">{children}</kbd>;

// ================================================================ upload

function Upload({ busy, error, onFiles }: { busy: boolean; error: string | null; onFiles: (f: File[]) => void }) {
  const [over, setOver] = useState(false);
  return (
    <div className="mx-auto max-w-xl">
      <label
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          onFiles([...e.dataTransfer.files]);
        }}
        className={`flex cursor-pointer flex-col items-center gap-3 rounded-2xl border-2 border-dashed px-6 py-14 text-center transition ${over ? "border-[var(--key)] bg-white/5" : "border-white/15 hover:border-white/30"}`}
      >
        <span className="text-lg font-semibold">{busy ? "Reading…" : "Drop your Letterboxd export .zip"}</span>
        <span className="text-sm text-[var(--ink-dim)]">or click to choose it. The file is read on this device and never uploaded.</span>
        <input type="file" accept=".zip,.csv" multiple className="hidden" onChange={(e) => onFiles([...(e.target.files ?? [])])} />
      </label>
      {error && <p className="mt-4 text-sm text-red-300">{error}</p>}
      <ol className="mt-8 list-decimal space-y-2 pl-5 text-sm text-[var(--ink-dim)]">
        <li>
          Export your data from{" "}
          <a className="underline hover:text-white" href="https://letterboxd.com/settings/data/" target="_blank" rel="noreferrer">
            letterboxd.com/settings/data
          </a>
          .
        </li>
        <li>Choose which films to rerate, for example only ratings older than a year.</li>
        <li>Pick one benchmark film per rating: the film that just earns it.</li>
        <li>Quick pass: one arrow key per film to keep it, or move it half a star down or up. Unsure films are compared with your benchmarks.</li>
        <li>Edge check: for each rating, tap the films that deserve half a star more or less. Then download a CSV for Letterboxd&apos;s importer.</li>
      </ol>
    </div>
  );
}

// ================================================================ 1. filters

function isoMonthsAgo(months: number) {
  const d = new Date();
  d.setMonth(d.getMonth() - months);
  return d.toISOString().slice(0, 10);
}

function Setup({ session, update }: { session: Session; update: Update }) {
  const [scope, setScope] = useState<Scope>(session.scope);
  const presets = [
    { label: "Any time", value: null },
    { label: "Over 6 months ago", value: isoMonthsAgo(6) },
    { label: "Over 1 year ago", value: isoMonthsAgo(12) },
    { label: "Over 2 years ago", value: isoMonthsAgo(24) },
  ];
  const count = session.films.filter((f) => inScope(f, scope)).length;
  const levels: (number | null)[] = [...LEVELS, null];
  const minutes = Math.max(1, Math.round((count * 1.5 + 20 * 12) / 60));
  const started = session.quick.order.length > 0;
  const changedScope = JSON.stringify(scope) !== JSON.stringify(session.scope);

  const toggle = (l: number | null) =>
    setScope((s) => ({ ...s, levels: s.levels.includes(l) ? s.levels.filter((x) => x !== l) : [...s.levels, l] }));

  return (
    <div className="mx-auto max-w-2xl space-y-8">
      <section>
        <h2 className="font-semibold">Which films do you want to rerate?</h2>
        <p className="mt-1 text-sm text-[var(--ink-dim)]">Everything else keeps its rating. You can still move any film by hand on the tier board.</p>
      </section>

      <section>
        <h3 className="mb-2 text-xs uppercase tracking-wider text-[var(--ink-faint)]">Last rated</h3>
        <div className="flex flex-wrap gap-2">
          {presets.map((p) => (
            <button
              key={p.label}
              onClick={() => setScope((s) => ({ ...s, before: p.value }))}
              className={`rounded-full border px-3 py-1.5 text-sm ${scope.before === p.value ? "border-[var(--key)] bg-[var(--key)]/15 text-white" : "border-white/15 text-[var(--ink-dim)] hover:border-white/40"}`}
            >
              {p.label}
            </button>
          ))}
          <label className="flex items-center gap-2 rounded-full border border-white/15 px-3 py-1 text-sm text-[var(--ink-dim)]">
            before
            <input
              type="date"
              value={scope.before ?? ""}
              onChange={(e) => setScope((s) => ({ ...s, before: e.target.value || null }))}
              className="bg-transparent text-white [color-scheme:dark]"
            />
          </label>
        </div>
      </section>

      <section>
        <h3 className="mb-2 text-xs uppercase tracking-wider text-[var(--ink-faint)]">Current rating</h3>
        <div className="flex flex-wrap gap-2">
          {levels.map((l) => {
            const n = session.films.filter((f) => f.old === l && inScope(f, { ...scope, levels: [l] })).length;
            const on = scope.levels.includes(l);
            return (
              <button
                key={String(l)}
                onClick={() => toggle(l)}
                className={`rounded-lg border px-3 py-1.5 text-sm ${on ? "border-[var(--key)] bg-[var(--key)]/15" : "border-white/10 text-[var(--ink-faint)] line-through"}`}
              >
                <span className="font-semibold">{l == null ? "Unrated" : fmt(l)}</span> <span className="opacity-60">{n}</span>
              </button>
            );
          })}
          <button onClick={() => setScope((s) => ({ ...s, levels: [...LEVELS, null] }))} className="px-2 text-xs text-[var(--ink-faint)] hover:text-white">
            all
          </button>
          <button onClick={() => setScope((s) => ({ ...s, levels: [] }))} className="px-2 text-xs text-[var(--ink-faint)] hover:text-white">
            none
          </button>
        </div>
      </section>

      <section className="flex flex-wrap items-center gap-4 rounded-2xl border border-white/10 bg-white/[0.02] p-4">
        <div className="flex-1">
          <div className="text-2xl font-bold">{count} films</div>
          <div className="text-sm text-[var(--ink-dim)]">about {minutes} min: pick benchmarks, a key press per film, then a couple of taps per rating</div>
        </div>
        <Btn
          primary
          disabled={!count}
          onClick={() => update((s) => ({ ...refreshBars(s), scope, step: "bars", quick: changedScope ? { order: [], pos: 0 } : s.quick }))}
        >
          Next: pick benchmarks →
        </Btn>
        {started && changedScope && <p className="w-full text-xs text-[var(--ink-faint)]">New filters restart the quick pass. Ratings you&apos;ve already changed stay.</p>}
      </section>
    </div>
  );
}

// ================================================================ 2. quick pass

function Quick({ session, posters, update, undo, goto }: { session: Session; posters: Posters; update: Update; undo: () => void; goto: (s: Step) => void }) {
  const byUri = useMemo(() => new Map(session.films.map((f) => [f.uri, f])), [session.films]);
  const { order, pos } = session.quick;
  const uri = order[pos];
  const film = uri ? byUri.get(uri) : undefined;
  const cur = uri ? session.tier[uri] : null;
  const prevUri = pos > 0 ? order[pos - 1] : null;
  const prev = prevUri ? byUri.get(prevUri) : undefined;

  const rate = (r: number | null) => update((s) => quickRate(s, r));
  const unsure = () => update(quickUnsure);

  const placing = ladderQuestion(session) != null;

  // ← lower, → higher (Shift for a full star), Space keep, ↑ not sure. The benchmark card has its own keys.
  useKeys((e) => {
    if (!film || placing) return;
    if ((e.key === "z" && (e.ctrlKey || e.metaKey)) || e.key === "Backspace") {
      e.preventDefault();
      undo();
      return;
    }
    const step = e.shiftKey ? 1 : 0.5;
    if (e.key === "ArrowUp") {
      e.preventDefault();
      unsure();
    } else if (e.key === " ") {
      e.preventDefault();
      rate(cur);
    } else if (cur != null && e.key === "ArrowLeft") {
      e.preventDefault();
      rate(cur - step);
    } else if (cur != null && e.key === "ArrowRight") {
      e.preventDefault();
      rate(cur + step);
    }
  });

  if (!order.length) {
    return (
      <div className="mx-auto max-w-md text-center">
        <p className="text-[var(--ink-dim)]">Choose which films to rerate first.</p>
        <Btn primary className="mt-4" onClick={() => goto("setup")}>
          Go to filters
        </Btn>
      </div>
    );
  }

  const waiting = session.unsure.length > 0 && !placing && (
    <p className="mb-4 rounded-xl border border-amber-300/20 bg-amber-300/5 px-4 py-2 text-center text-sm text-[var(--ink-dim)]">
      {session.unsure.length} unsure {session.unsure.length === 1 ? "film is" : "films are"} waiting.{" "}
      <button onClick={() => goto("bars")} className="underline hover:text-white">
        Pick benchmarks
      </button>{" "}
      to place {session.unsure.length === 1 ? "it" : "them"}.
    </p>
  );

  if (placing) {
    return (
      <div className="mx-auto max-w-3xl">
        <p className="mb-3 text-center text-xs uppercase tracking-wider text-[var(--ink-faint)]">Not sure? Let&apos;s place it against your benchmarks</p>
        <LadderCard session={session} posters={posters} update={update} undo={undo} />
      </div>
    );
  }

  if (!film) {
    const moved = order.filter((u) => session.tier[u] !== byUri.get(u)!.old).length;
    return (
      <div className="mx-auto max-w-md rounded-2xl border border-emerald-400/20 bg-emerald-400/5 p-6 text-center">
        {waiting}
        <p className="text-lg font-semibold">Quick pass done</p>
        <p className="mt-1 text-sm text-[var(--ink-dim)]">
          {order.length} films, {moved} changed.
        </p>
        <div className="mt-4 flex justify-center gap-2">
          <Btn onClick={undo}>Back</Btn>
          <Btn primary onClick={() => goto("edges")}>
            Next: edge check →
          </Btn>
        </div>
      </div>
    );
  }

  const choices: { label: string; r: number; key: string; small?: boolean }[] =
    cur == null
      ? []
      : [
          { label: "−1★", r: cur - 1, key: "⇧←", small: true },
          { label: "½★ lower", r: cur - 0.5, key: "←" },
          { label: `Keep ${fmt(cur)}`, r: cur, key: "Space" },
          { label: "½★ higher", r: cur + 0.5, key: "→" },
          { label: "+1★", r: cur + 1, key: "⇧→", small: true },
        ].filter((c) => clamp(c.r) === c.r);

  return (
    <div className="mx-auto max-w-3xl">
      {waiting}
      <div className="mb-5 flex items-center gap-3 text-sm">
        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/10">
          <div className="h-full bg-[var(--key)] transition-all" style={{ width: `${(pos / order.length) * 100}%` }} />
        </div>
        <span className="tabular-nums text-[var(--ink-faint)]">
          {pos + 1} / {order.length}
        </span>
        <button onClick={() => goto("edges")} className="text-xs text-[var(--ink-faint)] hover:text-white">
          skip to edges →
        </button>
      </div>

      <div className="flex flex-col items-center gap-3">
        <Poster key={film.uri} film={film} poster={posters[film.uri]} size="lg" />
        <FilmCaption film={film} note={film.ratedOn ? `rated ${film.ratedOn}` : "never rated"} />
        <div className="text-3xl font-bold text-[var(--key)]">{cur == null ? "Unrated" : stars(cur)}</div>
        {film.diary > 0 && <div className="text-xs text-[var(--ink-faint)]">{film.diary} diary {film.diary === 1 ? "entry keeps its" : "entries keep their"} own rating</div>}
      </div>

      <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
        {cur == null ? (
          <>
            {[...LEVELS].reverse().map((l) => (
              <button key={l} onClick={() => rate(l)} className="w-11 rounded-lg border border-white/15 py-2 text-sm font-semibold hover:border-[var(--key)] hover:text-[var(--key)]">
                {fmt(l)}
              </button>
            ))}
            <Btn onClick={() => rate(null)}>
              Leave unrated
              <Kbd>Space</Kbd>
            </Btn>
          </>
        ) : (
          choices.map((c) => (
            <button
              key={c.label}
              onClick={() => rate(c.r)}
              className={`rounded-full border py-2 transition ${c.r === cur ? "border-[var(--key)] bg-[var(--key)] px-6 font-semibold text-black hover:brightness-110" : c.small ? "border-white/10 px-3 text-xs text-[var(--ink-dim)] hover:border-white/40" : "border-white/20 px-5 hover:border-white/50"}`}
            >
              {c.label}
              <Kbd>{c.key}</Kbd>
            </button>
          ))
        )}
      </div>
      <div className="mt-3 flex justify-center gap-2">
        <button onClick={unsure} className="rounded-full px-4 py-1.5 text-sm text-[var(--ink-dim)] hover:bg-white/5 hover:text-white">
          Not sure: compare with benchmarks
          <Kbd>↑</Kbd>
        </button>
        <button onClick={undo} disabled={pos === 0} className="rounded-full px-4 py-1.5 text-sm text-[var(--ink-dim)] hover:bg-white/5 hover:text-white disabled:opacity-30">
          Back
          <Kbd>⌫</Kbd>
        </button>
      </div>

      <div className="mt-8 flex items-center justify-between gap-4 border-t border-white/5 pt-4 text-xs text-[var(--ink-faint)]">
        <span>
          {prev
            ? `Last: ${prev.name} ${session.unsure.includes(prev.uri) ? "→ waiting for benchmarks" : session.tier[prev.uri] === prev.old ? "kept" : `${fmt(prev.old)} → ${fmt(session.tier[prev.uri])}`}`
            : "Keys: ← lower · → higher · Space keep · ↑ not sure · Shift for a full star"}
        </span>
        <div className="flex gap-1">
          {order.slice(pos + 1, pos + 7).map((u) => (
            <Poster key={u} film={byUri.get(u)!} poster={posters[u]} dim />
          ))}
        </div>
      </div>
    </div>
  );
}

// ================================================================ 3. edge check

function Edges({ session, posters, update, goto }: { session: Session; posters: Posters; update: Update; goto: (s: Step) => void }) {
  const byUri = useMemo(() => new Map(session.films.map((f) => [f.uri, f])), [session.films]);
  const open = edgeQuestions(session);
  const q = open[0];
  const [sel, setSel] = useState<Set<string>>(new Set());
  const qKey = q ? `${q.level}${q.dir}` : "";
  const [selKey, setSelKey] = useState(qKey);
  if (selKey !== qKey) {
    setSelKey(qKey);
    setSel(new Set());
  }

  const submit = () => {
    if (!q) return;
    update((s) => answerEdge(s, q.level, q.dir, [...sel]));
  };
  useKeys((e) => {
    if (e.key === "Enter" && q) {
      e.preventDefault(); // or Enter would also click the focused poster
      submit();
    }
  });

  const tiersInScope = LEVELS.filter((l) => members(session, l, true).length);
  const answered = Object.values(session.edges).reduce((n, d) => n + (d.up ? 1 : 0) + (d.down ? 1 : 0), 0);

  return (
    <div className="grid gap-6 lg:grid-cols-[200px_1fr]">
      <aside className="order-last space-y-1 lg:order-first">
        <p className="mb-2 text-xs uppercase tracking-wider text-[var(--ink-faint)]">
          {answered} / {answered + open.length} questions
        </p>
        {tiersInScope.map((l) => {
          const up = open.some((x) => x.level === l && x.dir === "up");
          const down = open.some((x) => x.level === l && x.dir === "down");
          return (
            <div key={l} className={`flex items-center justify-between rounded-lg px-3 py-1.5 text-sm ${q?.level === l ? "bg-white/10" : ""}`}>
              <span>
                <span className="font-semibold">{fmt(l)}</span> <span className="text-[var(--ink-faint)]">{members(session, l, true).length}</span>
              </span>
              <span className={`text-xs ${!up && !down ? "text-emerald-300" : "text-[var(--ink-faint)]"}`}>{!up && !down ? "✓" : `${up ? "↑" : ""}${down ? "↓" : ""} to ask`}</span>
            </div>
          );
        })}
        {Object.keys(session.edges).length > 0 && (
          <button onClick={() => update((s) => ({ ...s, edges: {}, edgeMoved: {} }))} className="mt-3 px-3 text-xs text-[var(--ink-faint)] hover:text-white">
            Ask them all again
          </button>
        )}
      </aside>

      <section>
        {q ? (
          <>
            <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold">
                  {q.dir === "up" ? (
                    <>
                      Which of your <span className="text-[var(--key)]">{fmt(q.level)}★</span> films deserve <span className="text-emerald-300">{fmt(q.level + 0.5)}★</span>?
                    </>
                  ) : (
                    <>
                      Which of your <span className="text-[var(--key)]">{fmt(q.level)}★</span> films only deserve <span className="text-rose-300">{fmt(q.level - 0.5)}★</span>?
                    </>
                  )}
                </h2>
                <p className="text-sm text-[var(--ink-dim)]">Tap the ones that stand out, then confirm. Usually that&apos;s none or just a few.</p>
              </div>
              <Btn primary onClick={submit}>
                {sel.size ? `Move ${sel.size} to ${fmt(q.level + (q.dir === "up" ? 0.5 : -0.5))}★` : "None, next"} <Kbd>Enter</Kbd>
              </Btn>
            </div>
            <div className="flex flex-wrap gap-2">
              {edgeCandidates(session, q.level, q.dir).map((u) => {
                const f = byUri.get(u)!;
                return (
                  <Poster
                    key={u}
                    film={f}
                    poster={posters[u]}
                    size="md"
                    selected={sel.has(u)}
                    badge={<Delta from={f.old} to={q.level} />}
                    onClick={() =>
                      setSel((p) => {
                        const n = new Set(p);
                        if (n.has(u)) n.delete(u);
                        else n.add(u);
                        return n;
                      })
                    }
                  />
                );
              })}
            </div>
          </>
        ) : (
          <div className="mx-auto max-w-md rounded-2xl border border-emerald-400/20 bg-emerald-400/5 p-6 text-center">
            <p className="text-lg font-semibold">Edge check done</p>
            <div className="mt-4 flex justify-center gap-2">
              <Btn primary onClick={() => goto("review")}>
                Next: review →
              </Btn>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

// ================================================================ 2. benchmarks

function Bars({ session, posters, update }: { session: Session; posters: Posters; update: Update }) {
  const byUri = useMemo(() => new Map(session.films.map((f) => [f.uri, f])), [session.films]);
  const [choosing, setChoosing] = useState<number | null>(null);
  const started = session.quick.order.length > 0;
  const picked = BAR_LEVELS.filter((l) => session.bars[String(l)]).length;

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <section>
        <h2 className="font-semibold">Pick a benchmark film for each rating</h2>
        <p className="mt-1 text-sm text-[var(--ink-dim)]">
          Choose a film that <span className="text-white">just earns</span> each rating: the bar every other film at that rating has to clear. There&apos;s a suggestion for each
          already. Click a rating to change it. When you&apos;re unsure about a film in the quick pass, it&apos;s compared with these, usually one or two questions.
        </p>
      </section>
      <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-2 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:px-0">
        {BAR_LEVELS.map((l) => {
          const u = session.bars[String(l)];
          const f = u ? byUri.get(u) : undefined;
          return (
            <button
              key={l}
              onClick={() => setChoosing(choosing === l ? null : l)}
              className={`flex w-[92px] shrink-0 flex-col items-center gap-1 rounded-xl border p-1.5 text-center transition ${choosing === l ? "border-[var(--key)] bg-white/5" : "border-white/10 hover:border-white/30"}`}
            >
              <span className="text-sm font-bold">{fmt(l)}★</span>
              {f ? <Poster film={f} poster={posters[f.uri]} /> : <span className="flex aspect-[2/3] w-[52px] items-center justify-center rounded-md bg-white/5 text-[10px] text-[var(--ink-faint)]">none</span>}
              <span className="line-clamp-2 text-[10px] leading-tight text-[var(--ink-dim)]">{f?.name ?? "pick one"}</span>
            </button>
          );
        })}
      </div>
      {choosing != null && (
        <div className="rounded-xl border border-white/10 bg-white/[0.02] p-3">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-sm">
            <span>
              Which of your {fmt(choosing)}★ films <span className="font-semibold">only just earns {fmt(choosing)}★</span>?
            </span>
            <button onClick={() => update((s) => setBar(s, choosing, null))} className="text-xs text-[var(--ink-faint)] hover:text-white">
              no benchmark for {fmt(choosing)}
            </button>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {members(session, choosing).map((u) => (
              <Poster
                key={u}
                film={byUri.get(u)!}
                poster={posters[u]}
                selected={session.bars[String(choosing)] === u}
                onClick={() => {
                  update((s) => setBar(s, choosing, u));
                  setChoosing(null);
                }}
              />
            ))}
          </div>
        </div>
      )}
      <section className="flex flex-wrap items-center gap-3 rounded-2xl border border-white/10 bg-white/[0.02] p-4">
        <p className="flex-1 text-sm text-[var(--ink-dim)]">
          {picked} of {BAR_LEVELS.length} picked. Benchmark films keep their rating and are skipped in the quick pass and edge check.
        </p>
        {started && <Btn onClick={() => update((s) => startQuick(s, s.scope))}>Restart quick pass</Btn>}
        <Btn primary onClick={() => update((s) => (started ? { ...nextLadder(s), step: "quick" } : startQuick(s, s.scope)))}>
          {started ? "Continue quick pass →" : "Start quick pass →"}
        </Btn>
      </section>
    </div>
  );
}

/** "Is this film at least as good as your N★ benchmark?" Shown in the quick pass until the film is placed. */
function LadderCard({ session, posters, update, undo }: { session: Session; posters: Posters; update: Update; undo: () => void }) {
  const byUri = useMemo(() => new Map(session.films.map((f) => [f.uri, f])), [session.films]);
  const q = ladderQuestion(session)!;
  const film = byUri.get(q.film)!;
  const bar = byUri.get(q.bar)!;
  const yes = () => update((s) => answerLadder(s, true));
  const no = () => update((s) => answerLadder(s, false));
  useKeys((e) => {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      yes();
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      no();
    } else if ((e.key === "z" && (e.ctrlKey || e.metaKey)) || e.key === "Backspace") {
      e.preventDefault();
      undo();
    }
  });
  return (
    <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-4 sm:p-6">
      <p className="mb-4 text-center text-sm text-[var(--ink-dim)]">
        Is <span className="font-semibold text-white">{film.name}</span> at least as good as your <span className="font-semibold text-[var(--key)]">{fmt(q.level)}★</span> benchmark?
      </p>
      <div className="flex items-start justify-center gap-4 sm:gap-10">
        <div className="flex flex-col items-center gap-2">
          <Poster key={film.uri} film={film} poster={posters[film.uri]} size="lg" onClick={yes} />
          <FilmCaption film={film} note={`was ${stars(film.old)}`} />
        </div>
        <div className="flex flex-col items-center gap-2">
          <Poster key={bar.uri} film={bar} poster={posters[bar.uri]} size="lg" onClick={no} />
          <FilmCaption film={bar} note={`${fmt(q.level)}★ benchmark`} />
        </div>
      </div>
      <div className="mt-5 flex flex-wrap justify-center gap-2">
        <Btn primary onClick={yes}>
          Yes, at least as good <Kbd>←</Kbd>
        </Btn>
        <Btn onClick={no}>
          No, it&apos;s worse <Kbd>→</Kbd>
        </Btn>
        <Btn onClick={undo}>
          Back <Kbd>⌫</Kbd>
        </Btn>
      </div>
    </div>
  );
}

// ================================================================ tool: tier board

function Board({ session, posters, update, goto }: { session: Session; posters: Posters; update: Update; goto: (s: Step) => void }) {
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [overTier, setOverTier] = useState<string | null>(null);
  const byUri = useMemo(() => new Map(session.films.map((f) => [f.uri, f])), [session.films]);
  const rows: (number | null)[] = [...LEVELS, null];

  const move = (uris: string[], level: number | null) => {
    if (!uris.length) return;
    update((s) => moveToTier(s, uris, level));
    setSel(new Set());
  };
  const toggle = (u: string) =>
    setSel((prev) => {
      const n = new Set(prev);
      if (n.has(u)) n.delete(u);
      else n.add(u);
      return n;
    });

  return (
    <div>
      <p className="mb-4 max-w-2xl text-sm text-[var(--ink-dim)]">Every film, at its new rating. Click films to select them (or drag them), then click a rating to move them there.</p>

      {sel.size > 0 && (
        <div className="sticky top-2 z-10 mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-white/10 bg-[var(--panel)] p-2 text-sm backdrop-blur">
          <span className="px-2 font-semibold">{sel.size} selected → move to</span>
          {rows.map((l) => (
            <button key={String(l)} onClick={() => move([...sel], l)} className="rounded-full border border-white/15 px-2.5 py-1 hover:border-[var(--key)] hover:text-[var(--key)]">
              {l == null ? "Unrated" : fmt(l)}
            </button>
          ))}
          <button
            onClick={() => {
              update((s) => ({ ...nextLadder(queueUnsure(refreshBars(s), [...sel])), step: "quick" }));
              setSel(new Set());
            }}
            className="rounded-full border border-white/15 px-2.5 py-1 hover:border-white/40"
          >
            Check against benchmarks
          </button>
          <button onClick={() => setSel(new Set())} className="ml-auto px-2 text-[var(--ink-faint)] hover:text-white">
            Clear
          </button>
        </div>
      )}

      <div className="space-y-1.5">
        {rows.map((level) => {
          const uris = members(session, level);
          if (level == null && !uris.length) return null;
          const key = String(level);
          return (
            <div
              key={key}
              onDragOver={(e) => {
                e.preventDefault();
                setOverTier(key);
              }}
              onDragLeave={() => setOverTier((t) => (t === key ? null : t))}
              onDrop={(e) => {
                e.preventDefault();
                setOverTier(null);
                const dragged = e.dataTransfer.getData("text/plain");
                move(sel.has(dragged) ? [...sel] : [dragged], level);
              }}
              className={`flex min-h-[90px] gap-3 rounded-xl border p-2 transition ${overTier === key ? "border-[var(--key)] bg-white/5" : "border-white/5 bg-white/[0.02]"}`}
            >
              <button
                onClick={() => move([...sel], level)}
                disabled={!sel.size}
                className="flex w-20 shrink-0 flex-col items-center justify-center rounded-lg bg-white/5 text-center enabled:hover:bg-[var(--key)] enabled:hover:text-black sm:w-24"
              >
                <span className="text-lg font-bold">{level == null ? "—" : fmt(level)}</span>
                <span className="text-[11px] leading-tight opacity-70">{level == null ? "unrated" : stars(level)}</span>
                <span className="mt-0.5 text-[11px] opacity-60">{uris.length}</span>
              </button>
              <div className="flex flex-1 flex-wrap content-start gap-1.5">
                {uris.map((u) => {
                  const f = byUri.get(u)!;
                  return (
                    <Poster
                      key={u}
                      film={f}
                      poster={posters[u]}
                      selected={sel.has(u)}
                      onClick={() => toggle(u)}
                      draggable
                      onDragStart={(e) => e.dataTransfer.setData("text/plain", u)}
                      badge={<Delta from={f.old} to={level} />}
                    />
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
      <div className="mt-4 flex justify-end">
        <Btn primary onClick={() => goto("review")}>
          Review & export →
        </Btn>
      </div>
    </div>
  );
}

// ================================================================ tool: head-to-head

function FineTune({ session, posters, update, undo }: { session: Session; posters: Posters; update: Update; undo: () => void }) {
  const byUri = useMemo(() => new Map(session.films.map((f) => [f.uri, f])), [session.films]);
  const [picked, setPicked] = useState<number | null>(null);
  const active = picked ?? LEVELS.find((l) => members(session, l).length) ?? LEVELS[0];
  const t = session.sort[String(active)];
  const q = question(t);

  const pick = (p: "a" | "b" | "tie") =>
    update((s) => {
      const ts = s.sort[String(active)];
      if (!question(ts)) return s;
      return { ...s, sort: { ...s.sort, [String(active)]: answer(ts, p) } };
    });

  useKeys((e) => {
    if (e.key === "ArrowLeft") pick("a");
    else if (e.key === "ArrowRight") pick("b");
    else if (e.key === "ArrowDown") {
      e.preventDefault();
      pick("tie");
    } else if (e.key === "z" && (e.ctrlKey || e.metaKey)) undo();
  });

  const order = tierOrder(session, active);
  const placed = new Set(t?.sorted ?? []);
  const best = t?.sorted[0] ? byUri.get(t.sorted[0]) : undefined;
  const worst = t?.sorted.length ? byUri.get(t.sorted[t.sorted.length - 1]) : undefined;

  return (
    <div className="grid gap-6 lg:grid-cols-[200px_1fr]">
      <aside className="order-last space-y-1 lg:order-first">
        <p className="mb-2 text-xs uppercase tracking-wider text-[var(--ink-faint)]">Rank one rating at a time</p>
        {LEVELS.map((l) => {
          const n = members(session, l).length;
          if (!n) return null;
          const ts = session.sort[String(l)];
          const done = !question(ts);
          return (
            <button
              key={l}
              onClick={() => setPicked(l)}
              className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm transition ${l === active ? "bg-white/10" : "hover:bg-white/5"}`}
            >
              <span>
                <span className="font-semibold">{fmt(l)}</span> <span className="text-[var(--ink-faint)]">{n}</span>
              </span>
              <span className={`text-xs ${done ? "text-emerald-300" : "text-[var(--ink-faint)]"}`}>{done ? "✓ ranked" : `~${questionsLeft(ts)} picks`}</span>
            </button>
          );
        })}
        <p className="pt-2 text-xs text-[var(--ink-faint)]">Optional. Ranking a rating shows exactly which films sit at its edges.</p>
      </aside>

      <section>
        {q ? (
          <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-4 sm:p-6">
            <p className="mb-4 text-center text-sm text-[var(--ink-dim)]">
              Both are rated <span className="font-semibold text-white">{fmt(active)}</span>. Which is better?
            </p>
            <div className="flex items-start justify-center gap-4 sm:gap-10">
              {[q.a, q.b].map((u, i) => (
                <div key={u} className="flex flex-col items-center gap-2">
                  <Poster film={byUri.get(u)!} poster={posters[u]} size="lg" onClick={() => pick(i === 0 ? "a" : "b")} />
                  <FilmCaption film={byUri.get(u)!} note={`was ${stars(byUri.get(u)!.old)}`} />
                </div>
              ))}
            </div>
            <div className="mt-5 flex flex-wrap justify-center gap-2">
              <Btn onClick={() => pick("tie")}>
                Can&apos;t decide <Kbd>↓</Kbd>
              </Btn>
              <Btn onClick={undo}>Undo</Btn>
            </div>
          </div>
        ) : (
          <div className="rounded-2xl border border-emerald-400/20 bg-emerald-400/5 p-5 text-center text-sm">
            <p className="font-semibold">Your {fmt(active)}★ films are ranked.</p>
          </div>
        )}

        {(best || worst) && (
          <div className="mt-4 flex flex-wrap justify-center gap-2 text-xs">
            {active < 5 && best && (
              <button onClick={() => update((s) => shiftEdge(s, active, "up"))} className="rounded-full border border-white/10 px-3 py-1 hover:border-emerald-300/60 hover:text-emerald-200">
                ▲ Move {best.name} up to {fmt(active + 0.5)}★
              </button>
            )}
            {active > 0.5 && worst && (
              <button onClick={() => update((s) => shiftEdge(s, active, "down"))} className="rounded-full border border-white/10 px-3 py-1 hover:border-rose-300/60 hover:text-rose-200">
                ▼ Move {worst.name} down to {fmt(active - 0.5)}★
              </button>
            )}
          </div>
        )}

        <h3 className="mb-2 mt-6 text-xs uppercase tracking-wider text-[var(--ink-faint)]">
          {fmt(active)}★, best first {t?.pending.length ? `(${t.pending.length} not placed yet, faded)` : ""}
        </h3>
        <div className="flex flex-wrap gap-1.5">
          {order.map((u, i) => (
            <div key={u} className="relative">
              <Poster film={byUri.get(u)!} poster={posters[u]} dim={!placed.has(u)} />
              {placed.has(u) && <span className="absolute bottom-0.5 left-0.5 rounded bg-black/75 px-1 text-[9px] font-bold">{i + 1}</span>}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

// ================================================================ 5. review & export

function Review({ session, posters }: { session: Session; posters: Posters }) {
  const byUri = useMemo(() => new Map(session.films.map((f) => [f.uri, f])), [session.films]);
  const list = useMemo(() => changes(session), [session]);
  const test = useMemo(() => testBatch(list), [list]);
  const oldCounts = LEVELS.map((l) => session.films.filter((f) => f.old === l).length);
  const newCounts = LEVELS.map((l) => members(session, l).length);
  const max = Math.max(1, ...oldCounts, ...newCounts);
  const stamp = new Date().toISOString().slice(0, 10);
  const scopeN = scoped(session).length;

  return (
    <div className="space-y-8">
      <section className="grid gap-6 md:grid-cols-[1fr_340px]">
        <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-4">
          <h2 className="mb-3 text-sm font-semibold">Your ratings, before and after</h2>
          <div className="flex h-40 items-end gap-2">
            {[...LEVELS].reverse().map((l) => {
              const i = LEVELS.indexOf(l);
              return (
                <div key={l} className="flex flex-1 flex-col items-center gap-1">
                  <div className="flex h-32 w-full items-end justify-center gap-0.5">
                    <div className="w-1/2 rounded-t bg-white/20" style={{ height: `${(oldCounts[i] / max) * 100}%` }} title={`before: ${oldCounts[i]}`} />
                    <div className="w-1/2 rounded-t bg-[var(--key)]" style={{ height: `${(newCounts[i] / max) * 100}%` }} title={`after: ${newCounts[i]}`} />
                  </div>
                  <span className="text-[10px] text-[var(--ink-faint)]">{fmt(l)}</span>
                </div>
              );
            })}
          </div>
          <p className="mt-2 text-xs text-[var(--ink-faint)]">
            <span className="mr-1 inline-block h-2 w-2 rounded-sm bg-white/20" />
            before <span className="ml-3 mr-1 inline-block h-2 w-2 rounded-sm bg-[var(--key)]" />
            after · {scopeN} of {session.films.length} films were in your filters
          </p>
        </div>

        <div className="rounded-2xl border border-[var(--key)]/30 bg-[var(--key)]/5 p-4 text-sm">
          <h2 className="font-semibold">Export to Letterboxd</h2>
          <p className="mt-1 text-[var(--ink-dim)]">
            {list.length} {list.length === 1 ? "film changes" : "films change"}. The CSV only sets film ratings: there are no watch dates in it, so your diary entries, reviews,
            likes and tags stay as they are.
          </p>
          <ol className="mt-3 list-decimal space-y-2 pl-4 text-[var(--ink-dim)]">
            <li>
              <button
                disabled={!test.length}
                onClick={() => download(`rerate-test-${stamp}.csv`, importCsv(test))}
                className="rounded-full border border-white/20 px-3 py-1 font-semibold text-white enabled:hover:border-white/50 disabled:opacity-40"
              >
                Download test batch ({test.length})
              </button>
              <div className="mt-1 text-xs">
                Import it at{" "}
                <a className="underline hover:text-white" href="https://letterboxd.com/import/" target="_blank" rel="noreferrer">
                  letterboxd.com/import
                </a>
                . Then check that {test.map((c) => c.film.name).join(", ") || "these films"} show the new ratings and their diary entries didn&apos;t change.
              </div>
            </li>
            <li>
              <button
                disabled={!list.length}
                onClick={() => download(`rerate-all-${stamp}.csv`, importCsv(list))}
                className="rounded-full bg-[var(--key)] px-3 py-1 font-semibold text-black enabled:hover:brightness-110 disabled:opacity-40"
              >
                Download full import ({list.length})
              </button>
              <div className="mt-1 text-xs">Import it the same way once the test looks right.</div>
            </li>
          </ol>
          <p className="mt-3 text-xs text-[var(--ink-faint)]">Diary entries keep the rating you gave on the day. Only each film&apos;s main rating changes.</p>
        </div>
      </section>

      <section>
        <h2 className="mb-2 text-sm font-semibold">Every film at its new rating</h2>
        <div className="space-y-1.5">
          {LEVELS.map((l) => {
            const uris = members(session, l);
            if (!uris.length) return null;
            return (
              <div key={l} className="flex gap-3 rounded-xl border border-white/5 bg-white/[0.02] p-2">
                <div className="flex w-20 shrink-0 flex-col items-center justify-center rounded-lg bg-white/5 sm:w-24">
                  <span className="text-lg font-bold">{fmt(l)}</span>
                  <span className="text-[11px] opacity-70">{stars(l)}</span>
                  <span className="text-[11px] opacity-60">{uris.length}</span>
                </div>
                <div className="flex flex-1 flex-wrap content-start gap-1.5">
                  {uris.map((u) => {
                    const f = byUri.get(u)!;
                    return <Poster key={u} film={f} poster={posters[u]} badge={<Delta from={f.old} to={l} />} />;
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {list.length > 0 && (
        <section>
          <h2 className="mb-2 text-sm font-semibold">Changes ({list.length})</h2>
          <ChangeTable list={list} />
        </section>
      )}
    </div>
  );
}

function ChangeTable({ list }: { list: Change[] }) {
  const sorted = [...list].sort((a, b) => b.to - a.to || a.film.name.localeCompare(b.film.name));
  return (
    <div className="overflow-x-auto rounded-xl border border-white/10">
      <table className="w-full text-sm">
        <thead className="bg-white/5 text-left text-xs text-[var(--ink-faint)]">
          <tr>
            <th className="px-3 py-2 font-medium">Film</th>
            <th className="px-3 py-2 font-medium">Before</th>
            <th className="px-3 py-2 font-medium">After</th>
            <th className="px-3 py-2 font-medium">Diary entries</th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((c) => (
            <tr key={c.film.uri} className="border-t border-white/5">
              <td className="px-3 py-1.5">
                <a href={c.film.uri} target="_blank" rel="noreferrer" className="hover:underline">
                  {c.film.name}
                </a>{" "}
                <span className="text-[var(--ink-faint)]">{c.film.year ?? ""}</span>
              </td>
              <td className="px-3 py-1.5 text-[var(--ink-dim)]">{stars(c.from)}</td>
              <td className={`px-3 py-1.5 font-semibold ${c.from == null || c.to > c.from ? "text-emerald-300" : "text-rose-300"}`}>{stars(c.to)}</td>
              <td className="px-3 py-1.5 text-[var(--ink-faint)]">{c.film.diary ? `${c.film.diary} (unchanged)` : "–"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
