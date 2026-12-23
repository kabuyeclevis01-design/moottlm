"use client";

import { useState } from "react";
import Link from "next/link";
import { DIFFICULTIES } from "@/lib/difficulty";
import type { SessionDifficulty } from "@/lib/llm/judge";

export function SimulationEntry({ sectorId }: { sectorId?: string }) {
  const [difficulty, setDifficulty] = useState<SessionDifficulty>("moderate");
  return (
    <div className="rounded-lg border border-stone-800 bg-stone-900/60 p-4">
      <h2 className="font-medium">🎭 Watch a moot</h2>
      <p className="mt-1 text-sm leading-relaxed text-stone-400">
        The bench and both advocates argue a problem end to end while you listen. Choose how demanding the case and questions will be.
      </p>
      <fieldset className="mt-4">
        <legend className="text-xs font-medium uppercase tracking-wider text-stone-500">Simulation difficulty</legend>
        <div className="mt-2 grid grid-cols-3 gap-1 rounded-lg border border-stone-800 bg-stone-950/60 p-1">
          {DIFFICULTIES.map((option) => (
            <button key={option.id} type="button" aria-pressed={difficulty === option.id}
              title={option.description} onClick={() => setDifficulty(option.id)}
              className={`rounded-md px-2 py-2 text-xs font-medium transition ${difficulty === option.id ? "bg-amber-950/80 text-amber-300" : "text-stone-400 hover:text-stone-200"}`}>
              {option.icon} {option.label}
            </button>
          ))}
        </div>
        <p className="mt-2 text-xs text-stone-400">{DIFFICULTIES.find((option) => option.id === difficulty)?.description}</p>
      </fieldset>
      <Link href={`/session/new?mode=simulate&difficulty=${difficulty}${sectorId ? `&sector=${encodeURIComponent(sectorId)}` : ""}`}
        className="mt-4 inline-block rounded-md bg-sky-700 px-4 py-2 text-sm font-medium text-white hover:bg-sky-600">
        Start simulation ↗
      </Link>
    </div>
  );
}
