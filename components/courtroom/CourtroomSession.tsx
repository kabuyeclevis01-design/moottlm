"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import { JudgeAvatar, type JudgeAvatarHandle } from "./JudgeAvatar";
import { BriefPanel, InsightsPanel, RecordPanel } from "@/components/insights/InsightsPanel";
import { MobileSessionNav, type MobileSessionTab } from "./MobileSessionNav";
import { useSession } from "@/lib/store";
import { createRecognizer, sttSupported } from "@/lib/voice/stt";
import { readJudgeStream, sentences, stripSentinel } from "@/lib/llm/stream-client";
import { HEAR_OPPOSING } from "@/lib/llm/judge";
import { detectCaseMentions } from "@/lib/kb/case-mentions";
import { CaseConfirmBar } from "./CaseConfirmBar";
import { getSector } from "@/lib/sectors";
import { previousMoot, saveSession } from "@/lib/history";
import { ReadingGuide } from "./ReadingGuide";
import { speakAloud, unlockAudio, abortAllSpeech } from "@/lib/voice/tts";
import { RESPONDENT_VOICE } from "@/lib/voice/respondent";
import { opposingRole, proceedingFor, type MootProblem } from "@/lib/moot";
import { opposingFallback } from "@/lib/llm/opposing-fallback";

import type { JudicialTemperament, SessionDifficulty } from "@/lib/llm/judge";

/**
 * Stream the bench's reply instead of waiting for the whole ruling.
 *
 * Set to false to fall back to the buffered JSON path, which the route still
 * serves unchanged — a complete rollback without touching the server.
 */
const STREAMING = false;

// Count preparation time toward the handover between speakers.
const SUBMISSION_GAP_MS = 1400;

/** Voice choices for the other side, shared by the desktop select and the phone's Brief tab. */
const OPPOSING_VOICES = [
  ["marlu", "Marlu"],
  ["godfrey", "Godfrey"],
  ["astra", "Astra"],
  ["orion", "Orion"],
  ["belle", "Belle"],
  ["lintel", "Lintel (female)"],
] as const;

