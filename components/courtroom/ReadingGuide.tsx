"use client";

import type { ReactNode } from "react";
import { useSpokenWord } from "@/lib/voice/reading-guide";

export function ReadingGuide({ children }: { children: ReactNode }) {
  const cursor = useSpokenWord((state) => state.cursor);
  if (!cursor) return <>{children}</>;
  // A short, stable group keeps the spoken word visible even on a phone.
  const start = Math.floor(cursor.index / 12) * 12;
  return <span className="leading-relaxed">{cursor.words.slice(start, start + 12).map((word, i) =>
    <span key={i}>{i > 0 && " "}{start + i === cursor.index
      ? <mark className="rounded bg-amber-200 px-0.5 text-stone-950 shadow-[0_0_8px_2px_#fbbf2480]">{word}</mark>
      : word}</span>
  )}</span>;
}
