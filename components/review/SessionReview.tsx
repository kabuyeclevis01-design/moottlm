"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { getSession, saveDebrief, type SavedSession } from "@/lib/history";
import { averageScore, SCORE_LABELS, type Debrief, type Scores } from "@/lib/coach/types";
import { getSessionSector } from "@/lib/sectors";
import { MatterDetails } from "@/components/insights/InsightsPanel";
import { SiteDisclaimer } from "@/components/SiteDisclaimer";
import { ScoreBar } from "./ScoreBar";

type Phase = "loading" | "missing" | "building" | "ready" | "failed";

export function SessionReview({ sessionId }: { sessionId: string }) {
  const [session, setSession] = useState<SavedSession | null>(null);
  const [debrief, setDebrief] = useState<Debrief | null>(null);
  const [phase, setPhase] = useState<Phase>("loading");
  const [error, setError] = useState("");

  const build = useCallback(
    async (s: SavedSession) => {
      setPhase("building");
      setError("");
      try {
        const res = await fetch("/api/debrief", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sectorId: s.sectorId,
            problem: s.problem ?? undefined,
            transcript: s.transcript,
          }),
        });
        const data = await res.json();
        if (!res.ok || !data.debrief) throw new Error(data.error ?? "Review failed");
        setDebrief(data.debrief);
        saveDebrief(s.id, data.debrief);
        setPhase("ready");
      } catch (err) {
        setError(err instanceof Error ? err.message : "Review failed");
        setPhase("failed");
      }
    },
    []
  );

  useEffect(() => {
    const s = getSession(sessionId);
    if (!s) {
      setPhase("missing");
      return;
    }
    setSession(s);
    if (s.debrief) {
      setDebrief(s.debrief);
      setPhase("ready");
    } else if (s.transcript.some((t) => t.speaker === "counsel")) {
      void build(s);
    } else {
      setPhase("missing");
    }
  }, [sessionId, build]);

  const sector = session ? getSessionSector(session.sectorId) : undefined;
  const ranked = debrief
    ? (Object.keys(SCORE_LABELS) as (keyof Scores)[]).filter((key) => Number.isFinite(debrief.overall[key])).sort((a, b) => debrief.overall[b] - debrief.overall[a])
    : [];

  if (phase === "loading") {
    return <Shell>{null}</Shell>;
  }

  if (phase === "missing") {
    return (
      <Shell>
        <h1 className="mt-4 text-2xl font-semibold sm:text-3xl">Nothing on the record</h1>
        <p className="mt-2 text-stone-400">
          This session has no submissions to review — or it was argued on another device.
          Sessions are stored in this browser only.
        </p>
        <Link
          href="/dashboard"
          className="mt-8 inline-block w-full rounded-lg bg-amber-500 px-5 py-3 text-center text-sm font-medium text-stone-950 hover:bg-amber-400 sm:w-auto"
        >
          Back to Chambers
        </Link>
      </Shell>
    );
  }

  return (
    <Shell>
      <div className="mt-4 flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-sm text-stone-500">
            <span>{sector?.emoji} {sector?.name} · {session?.transcript.length ?? 0} exchanges</span>
            <span
              className={`rounded-full px-2 py-0.5 text-xs font-medium border ${
                session?.difficulty === "easy"
                  ? "border-emerald-700/60 bg-emerald-950/40 text-emerald-300"
                  : session?.difficulty === "supreme"
                  ? "border-rose-700/60 bg-rose-950/40 text-rose-300"
                  : "border-amber-700/60 bg-amber-950/40 text-amber-300"
              }`}
            >
              {session?.difficulty === "easy"
                ? "🟢 Easy"
                : session?.difficulty === "supreme"
                ? "🔥 Supreme"
                : "🟡 Moderate"}
            </span>
          </div>
          <h1 className="mt-1 text-2xl font-semibold sm:text-3xl">
            {session?.problemTitle ?? "Session review"}
          </h1>
          {session?.problem && <MatterDetails problem={session.problem} watching={session.watching} showInspiration />}
        </div>
        {debrief && (
          <div className="text-right">
            <div className="text-3xl font-semibold tabular-nums text-amber-400 sm:text-4xl">
              {averageScore(debrief.overall)}
            </div>
            <p className="text-xs text-stone-500">overall</p>
          </div>
        )}
      </div>

      {phase === "building" && (
        <div className="mt-10 rounded-lg border border-stone-800 bg-stone-900/40 p-6">
          <p className="text-sm text-stone-300">The court is considering your performance…</p>
          <p className="mt-1 text-xs text-stone-500">
            Each submission is being reviewed against only what you knew at the time.
          </p>
        </div>
      )}

      {phase === "failed" && (
        <div className="mt-10 rounded-lg border border-red-900/50 bg-red-950/20 p-6">
          <p className="text-sm text-red-200">{error}</p>
          <button
            onClick={() => session && build(session)}
            className="mt-3 rounded-md border border-stone-700 px-3 py-1.5 text-sm hover:border-stone-500"
          >
            Try again
          </button>
        </div>
      )}

      {debrief && (
        <>
          {debrief.verdict && (
            <div
              className={`mt-8 rounded-lg border p-4 sm:mt-10 sm:p-6 ${
                session?.problem?.side === debrief.verdict.winner
                  ? "border-emerald-900/50 bg-emerald-950/20"
                  : "border-rose-900/50 bg-rose-950/20"
              }`}
            >
              <div className="flex items-start gap-4">
                <span className="text-4xl mt-1">
                  {session?.problem?.side === debrief.verdict.winner ? "🏆" : "⚖️"}
                </span>
                <div>
                  <h2
                    className={`text-lg font-bold uppercase tracking-wider ${
                      session?.problem?.side === debrief.verdict.winner
                        ? "text-emerald-400"
                        : "text-rose-400"
                    }`}
                  >
                    {session?.watching ? `The ${debrief.verdict.winner} prevailed` : session?.problem?.side === debrief.verdict.winner ? "You Won" : "You Lost"} — {debrief.verdict.outcome}
                  </h2>
                  <p className="mt-2 text-sm leading-relaxed text-stone-300">
                    {debrief.verdict.reason}
                  </p>
                </div>
              </div>
            </div>
          )}

          <section className={`grid gap-4 sm:grid-cols-2 sm:gap-6 ${debrief.verdict ? "mt-4 sm:mt-6" : "mt-8 sm:mt-10"}`}>
            <div className="rounded-lg border border-stone-800 bg-stone-900/40 p-4 sm:p-5">
              <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-amber-500">
                Overall
              </h2>
              <div className="space-y-3">
                {(Object.keys(SCORE_LABELS) as (keyof Scores)[]).map((k) => (
                  <ScoreBar key={k} label={SCORE_LABELS[k]} value={debrief.overall[k]} />
                ))}
              </div>
            </div>
            <div className="rounded-lg border border-amber-900/40 bg-amber-950/20 p-4 sm:p-5">
              <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-amber-500">
                How the argument ran
              </h2>
              <p className="text-sm leading-relaxed text-stone-200">{debrief.arc}</p>
            </div>
          </section>

          <section className="mt-6 rounded-lg border border-amber-900/40 bg-stone-900/50 p-4 sm:p-6">
            <h2 className="text-lg font-semibold text-amber-400">General conclusion</h2>
            <p className="mt-2 text-sm leading-relaxed text-stone-200">
              {debrief.conclusion || debrief.arc || "Review the exchange notes below and practise the weakest element first."}
            </p>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <p className="rounded-lg bg-emerald-950/30 p-3 text-sm text-emerald-200">
                <span className="block text-xs uppercase tracking-wide text-emerald-400">Strongest element</span>
                {ranked[0] ? `${SCORE_LABELS[ranked[0]]}: ${debrief.overall[ranked[0]]}/100` : "No score yet"}
              </p>
              <p className="rounded-lg bg-rose-950/30 p-3 text-sm text-rose-200">
                <span className="block text-xs uppercase tracking-wide text-rose-400">Weakest element</span>
                {ranked.length ? `${SCORE_LABELS[ranked[ranked.length - 1]]}: ${debrief.overall[ranked[ranked.length - 1]]}/100` : "No score yet"}
              </p>
            </div>
          </section>

          <section className="mt-6 rounded-lg border border-stone-800 bg-stone-900/40 p-4 sm:p-6">
            <h2 className="text-lg font-semibold">Speech and delivery</h2>
            {debrief.delivery?.length ? (
              <ul className="mt-3 space-y-3">
                {debrief.delivery.map((item, index) => (
                  <li key={index} className="text-sm leading-relaxed text-stone-300">
                    <strong className="text-stone-100">{item.issue}:</strong> {item.evidence}. {item.advice}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-sm text-stone-300">No repeated words or filler words were visible in the transcript.</p>
            )}
            <p className="mt-3 text-xs leading-relaxed text-stone-500">
              This checks the written transcript. It cannot verify slurring, pronunciation, pace, or an audible stutter without a recording; a repeated word may also be a transcription error.
            </p>
          </section>

          <h2 className="mb-2 mt-10 text-xl font-semibold sm:mt-14">Exchange by exchange</h2>
          <p className="mb-6 text-sm text-stone-500">
            What you said, beside what could have been said at that same moment.
          </p>

          <div className="space-y-6">
            {debrief.exchanges.map((ex, n) => (
              <article
                key={ex.turnIndex}
                className="rounded-xl border border-stone-800 bg-stone-900/30 p-4 sm:p-5"
              >
                <div className="mb-4 flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wider text-stone-500">
                    Submission {n + 1}{ex.elapsedMs !== undefined ? ` · ${Math.floor(ex.elapsedMs / 60000)}:${String(Math.floor(ex.elapsedMs / 1000) % 60).padStart(2, "0")}` : ""}
                  </span>
                  <span className="rounded-full border border-stone-700 px-2.5 py-0.5 text-xs tabular-nums text-stone-400">
                    {averageScore(ex.scores)}
                  </span>
                </div>
                <a href={`#record-${ex.turnIndex}`} className="mb-3 inline-block text-xs text-amber-400 underline underline-offset-2">View this moment in the record</a>

                {ex.inResponseTo && (
                  <div className="mb-4 border-l-2 border-amber-800/60 pl-3">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-amber-600">
                      The Court asked
                    </p>
                    <p className="mt-1 text-sm italic leading-relaxed text-stone-400">
                      {ex.inResponseTo}
                    </p>
                  </div>
                )}

                <div className="grid gap-4 md:grid-cols-2">
                  <div className="rounded-lg border border-sky-900/40 bg-sky-950/10 p-3">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-sky-400">
                      What you said
                    </p>
                    <p className="mt-1.5 text-sm leading-relaxed text-stone-300">{ex.said}</p>
                  </div>
                  <div className="rounded-lg border border-emerald-900/40 bg-emerald-950/10 p-3">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-emerald-400">
                      What could have been said
                    </p>
                    <p className="mt-1.5 text-sm leading-relaxed text-stone-200">
                      {ex.couldHaveSaid}
                    </p>
                  </div>
                </div>

                {ex.why && (
                  <p className="mt-4 text-sm leading-relaxed text-stone-400">
                    <span className="font-medium text-amber-400">Why: </span>
                    {ex.why}
                  </p>
                )}

                <div className="mt-4 grid grid-cols-2 gap-x-6 gap-y-2 sm:grid-cols-4">
                  {(Object.keys(SCORE_LABELS) as (keyof Scores)[]).filter((key) => Number.isFinite(ex.scores[key])).map((k) => (
                    <ScoreBar key={k} label={SCORE_LABELS[k]} value={ex.scores[k]} compact />
                  ))}
                </div>
              </article>
            ))}
          </div>

          <section className="mt-10" aria-label="Session transcript">
            <h2 className="mb-4 text-xl font-semibold">Session record</h2>
            <div className="space-y-3">
              {session?.transcript.map((turn, index) => (
                <article id={`record-${index}`} key={index} className="scroll-mt-6 rounded-lg border border-stone-800 bg-stone-900/30 p-3 text-sm target:border-amber-500">
                  <p className="mb-1 text-xs font-semibold uppercase text-amber-500">{turn.speaker === "counsel" ? "Your submission" : turn.speaker === "judge" ? "The court" : "Opposing counsel"}{Number.isFinite(turn.at) ? ` · ${Math.floor(Math.max(0, turn.at - session.startedAt) / 60000)}:${String(Math.floor(Math.max(0, turn.at - session.startedAt) / 1000) % 60).padStart(2, "0")}` : ""}</p>
                  <p className="leading-relaxed text-stone-300">{turn.text}</p>
                </article>
              ))}
            </div>
          </section>

          <div className="mt-10 flex flex-col gap-3 sm:mt-12 sm:flex-row sm:flex-wrap">
            <Link
              href={`/session/new?sector=${session?.sectorId ?? "constitutional"}`}
              className="rounded-lg bg-amber-500 px-5 py-3.5 text-center text-sm font-medium text-stone-950 hover:bg-amber-400 sm:py-3"
            >
              Argue it again
            </Link>
            <Link
              href={`/study?sector=${session?.sectorId ?? ""}`}
              className="rounded-lg border border-stone-700 px-5 py-3.5 text-center text-sm hover:border-stone-500 sm:py-3"
            >
              Study this area
            </Link>
            <button
              onClick={() => session && build(session)}
              className="rounded-lg border border-stone-800 px-5 py-3.5 text-center text-sm text-stone-400 hover:border-stone-600 sm:py-3"
            >
              Re-run the review
            </button>
          </div>
        </>
      )}
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="flex-1 bg-[#0d0b09] px-4 pb-16 pt-8 text-stone-100 sm:px-6 sm:py-16">
      <div className="mx-auto max-w-4xl">
        <Link href="/dashboard" className="text-sm text-stone-500 hover:text-stone-300">
          ← Chambers
        </Link>
        {children}
        <SiteDisclaimer className="mt-12" />
      </div>
    </main>
  );
}
