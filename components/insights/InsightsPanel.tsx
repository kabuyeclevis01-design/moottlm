"use client";

import { useEffect, useRef, useState } from "react";
import { useSession, type Speaker } from "@/lib/store";
import { UploadPanel } from "@/components/courtroom/UploadPanel";
import { opposingRole, proceedingFor, type MootProblem } from "@/lib/moot";
import { authorityWeight } from "@/lib/kb/precedent";

/**
 * A request can hang — a phone suspends a fetch when the page is backgrounded
 * and iOS does not always settle the promise on return. This hint appears only
 * after a wait long enough that silence would look like a broken screen, and
 * it mounts and unmounts with the loading state, so its timer resets cleanly.
 */
function SlowBriefHint({ onRetry }: { onRetry: () => void }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 8_000);
    return () => clearTimeout(t);
  }, []);
  if (!slow) return null;
  return (
    <>
      <p className="mt-1 text-xs text-stone-600">
        This is taking longer than usual. The connection may have dropped.
      </p>
      <button
        onClick={onRetry}
        className="mt-2 rounded border border-stone-700 px-2.5 py-1 text-xs text-stone-300 hover:border-amber-600/60 hover:text-amber-300"
      >
        Draw up the brief again
      </button>
    </>
  );
}

const SPEAKER_STYLE: Record<Speaker, { label: string; className: string }> = {
  judge: { label: "The Court: ", className: "text-amber-400" },
  counsel: { label: "Counsel: ", className: "text-sky-400" },
  opposing: { label: "Opposing counsel: ", className: "text-rose-400" },
};

function CardHeading({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="text-xs font-semibold uppercase tracking-wider text-amber-500">{children}</h3>
  );
}

export function MatterDetails({
  problem,
  watching = false,
  showInspiration = false,
}: {
  problem: MootProblem;
  watching?: boolean;
  showInspiration?: boolean;
}) {
  const { forum, stage, roles } = proceedingFor(problem);
  const reference = problem.reference;
  return (
    <div className="my-2 space-y-1 text-xs text-stone-400">
      <p>{forum} · {stage}</p>
      <p className="text-amber-400">{watching ? `${roles[0]} and ${roles[1]}` : `You appear for the ${problem.side}`}</p>
      {reference && (reference.kind === "uploaded" || showInspiration) && (
        <p>
          {reference.kind === "inspired" ? "Inspired by " : "Uploaded judgment "}
          {reference.url ? (
            <a href={reference.url} target="_blank" rel="noreferrer" className="underline underline-offset-2">
              {reference.title}{reference.citation ? `, ${reference.citation}` : ""}
            </a>
          ) : <span>{reference.title}{reference.citation ? `, ${reference.citation}` : ""}</span>}
        </p>
      )}
    </div>
  );
}

function BriefCard({ className = "", watching = false }: { className?: string; watching?: boolean }) {
  const problem = useSession((s) => s.problem);
  const problemError = useSession((s) => s.problemError);
  const problemErrorReason = useSession((s) => s.problemErrorReason);
  const retryProblem = useSession((s) => s.retryProblem);
  return (
    <div
      className={`flex min-h-0 flex-col rounded-lg border border-stone-800 bg-stone-900/60 p-3 ${className}`}
    >
      <CardHeading>The matter before the court</CardHeading>
      {problem ? (
        <>
          <p className="mt-1 text-sm font-medium">{problem.title}</p>
          <div className="mt-1 min-h-0 flex-1 overflow-y-auto pr-1">
            <MatterDetails problem={problem} watching={watching} />
            <p className="text-xs leading-relaxed text-stone-400">{problem.facts}</p>
            {problem.issues?.length > 0 && (
              <ul className="mt-2 list-disc space-y-1 pl-4 text-xs text-stone-500">
                {problem.issues.map((issue, i) => (
                  <li key={i}>{issue}</li>
                ))}
              </ul>
            )}
          </div>
        </>
      ) : problemError ? (
        <div className="mt-1">
          <p className="text-xs text-amber-400/90">
            {problemErrorReason || "The brief could not be drawn up."}
          </p>
          <button
            onClick={retryProblem}
            className="mt-2 rounded border border-stone-700 px-2.5 py-1 text-xs text-stone-300 hover:border-amber-600/60 hover:text-amber-300"
          >
            Draw up the brief again
          </button>
        </div>
      ) : (
        <div className="mt-1">
          <p className="text-xs text-stone-500">The court is settling the brief…</p>
          <SlowBriefHint onRetry={retryProblem} />
        </div>
      )}
    </div>
  );
}

/**
 * The brief as a collapsible strip for narrow screens — the watched moot's
 * centre column has no rails below xl, and the viewer still needs to see what
 * is being argued. Phones get a proper Brief tab; this strip covers the small
 * desktop window between lg and xl.
 */