export function CourtroomSession({
  sessionId,
  sectorId,
  difficulty = "moderate",
  caseDocumentId,
}: {
  sessionId: string;
  sectorId: string;
  difficulty?: SessionDifficulty;
  /** A judgment the student brought themselves; the brief is drawn from it. */
  caseDocumentId?: string;
}) {
  const judgeRef = useRef<JudgeAvatarHandle>(null);
  const recRef = useRef<ReturnType<typeof createRecognizer>>(null);
  const busyRef = useRef(false);
  const abortRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);

  const {
    status,
    statusDetail,
    problem,
    problemError,
    problemNonce,
    transcript,
    startSession,
    setStatus,
    setProblem,
    setProblemError,
    addEntry,
    addAuthorities,
    setLatency,
    setOpposingPending,
    opposingPending,
    setMention,
  } = useSession();

  const [interim, setInterim] = useState("");
  const interrupt = useCallback((interruptionText: string) => {
    if (!["judge-speaking", "counsel-speaking"].includes(useSession.getState().status)) return;
    abortRef.current = true;
    abortControllerRef.current?.abort();
    abortAllSpeech();
    judgeRef.current?.stop();
    setInterim(interruptionText);
    setStatus("listening", "The court is listening…");
  }, [setStatus]);
  const [typed, setTyped] = useState("");
  const [preferTyping, setPreferTyping] = useState(false);
  /** The ruling as it streams in, before it lands in the transcript. */
  const [streamingReply, setStreamingReply] = useState("");
  const [micAvailable, setMicAvailable] = useState(true);
  // Frost is the bench across both courtrooms; godfrey belongs to the clerk.
  const [judgeVoice] = useState("frost");
  const [opposingVoice, setOpposingVoice] = useState("lintel");
  const [opponentMode, setOpponentMode] = useState<"ai" | "human">("ai");
  const [temperament, setTemperament] = useState<JudicialTemperament>("inquisitive");
  const [humanTurn, setHumanTurn] = useState(false);
  const [humanText, setHumanText] = useState("");
  const [humanListening, setHumanListening] = useState(false);
  const humanRecRef = useRef<ReturnType<typeof createRecognizer>>(null);
  const [pendingReply, setPendingReply] = useState<{ text?: string } | null>(null);
  const [openingAttempt, setOpeningAttempt] = useState<MootProblem | null>(null);
  const proceeding = proceedingFor(problem);
  const otherRole = opposingRole(problem);
  const canChooseVoice = Boolean(problem && otherRole !== "respondent");
  const needsOpposingOpening = Boolean(problem && problem.side === proceeding.roles[1] &&
    !transcript.length && openingAttempt !== problem);
  const canAddress = Boolean(problem && !needsOpposingOpening && !pendingReply && !humanTurn && !opposingPending);
  /** Which room the phone is looking at; desktop renders all three at once. */
  const [mobileTab, setMobileTab] = useState<MobileSessionTab>("court");
  const [visitedBrief, setVisitedBrief] = useState(false);
  const sector = getSector(sectorId);

  useLayoutEffect(() => {
    startSession(sessionId, sectorId, difficulty);
  }, [sessionId, sectorId, difficulty, startSession]);

  useEffect(() => {
    const id = window.setTimeout(() => setMicAvailable(sttSupported()), 0);
    return () => window.clearTimeout(id);
  }, []);

  useEffect(() => () => {
    abortRef.current = true;
    abortControllerRef.current?.abort();
    abortAllSpeech();
  }, []);

  // Persist the session locally after every exchange.
  const startedAtRef = useRef(0);
  useEffect(() => {
    if (!startedAtRef.current) startedAtRef.current = Date.now();
    // Read post-reset state: at mount this effect can run with the previous
    // session's transcript still in the closure.
    const s = useSession.getState();
    if (s.sessionId !== sessionId || s.transcript.length === 0) return;
    saveSession({
      id: sessionId,
      sectorId,
      difficulty,
      startedAt: startedAtRef.current,
      updatedAt: Date.now(),
      problemTitle: s.problem?.title ?? null,
      problem: s.problem,
      transcript: s.transcript,
      debrief: null, // written by the review page after the session ends
    });
  }, [transcript, sessionId, sectorId, difficulty]);

  // Warm the corpus and the embedding model while the avatar loads. The
  // opening-briefing coach call used to do this incidentally; it's gone, so
  // the first submission would otherwise pay the cold-start cost itself.
  useEffect(() => {
    fetch("/api/warm").catch(() => { });
  }, []);

  // Settle the brief once at session start — from a judgment the student
  // brought, when one was named. Three attempts with backoff, because these
  // are the expensive calls; a provider-reported quota stop is not retried.
  useEffect(() => {
    if (problem) return;
    let cancelled = false;
    const ctl = new AbortController();
    let reason = "";
    (async () => {
      for (let attempt = 0; attempt < 3 && !cancelled; attempt++) {
        if (attempt > 0) {
          await new Promise((r) => setTimeout(r, 800 * attempt));
          if (cancelled) return;
        }
        try {
          const res = caseDocumentId
            ? await fetch("/api/problem/from-document", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ documentId: caseDocumentId, scope: sessionId, difficulty }),
                signal: ctl.signal,
              })
            : await fetch("/api/problem", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ sectorId, difficulty, previous: previousMoot(sectorId, sessionId) }),
                signal: ctl.signal,
              });
          const data = await res.json();
          if (cancelled) return;
          if (res.ok && data.problem) {
            setProblem(data.problem);
            setProblemError(false);
            return;
          }
          reason = data.reason ?? "";
          if (data.quota) break;
        } catch {
          if (cancelled) return;
        }
      }
      if (!cancelled && !caseDocumentId) {
        try {
          const res = await fetch("/api/problem", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ sectorId, difficulty, previous: previousMoot(sectorId, sessionId), preparedOnly: true }),
            signal: ctl.signal,
          });
          const data = await res.json();
          if (res.ok && data.problem) {
            setProblem(data.problem);
            setProblemError(false);
            return;
          }
        } catch {
          // The visible retry remains available when the server cannot respond.
        }
      }
      if (!cancelled) setProblemError(true, reason);
    })();
    return () => {
      cancelled = true;
      ctl.abort();
    };
  }, [
    sessionId,
    sectorId,
    difficulty,
    caseDocumentId,
    problem,
    problemNonce,
    setProblem,
    setProblemError,
  ]);

  // A phone can suspend the brief request when the page is backgrounded, and
  // iOS does not always settle the promise on return. Never leave the lectern
  // at "settling the brief" indefinitely: after a minute, surface the retry.
  useEffect(() => {
    if (problem || problemError) return;
    const t = setTimeout(() => {
      const s = useSession.getState();
      if (s.sessionId === sessionId && !s.problem && !s.problemError) {
        s.setProblemError(true, "The brief did not arrive. Draw it up again.");
      }
    }, 50_000);
    return () => clearTimeout(t);
  }, [problem, problemError, sessionId]);

  // Coming back from another app, or after the network dropped: if the brief
  // is still missing, ask again rather than trusting a suspended request.
  useEffect(() => {
    let hiddenAt = 0;
    const onVisibility = () => {
      if (document.hidden) {
        hiddenAt = Date.now();
        return;
      }
      if (hiddenAt && Date.now() - hiddenAt > 8_000) {
        hiddenAt = 0;
        const s = useSession.getState();
        if (s.sessionId === sessionId && !s.problem && !s.problemError) s.retryProblem();
      }
    };
    const onOnline = () => {
      const s = useSession.getState();
      if (s.sessionId === sessionId && !s.problem && !s.problemError) s.retryProblem();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", onOnline);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", onOnline);
    };
  }, [sessionId]);

  const handleUtteranceRef = useRef<(text: string) => void>(undefined);

  const startListening = useCallback((silent: boolean | React.SyntheticEvent = false) => {
    const isSilent = silent === true;
    if (!canAddress || recRef.current) return;
    // Mobile browsers require audio to be unlocked by a direct user gesture;
    // waiting until the judge replies is too late for autoplay permission.
    unlockAudio();
    const rec = createRecognizer({
      onInterim: (text) => {
        const currentStatus = useSession.getState().status;
        if (["judge-speaking", "counsel-speaking"].includes(currentStatus)) {
          if (text.trim().split(/\s+/).length >= 3) {
            interrupt(text);
          }
        } else {
          setInterim(text);
        }
      },
      onFinal: (text) => {
        if (handleUtteranceRef.current) handleUtteranceRef.current(text);
      },
      onEnd: () => {
        recRef.current = null;
        if (!busyRef.current) setStatus("idle");
      },
      onError: (err) => {
        if (err === "not-allowed") {
          setMicAvailable(false);
          setPreferTyping(true);
        }
        if (!isSilent) setStatus("error", err === "not-allowed" ? "Microphone permission denied. Type your submission below." : `Mic error: ${err}`);
      },
    });
    if (!rec) {
      setMicAvailable(false);
      return;
    }
    recRef.current = rec;
    if (!isSilent) setStatus("listening", "The court is listening…");
    try { rec.start(); } catch { }
  }, [canAddress, setStatus, interrupt, setInterim]);

  const stopListening = useCallback((cancel: boolean | React.SyntheticEvent = false) => {
    const isCancel = cancel === true;
    const rec = recRef.current;
    if (!rec) return;
    if (!busyRef.current && !isCancel) setStatus("thinking", "The bench considers…");
    try { rec.stop(); } catch { }
    setTimeout(() => {
      if (recRef.current !== rec) return;
      const text = rec.getText();
      rec.markDelivered();
      recRef.current = null;
      try { rec.abort(); } catch { }
      if (isCancel) {
        if (!busyRef.current) setStatus("idle");
        return;
      }
      if (text) {
        if (handleUtteranceRef.current) handleUtteranceRef.current(text);
      } else if (!busyRef.current) setStatus("idle");
    }, 250);
  }, [setStatus]);

  /**
   * Fetch opposing counsel's submission and put it on the record.
   */
  const fetchOpposing = useCallback(async (recordedText?: string) => {
    if (opponentMode === "human") {
      setHumanTurn(true);
      setStatus("idle", `Counsel for the ${opposingRole(useSession.getState().problem)} has the floor`);
      return;
    }
    setOpposingPending(true);
    abortRef.current = false;
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const currentProblem = useSession.getState().problem;
    const role = opposingRole(currentProblem);
    const opening = !useSession.getState().transcript.some((turn) => turn.speaker === "opposing");
    setStatus("thinking", `Counsel for the ${role} prepares to speak…`);
    const voice = role === "respondent" ? RESPONDENT_VOICE : opposingVoice;
    let text = recordedText;
    let audioUnavailable = false;
    let usedFallback = false;
    try {
      if (!text) {
        const started = Date.now();
        const res = await fetch("/api/opposing", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(45_000)]),
          body: JSON.stringify({ sectorId, difficulty, scope: sessionId, problem: currentProblem, transcript: useSession.getState().transcript }),
        });
        if (!res.ok) throw new Error("Submission unavailable");
        const data = await res.json();
        if (typeof data.submission !== "string" || !data.submission.trim()) throw new Error("Empty submission");
        await new Promise((r) => setTimeout(r, Math.max(0, SUBMISSION_GAP_MS - (Date.now() - started))));
        if (controller.signal.aborted) return;
        text = data.submission.trim() as string;
        addEntry({ speaker: "opposing", text, at: Date.now() });
        if (Array.isArray(data.authorities)) addAuthorities(data.authorities);
      }
      setStatus("counsel-speaking", `Counsel for the ${role} submits`);
      setStreamingReply(text);
      const played = await speakAloud(text, voice, controller.signal);
      if (!played) audioUnavailable = true;
      if (!controller.signal.aborted) setPendingReply(null);
    } catch {
      if (!controller.signal.aborted) {
        // Once the submission is on the record, a voice outage must not hold
        // the floor or require the student to replay an already recorded turn.
        if (text) {
          audioUnavailable = true;
          setPendingReply(null);
        } else {
          text = opposingFallback(currentProblem, opening);
          usedFallback = true;
          addEntry({ speaker: "opposing", text, at: Date.now() });
          setPendingReply(null);
          setStatus("counsel-speaking", `Counsel for the ${role} submits`);
          setStreamingReply(text);
          try {
            audioUnavailable = !(await speakAloud(text, voice, controller.signal));
          } catch {
            audioUnavailable = true;
          }
        }
      }
    } finally {
      setOpposingPending(false);
      if (!controller.signal.aborted) {
        setStreamingReply("");
        setStatus("idle", audioUnavailable
          ? "Counsel's submission is on the record; audio was unavailable."
          : usedFallback ? "Counsel gave a brief response; the full submission was unavailable." : undefined);
      }
    }
  }, [sectorId, sessionId, difficulty, addEntry, addAuthorities, setOpposingPending, setStatus, opposingVoice, opponentMode]);

  const submitHuman = () => {
    const text = humanText.trim();
    if (!humanTurn || !text) return;
    addEntry({ speaker: "opposing", text, at: Date.now() });
    setHumanText("");
    setHumanTurn(false);
    setStatus("idle", "Your turn");
  };

  const toggleHumanMic = () => {
    if (humanListening) {
      humanRecRef.current?.stop();
      setHumanListening(false);
      return;
    }
    const rec = createRecognizer({
      onInterim: setHumanText,
      onFinal: setHumanText,
      onEnd: () => setHumanListening(false),
      onError: () => setHumanListening(false),
    });
    if (!rec) return;
    humanRecRef.current = rec;
    setHumanListening(true);
    try { rec.start(); } catch { setHumanListening(false); }
  };

  const hearOpening = async () => {
    if (!problem || !needsOpposingOpening || busyRef.current) return;
    busyRef.current = true;
    abortRef.current = false;
    unlockAudio();
    setStatus("thinking", `Counsel for the ${otherRole} prepares to open`);
    try {
      const invitation = `Counsel for the ${otherRole}, please make your opening submission.`;
      addEntry({ speaker: "judge", text: invitation, at: Date.now() });
      setStatus("judge-speaking", "The court speaks");
      try { await judgeRef.current?.say(invitation, { voice: judgeVoice }); } catch { /* The other side still has the floor. */ }
      if (abortRef.current) return;
      await fetchOpposing();
    } finally {
      busyRef.current = false;
      setOpeningAttempt(problem);
      if (!abortRef.current) {
        const detail = useSession.getState().statusDetail;
        setStatus("idle", detail.includes("unavailable")
          ? detail
          : useSession.getState().transcript.length ? "Your turn" : "Opening unavailable. You may proceed.");
      }
    }
  };

  const handleUtterance = useCallback(
    async (text: string) => {
      if (!canAddress || busyRef.current || !text.trim()) return;
      if (text.trim().split(/\s+/).length < 2) {
        setInterim("");
        setStatus("idle", "The court did not catch that — please speak again");
        return;
      }
      busyRef.current = true;
      setInterim("");
      const entry = { speaker: "counsel" as const, text: text.trim(), at: Date.now() };
      addEntry(entry);
      setStatus("thinking", "The bench considers…");

      const fullTranscript = [...useSession.getState().transcript];

      queueMicrotask(() => {
        const [mention] = detectCaseMentions(text);
        if (mention) setMention({ raw: mention.raw, name: mention.name, year: mention.year });
      });

      let full = "";
      try {
        abortRef.current = false;
        abortControllerRef.current = new AbortController();
        const started = Date.now();
        const res = await fetch("/api/judge", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: STREAMING ? "text/event-stream" : "application/json",
          },
          signal: abortControllerRef.current.signal,
          body: JSON.stringify({
            sectorId,
            difficulty,
            temperament,
            scope: sessionId,
            citedCases: useSession.getState().citedCases,
            problem: useSession.getState().problem ?? undefined,
            transcript: fullTranscript,
          }),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.error ?? "Judge unavailable");
        }

        if (!res.headers.get("content-type")?.includes("text/event-stream")) {
          const data = await res.json();
          const reply = typeof data.reply === "string" ? data.reply.replaceAll(HEAR_OPPOSING, "").trim() : "";
          if (!reply) throw new Error("The bench said nothing");
          setLatency(Date.now() - started);
          if (data.authorities) addAuthorities(data.authorities);
          addEntry({ speaker: "judge", text: reply, at: Date.now() });
          setStatus("judge-speaking", "The court speaks");
          try { await judgeRef.current?.say(reply, { voice: judgeVoice }); } catch { /* The handover still proceeds. */ }
          if (data.handover && !abortRef.current) await fetchOpposing();
          else if (!abortRef.current) setStatus("idle");
          return;
        }

        let firstDelta = 0;
        let failure = "";
        let handover = false;
        const rawDeltas = (async function* () {
          for await (const ev of readJudgeStream(res)) {
            if (ev.type === "authorities") addAuthorities(ev.authorities);
            else if (ev.type === "error") failure = ev.message;
            else if (ev.type === "done") handover = Boolean(ev.handover);
            else if (ev.type === "delta") {
              if (!firstDelta) {
                firstDelta = Date.now();
                setLatency(firstDelta - started);
                setStatus("judge-speaking", "The court speaks");
              }
              yield ev.text;
            }
          }
        })();

        let lastPaint = 0;
        const spoken = (async function* () {
          for await (const piece of stripSentinel(
            rawDeltas,
            HEAR_OPPOSING,
            () => {
              handover = true;
            }
          )) {
            if (abortRef.current) break;
            full += piece;
            const now = Date.now();
            if (now - lastPaint > 100) {
              lastPaint = now;
              setStreamingReply(full);
            }
            yield piece;
          }
        })();

        await judgeRef.current?.say(sentences(spoken), { voice: judgeVoice });

        setStreamingReply(full);
        setStreamingReply("");
        if (!full.trim() && !abortRef.current) throw new Error(failure || "The bench said nothing");

        if (abortRef.current) {
          addEntry({ speaker: "judge", text: (full.trim() || "...") + " [interrupted]", at: Date.now() });
        } else {
          addEntry({ speaker: "judge", text: full.trim(), at: Date.now() });
        }

        if (handover && !abortRef.current) {
          setStatus("idle", "Counsel for the other side replies…");
          await fetchOpposing();
        } else if (!abortRef.current) {
          setStatus("idle");
        }
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") {
          if (full.trim()) addEntry({ speaker: "judge", text: full.trim() + " [interrupted]", at: Date.now() });
          return;
        }
        setStreamingReply("");
        setStatus("error", err instanceof Error ? err.message : "Something failed");
      } finally {
        busyRef.current = false;
      }
    },
    [canAddress, sectorId, sessionId, difficulty, temperament, addEntry, setStatus, addAuthorities, setLatency, setMention, fetchOpposing, judgeVoice, setInterim]
  );
  useEffect(() => { handleUtteranceRef.current = handleUtterance; }, [handleUtterance]);





  // Spacebar push-to-talk, mirroring the hold-to-speak button.
  useEffect(() => {
    if (!micAvailable) return;
    const isTyping = (t: EventTarget | null) =>
      t instanceof HTMLElement && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);
    const down = (e: KeyboardEvent) => {
      if (!canAddress || e.code !== "Space" || e.repeat || isTyping(e.target)) return;
      e.preventDefault();
      startListening();
    };
    const up = (e: KeyboardEvent) => {
      if (!canAddress || e.code !== "Space" || isTyping(e.target)) return;
      e.preventDefault();
      stopListening();
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, [canAddress, micAvailable, startListening, stopListening]);

  const submitTyped = useCallback(() => {
    if (!typed.trim()) return;
    unlockAudio();
    const text = typed;
    setTyped("");
    void handleUtterance(text);
  }, [typed, handleUtterance]);

  const listening = status === "listening";
  const busy = status === "thinking" || status === "judge-speaking" || status === "counsel-speaking";

  return (
    <div className="flex h-dvh w-full min-w-0 flex-col overflow-x-hidden bg-[#0d0b09] text-stone-100">
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-stone-800 px-3 py-2 sm:px-4">
        <Link
          href="/dashboard"
          aria-label="Back to Chambers"
          className="flex shrink-0 items-center gap-1 text-sm text-stone-500 hover:text-stone-300"
        >
          <span aria-hidden>←</span>
          <span className="hidden sm:inline">Chambers</span>
        </Link>
        <div className="flex min-w-0 items-center gap-2 text-sm text-stone-400">
          <span className="truncate">
            {sector?.emoji} {sector?.name ?? "Moot Session"}
          </span>
          <span
            className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium sm:text-xs ${difficulty === "easy"
              ? "border-emerald-700/60 bg-emerald-950/40 text-emerald-300"
              : difficulty === "supreme"
                ? "border-rose-700/60 bg-rose-950/40 text-rose-300"
                : "border-amber-700/60 bg-amber-950/40 text-amber-300"
              }`}
          >
            {difficulty === "easy"
              ? "🟢 Easy"
              : difficulty === "supreme"
                ? "🔥 Supreme"
                : "🟡 Moderate"}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2 sm:gap-3">
          <select value={temperament} onChange={(event) => setTemperament(event.target.value as JudicialTemperament)} aria-label="Judicial temperament" className="max-w-24 rounded-md border border-stone-700 bg-stone-900 px-1 py-1 text-xs text-stone-300 sm:max-w-none">
            <option value="inquisitive">Inquisitive judge</option><option value="strict">Strict judge</option><option value="technical">Technical judge</option>
          </select>
          <select value={opponentMode} onChange={(event) => setOpponentMode(event.target.value as "ai" | "human")} disabled={transcript.length > 0 || humanTurn} aria-label="Opposing counsel mode" className="max-w-24 rounded-md border border-stone-700 bg-stone-900 px-1 py-1 text-xs text-stone-300 disabled:opacity-50 sm:max-w-none">
            <option value="ai">AI opponent</option><option value="human">Human opponent</option>
          </select>
          {canChooseVoice && (
            <select
              value={opposingVoice}
              onChange={(e) => setOpposingVoice(e.target.value)}
              aria-label="Opposing counsel's voice"
              className="hidden rounded-md border border-stone-700 bg-stone-900 px-2 py-1 text-xs text-stone-300 outline-none focus:border-amber-600 lg:block"
            >
              {OPPOSING_VOICES.map(([id, label]) => (
                <option key={id} value={id}>
                  Opposing: {label}
                </option>
              ))}
            </select>
          )}
          <span className="hidden w-24 text-right text-xs text-stone-600 sm:inline">
            {statusDetail || status}
          </span>
          {transcript.length > 0 && (
            <Link
              href={`/session/${sessionId}/review`}
              className="rounded-md border border-stone-700 px-2.5 py-1.5 text-xs text-stone-300 hover:border-amber-600/60 hover:text-amber-300 sm:px-3 sm:py-1"
            >
              <span className="hidden sm:inline">Rise &amp; </span>review
            </Link>
          )}
        </div>
      </header>

      <MobileSessionNav
        active={mobileTab}
        onChange={(tab) => { if (tab === "brief") setVisitedBrief(true); setMobileTab(tab); }}
        recordCount={transcript.length}
        activity={status === "judge-speaking" ? "Judge" : status === "counsel-speaking" ? `Counsel for ${otherRole}` : status === "thinking" ? "Bench preparing" : status === "listening" ? "Listening" : undefined}
      />

      <div className="relative min-h-0 min-w-0 flex-1">
      <div className={`flex h-full min-h-0 ${mobileTab === "court" ? "" : "invisible pointer-events-none lg:visible lg:pointer-events-auto"}`}>
        {/* Brief + authorities (desktop) */}
        <div className="hidden w-80 shrink-0 xl:block">
          <BriefPanel sessionId={sessionId} sectorId={sectorId} />
        </div>

        {/* Courtroom */}
        <div className="relative min-w-0 flex-1">
          <JudgeAvatar
            ref={judgeRef}
            onReady={() => { if (useSession.getState().status === "loading-avatar") setStatus("idle"); }}
            onProgress={(label) => {
              const current = useSession.getState().status;
              if (current === "idle" || current === "loading-avatar") setStatus("loading-avatar", label);
            }}
            onError={() => { if (useSession.getState().status === "loading-avatar") setStatus("idle", "Audio-only mode"); }}
          />

          {/* Status / interim / subtitle overlay. While the judge speaks, show
              the ruling text immediately — audio synthesis lags a moment. */}
          {(interim || busy || status === "loading-avatar") && (
            <div className="absolute inset-x-0 bottom-24 flex justify-center px-6">
              <div className="max-h-40 max-w-xl overflow-y-auto rounded-lg bg-black/60 px-4 py-2 text-center text-sm text-stone-200 backdrop-blur">
                {status === "judge-speaking" || status === "counsel-speaking"
                  ? <ReadingGuide>{streamingReply ||
                  [...transcript].reverse().find((t) => t.speaker === "judge")?.text ||
                  statusDetail}</ReadingGuide>
                  : status === "loading-avatar"
                    ? statusDetail
                    : interim || statusDetail}
              </div>
            </div>
          )}

          {/* Which authority did counsel mean? On a phone it hangs from the top
              edge, clear of the thumb controls; on desktop it sits above them. */}
          <div className="pointer-events-none absolute inset-x-0 top-2 z-10 flex justify-center px-3 lg:bottom-24 lg:top-auto lg:px-6">
            <CaseConfirmBar sessionId={sessionId} />
          </div>

          {/* Controls */}
          <div className="absolute inset-x-0 bottom-[max(1rem,env(safe-area-inset-bottom))] flex flex-col items-center gap-2 px-4 sm:bottom-4 sm:px-6">
            {problem && !transcript.some((entry) => entry.speaker === "counsel") && !needsOpposingOpening && (
              <p className="max-w-xs text-center text-xs leading-relaxed text-stone-500 sm:max-w-none">
                Open for the {problem.side} with “{proceeding.address}…”
              </p>
            )}
            {humanTurn ? (
              <div className="w-full max-w-xl rounded-lg border border-amber-800/50 bg-stone-950/95 p-3">
                <p className="mb-2 text-sm text-amber-300">Counsel for the {otherRole}: make your submission</p>
                <textarea value={humanText} onChange={(event) => setHumanText(event.target.value)} rows={3} className="w-full rounded-md border border-stone-700 bg-stone-900 p-2 text-sm text-stone-100" placeholder="The other advocate's argument goes on the record here" />
                <div className="mt-2 flex gap-2">
                  {micAvailable && <button type="button" onClick={toggleHumanMic} className="rounded-md border border-stone-600 px-3 py-2 text-xs">{humanListening ? "Stop dictation" : "Dictate"}</button>}
                  <button type="button" onClick={submitHuman} disabled={!humanText.trim() || humanListening} className="rounded-md bg-amber-500 px-3 py-2 text-xs font-medium text-stone-950 disabled:opacity-40">Submit and hand back</button>
                </div>
              </div>
            ) : pendingReply ? (
              <div className="flex max-w-xl flex-col items-center gap-2 rounded-lg bg-stone-950/90 p-3 text-sm text-stone-200">
                <p className="max-h-32 overflow-y-auto">{pendingReply.text || `Counsel for the ${otherRole} is still due to speak.`}</p>
                <button disabled={busy} className="rounded-full bg-amber-500 px-4 py-2 text-stone-950" onClick={async () => {
                  if (busyRef.current) return;
                  busyRef.current = true;
                  unlockAudio();
                  setStatus("thinking", "Waiting for counsel…");
                  try { await fetchOpposing(pendingReply.text); } finally { busyRef.current = false; }
                }}>Retry counsel’s turn</button>
                {pendingReply.text && <button disabled={busy} onClick={() => setPendingReply(null)}>I’ve read this submission. Continue</button>}
              </div>
            ) : needsOpposingOpening ? (
              <button
                onClick={() => void hearOpening()}
                disabled={busy}
                className="rounded-full bg-amber-500 px-6 py-4 text-sm font-medium text-stone-950 hover:bg-amber-400 disabled:opacity-40"
              >
                Hear counsel for the {otherRole} open
              </button>
            ) : micAvailable && !preferTyping ? (
              <button
                onPointerDown={(event) => {
                  if (event.button !== 0) return;
                  event.currentTarget.setPointerCapture(event.pointerId);
                  startListening();
                }}
                onPointerUp={(event) => {
                  if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
                  stopListening();
                }}
                onPointerCancel={() => stopListening(true)}
                disabled={!canAddress || busy}
                className={`w-full max-w-sm touch-none select-none rounded-full px-6 py-4 text-center font-medium shadow-lg transition sm:w-auto sm:px-8 ${listening
                  ? "scale-105 bg-red-600 text-white"
                  : "bg-amber-500 text-stone-950 hover:bg-amber-400 disabled:opacity-40"
                  }`}
              >
                {listening ? (
                  "Release to submit"
                ) : (
                  <>
                    <span className="sm:hidden">Hold to address the court</span>
                    <span className="hidden sm:inline">
                      Hold to address the court (or hold Space)
                    </span>
                  </>
                )}
              </button>
            ) : (
              <div className="flex w-full max-w-xl gap-2">
                <input
                  value={typed}
                  onChange={(e) => setTyped(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && submitTyped()}
                  disabled={!canAddress || busy}
                  placeholder={`${proceeding.address}…`}
                  className="min-w-0 flex-1 rounded-lg border border-stone-700 bg-stone-900 px-4 py-3 text-base outline-none focus:border-amber-600 sm:text-sm"
                />
                <button
                  onClick={submitTyped}
                  disabled={!canAddress || busy || !typed.trim()}
                  className="rounded-lg bg-amber-500 px-4 py-3 text-sm font-medium text-stone-950 hover:bg-amber-400 disabled:opacity-40 sm:px-5"
                >
                  Submit
                </button>
              </div>
            )}
            {micAvailable && !pendingReply && !needsOpposingOpening && (
              <button
                type="button"
                onClick={() => { if (listening) stopListening(true); setPreferTyping((value) => !value); }}
                className="min-h-10 px-3 text-xs text-stone-400 underline underline-offset-4 hover:text-amber-300"
              >
                {preferTyping ? "Use microphone" : "Type instead"}
              </button>
            )}
          </div>

          {status === "error" && (
            <div className="absolute inset-x-0 top-4 flex justify-center">
              <div className="rounded-lg bg-red-950/80 px-4 py-2 text-sm text-red-200">
                {statusDetail}
              </div>
            </div>
          )}
        </div>

        {/* Insights panel (desktop) */}
        <div className="hidden w-96 shrink-0 lg:block">
          <InsightsPanel />
        </div>
      </div>

      {/* Phones get one room at a time. The court column stays mounted above so
          the avatar and any speech in flight are never torn down by a tab tap. */}
      {visitedBrief && (
        <div className={`absolute inset-0 z-10 min-h-0 flex-col lg:hidden ${mobileTab === "brief" ? "flex" : "hidden"}`}>
          {canChooseVoice && (
            <div className="shrink-0 border-b border-stone-800 bg-[#12100d] p-3">
              <OpposingVoiceCard value={opposingVoice} onChange={setOpposingVoice} />
            </div>
          )}
          <div className="min-h-0 flex-1 overflow-hidden">
            <BriefPanel sessionId={sessionId} sectorId={sectorId} />
          </div>
        </div>
      )}

      {mobileTab === "record" && (
        <div className="absolute inset-0 z-10 min-h-0 lg:hidden">
          <RecordPanel />
        </div>
      )}
      </div>
    </div>
  );
}

/**
 * The voice control that lives in the phone's Brief tab. On desktop the same
 * setting is in the header; a phone header has no room for a select.
 */
function OpposingVoiceCard({
  value,
  onChange,
}: {
  value: string;
  onChange: (voice: string) => void;
}) {
  return (
    <div className="rounded-lg border border-stone-800 bg-stone-900/60 p-3">
      <h3 className="text-xs font-semibold uppercase tracking-wider text-amber-500">
        Opposing counsel&apos;s voice
      </h3>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label="Opposing counsel's voice"
        className="mt-2 w-full rounded-md border border-stone-700 bg-stone-900 px-3 py-2 text-sm text-stone-300 outline-none focus:border-amber-600"
      >
        {OPPOSING_VOICES.map(([id, label]) => (
          <option key={id} value={id}>
            {label}
          </option>
        ))}
      </select>
    </div>
  );
}
