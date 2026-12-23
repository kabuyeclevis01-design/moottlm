"use client";

import { useEffect, useState } from "react";
import { listSessions, type SavedSession } from "@/lib/history";
import { SCORE_LABELS, averageScore, type Scores } from "@/lib/coach/types";

export function LocalProgress() {
  const [sessions, setSessions] = useState<SavedSession[]>([]);
  useEffect(() => {
    const id = window.setTimeout(() => setSessions(listSessions().filter((session) => !session.watching).reverse()), 0);
    return () => window.clearTimeout(id);
  }, []);
  if (!sessions.length) return null;
  const reviewed = sessions.filter((session) => session.debrief);
  const recent = reviewed.slice(-5);
  if (!recent.length) return (
    <section className="mt-10 rounded-xl border border-stone-800 bg-stone-900/40 p-4 sm:mt-14 sm:p-6">
      <h2 className="text-lg font-semibold">Institutional dashboard demonstration</h2>
      <p className="mt-2 text-sm text-stone-400">{sessions.length} practice sessions on this device. Review a completed session to see performance trends.</p>
    </section>
  );
  const first = recent[0].debrief!;
  const last = recent[recent.length - 1].debrief!;
  const metrics = (Object.keys(SCORE_LABELS) as (keyof Scores)[]).filter((key) => Number.isFinite(last.overall[key]));

  return (
    <section className="mt-10 rounded-xl border border-stone-800 bg-stone-900/40 p-4 sm:mt-14 sm:p-6">
      <h2 className="text-lg font-semibold">Institutional dashboard demonstration</h2>
      <p className="mt-1 text-xs text-stone-500">This browser only · {sessions.length} practice sessions · {reviewed.length} reviewed · {sessions.reduce((sum, session) => sum + session.transcript.filter((turn) => turn.speaker === "counsel").length, 0)} student submissions</p>
      <div className="mt-5 grid gap-3 sm:grid-cols-2">
        <div className="rounded-lg bg-stone-950/70 p-4">
          <p className="text-xs text-stone-400">Latest overall score</p>
          <p className="mt-1 text-3xl font-semibold text-amber-400">{averageScore(last.overall)}<span className="text-sm text-stone-500">/100</span></p>
        </div>
        <div className="rounded-lg bg-stone-950/70 p-4">
          <p className="text-xs text-stone-400">Change across last {recent.length} reviews</p>
          <p className="mt-1 text-3xl font-semibold text-stone-100">{averageScore(last.overall) - averageScore(first.overall) >= 0 ? "+" : ""}{averageScore(last.overall) - averageScore(first.overall)}</p>
        </div>
      </div>
      <div className="mt-5 space-y-3">
        {metrics.map((key) => {
          const score = last.overall[key];
          const previous = Number.isFinite(first.overall[key]) ? first.overall[key] : undefined;
          return <div key={key}>
            <div className="mb-1 flex justify-between text-xs"><span>{SCORE_LABELS[key]}</span><span>{score}/100{previous !== undefined && recent.length > 1 ? ` (${score - previous >= 0 ? "+" : ""}${score - previous})` : ""}</span></div>
            <div className="h-2 overflow-hidden rounded-full bg-stone-800"><div className="h-full rounded-full bg-amber-500" style={{ width: `${score}%` }} /></div>
          </div>;
        })}
      </div>
      <p className="mt-4 text-xs text-stone-500">Scores are AI estimates, not lecturer grades. The dashboard reads this device only.</p>
    </section>
  );
}