export function MatterOverlay({ watching = false }: { watching?: boolean }) {
  const problem = useSession((s) => s.problem);
  const problemError = useSession((s) => s.problemError);
  const problemErrorReason = useSession((s) => s.problemErrorReason);
  const retryProblem = useSession((s) => s.retryProblem);
  return (
    <details className="group hidden border-b border-stone-800 bg-[#12100d]/95 backdrop-blur lg:block xl:hidden">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-2.5 text-sm hover:bg-stone-900/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-500">
        <span className="text-base leading-none">⚖️</span>
        <span className="min-w-0 flex-1">
          <span className="block text-[10px] font-semibold uppercase tracking-wider text-amber-500">
            The matter before the court
          </span>
          <span className="block truncate text-stone-200">
            {problem?.title ?? (problemError ? "Could not be drawn up" : "Settling the brief…")}
          </span>
        </span>
        <span className="shrink-0 text-xs text-stone-400 group-open:hidden">Read ▾</span>
        <span className="hidden shrink-0 text-xs text-stone-400 group-open:inline">Close ▴</span>
      </summary>
      <div className="max-h-[45vh] overflow-y-auto px-4 pb-4 pt-1">
        {problem ? (
          <>
            <MatterDetails problem={problem} watching={watching} />
            <p className="text-xs leading-relaxed text-stone-400">{problem.facts}</p>
            {problem.issues?.length > 0 && (
              <ul className="mt-2 list-disc space-y-1 pl-4 text-xs text-stone-500">
                {problem.issues.map((issue, i) => (
                  <li key={i}>{issue}</li>
                ))}
              </ul>
            )}
          </>
        ) : problemError ? (
          <div>
            <p className="text-xs text-amber-400/90">
              {problemErrorReason || "The brief could not be drawn up."}
            </p>
            <button
              onClick={retryProblem}
              className="mt-2 rounded border border-stone-700 px-2.5 py-1 text-xs text-stone-300 hover:border-amber-600/60 hover:text-amber-300"
            >
              Draw up the brief again
            </button>
          </div>
        ) : (
          <div>
            <p className="text-xs text-stone-500">The court is settling the brief…</p>
            <SlowBriefHint onRetry={retryProblem} />
          </div>
        )}
      </div>
    </details>
  );
}

function AuthoritiesCard({ className = "" }: { className?: string }) {
  const authorities = useSession((s) => s.authorities);
  const problem = useSession((s) => s.problem);
  return (
    <div
      className={`flex min-h-0 flex-col rounded-lg border border-stone-800 bg-stone-900/60 p-3 ${className}`}
    >
      <CardHeading>Authorities</CardHeading>
      <p className="mt-1 text-[11px] text-stone-600">
        The bundle before the court. Click a citation to read the authority itself.
      </p>
      <div className="mt-2 min-h-0 flex-1 space-y-1 overflow-y-auto pr-1">
        {authorities.length === 0 && (
          <p className="text-xs text-stone-500">
            Authorities relied on by either side will appear here.
          </p>
        )}
        {[...authorities].sort((a, b) => Number(Boolean(b.cited)) - Number(Boolean(a.cited))).map((a) => (
          <details
            key={a.id}
            className="group rounded border border-transparent open:border-stone-800 open:bg-stone-950/40"
          >
            <summary
              className={`cursor-pointer list-none rounded px-1.5 py-1 text-xs hover:bg-stone-800/60 ${
                a.verified === false ? "text-amber-300" : "text-sky-300"
              }`}
            >
              <span className="mr-1 text-stone-600 group-open:hidden">▸</span>
              <span className="mr-1 hidden text-stone-600 group-open:inline">▾</span>
              {a.ref}
              <span className="ml-1.5 rounded-full border border-stone-700 px-1.5 py-px text-[9px] text-stone-400">{authorityWeight(a, problem ?? undefined)}</span>
              {a.cited && (
                <span className="ml-1.5 rounded-full border border-sky-700/60 px-1.5 py-px text-[9px] text-sky-300">
                  cited
                </span>
              )}
              {a.verified === false && (
                <span className="ml-1.5 rounded-full border border-amber-700/60 px-1.5 py-px text-[9px] text-amber-500">
                  unconfirmed
                </span>
              )}
            </summary>
            <div
              className={`px-1.5 pb-2 pt-1 ${
                a.verified === false ? "border-l-2 border-amber-800/60" : ""
              }`}
            >
              {a.verified === false && (
                <p className="mb-1.5 text-[10px] leading-relaxed text-amber-500/90">
                  The court&apos;s record does not confirm this authority — verify it before
                  citing it.
                </p>
              )}
              <p className="whitespace-pre-wrap text-xs leading-relaxed text-stone-300">
                {a.text}
              </p>
              {a.url && (
                <a
                  href={a.url}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-1.5 inline-block text-[11px] text-amber-500 hover:underline"
                >
                  Read the full source ↗
                </a>
              )}
            </div>
          </details>
        ))}
      </div>
    </div>
  );
}

/**
 * Opposing counsel's latest submission, kept on screen so counsel can read it
 * while composing a rebuttal — the reason this side is written, not spoken.
 */
function OpposingCard({ className = "" }: { className?: string }) {
  const transcript = useSession((s) => s.transcript);
  const pending = useSession((s) => s.opposingPending);
  const problem = useSession((s) => s.problem);
  const latest = [...transcript].reverse().find((t) => t.speaker === "opposing");
  const side = opposingRole(problem);

  if (!latest && !pending) return null;

  return (
    <div
      className={`flex min-h-0 flex-col rounded-lg border border-rose-900/40 bg-rose-950/15 p-3 ${className}`}
    >
      <h3 className="text-xs font-semibold uppercase tracking-wider text-rose-400">
        Counsel for the {side}
      </h3>
      {pending && !latest ? (
        <p className="mt-1.5 text-xs text-stone-500">Rising to reply…</p>
      ) : (
        <div className="mt-1.5 min-h-0 flex-1 overflow-y-auto pr-1">
          <p className="text-sm leading-relaxed text-stone-200">{latest?.text}</p>
          {pending && (
            <p className="mt-2 text-xs text-stone-500">Rising to reply again…</p>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Left rail: the material counsel argues FROM — the brief and the authorities.
 *
 * Deliberately no coaching. A supplied script read aloud teaches nothing, so
 * "what to say", the delivery tips and the running scores all moved to the
 * post-session review, where counsel's actual words can be compared against
 * what could have been said. What remains is what a real bench would let you
 * have on the lectern: your brief and your bundle.
 */
export function BriefPanel({
  sessionId,
  sectorId,
  showUploads = true,
  showOpposing = true,
}: {
  sessionId: string;
  sectorId: string;
  /** The watched moot hides the upload panel — the viewer argues nothing. */
  showUploads?: boolean;
  /** The simulation has nowhere to address opposing counsel's words; the card
   *  only took up rail space there. The live courtroom still shows it. */
  showOpposing?: boolean;
}) {
  const hasOpposing = useSession(
    (s) => s.opposingPending || s.transcript.some((t) => t.speaker === "opposing")
  );
  return (
    <aside className="flex h-full w-full flex-col gap-4 overflow-y-auto border-r border-stone-800 bg-[#12100d] p-4 text-stone-200">
      <BriefCard className="max-h-64 flex-[3] shrink-0" watching={!showOpposing} />
      {showOpposing && hasOpposing && (
        <OpposingCard className="max-h-56 flex-[2] shrink-0" />
      )}
      <AuthoritiesCard className="min-h-40 flex-[4]" />
      {showUploads && <UploadPanel sessionId={sessionId} sectorId={sectorId} />}
    </aside>
  );
}

/** The record itself, usable on its own in the phone layout. */
export function TranscriptCard({ className = "" }: { className?: string }) {
  const { transcript, lastLatencyMs, problem } = useSession();
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [transcript.length]);

  return (
    <div
      className={`flex min-h-0 flex-col rounded-lg border border-stone-800 bg-stone-900/60 p-3 ${className}`}
    >
      <CardHeading>Transcript</CardHeading>
      <div ref={scrollRef} className="mt-2 min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
        {transcript.length === 0 && (
          <p className="text-xs text-stone-500">
            The record is empty. Address the court to begin.
          </p>
        )}
        {transcript.map((t, i) => (
          <div key={i} className="text-sm">
            <span className={`font-semibold ${SPEAKER_STYLE[t.speaker].className}`}>
              {problem && t.speaker !== "judge"
                ? `Counsel for the ${t.speaker === "counsel" ? problem.side : opposingRole(problem)}: `
                : SPEAKER_STYLE[t.speaker].label}
            </span>
            <span className="text-stone-300">{t.text}</span>
          </div>
        ))}
      </div>
      {lastLatencyMs !== null && (
        <p className="mt-2 text-right text-[10px] text-stone-600">
          bench latency {Math.round(lastLatencyMs)}ms
        </p>
      )}
    </div>
  );
}

/**
 * The phone's Record tab: the authorities used in argument above the running
 * transcript. Both scroll inside the height the tab bar leaves, so the record
 * stays put while the sitting continues.
 */
export function RecordPanel({ className = "" }: { className?: string }) {
  return (
    <div
      className={`flex h-full min-h-0 flex-col gap-3 bg-[#12100d] p-3 text-stone-200 sm:gap-4 sm:p-4 ${className}`}
    >
      <AuthoritiesCard className="max-h-52 shrink-0 sm:max-h-64" />
      <TranscriptCard className="min-h-0 flex-1" />
    </div>
  );
}

/** Right rail: the record. */
export function InsightsPanel({ showOpposing = true }: { showOpposing?: boolean }) {
  return (
    <aside className="flex h-full w-full flex-col gap-4 overflow-hidden border-l border-stone-800 bg-[#12100d] p-4 text-stone-200">
      {/* Below xl the left rail is hidden, so the brief and bundle live here. */}
      <BriefCard className="max-h-56 shrink-0 xl:hidden" />
      {showOpposing && <OpposingCard className="max-h-56 shrink-0 xl:hidden" />}
      <AuthoritiesCard className="max-h-64 shrink-0 xl:hidden" />

      <TranscriptCard className="min-h-0 flex-1" />
    </aside>
  );
}
