"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import { JudgeAvatar, type JudgeAvatarHandle } from "./JudgeAvatar";
import { BriefPanel, InsightsPanel, RecordPanel } from "@/components/insights/InsightsPanel";
import { MobileSessionNav, type MobileSessionTab } from "./MobileSessionNav";
import { useSession } from "@/lib/store";
import { createRecognizer, sttSupported } from "@/lib/voice/stt";
import { audioCaptureSupported, startAudioTurn, type AudioTurnRecorder } from "@/lib/voice/eleven-stt";
import { HEAR_OPPOSING } from "@/lib/llm/judge";
import { detectCaseMentions } from "@/lib/kb/case-mentions";
import { CaseConfirmBar } from "./CaseConfirmBar";
import { getSector } from "@/lib/sectors";
import { previousMoot, saveSession } from "@/lib/history";
import { ReadingGuide } from "./ReadingGuide";
import { speakAloud, unlockAudio, abortAllSpeech } from "@/lib/voice/tts";
import { RESPONDENT_VOICE } from "@/lib/voice/respondent";
import { opposingRole, proceedingFor } from "@/lib/moot";
import { opposingFallback } from "@/lib/llm/opposing-fallback";
import { opposingOpening } from "@/lib/llm/opposing-opening";
import { clerkOpening, CLERK_RISE, CLERK_VERDICT_ANNOUNCEMENT } from "@/lib/llm/clerk";
import { deadlineVerdict, STUDENT_CLOSING_AT_MS, STUDENT_SITTING_MS } from "@/lib/llm/student-hearing";

import type { SessionDifficulty } from "@/lib/llm/judge";

// Count preparation time toward the handover between speakers.
const SUBMISSION_GAP_MS = 1400;
type HearingPhase = "ready" | "hearing" | "closing-user" | "closing-opponent" | "ruling" | "finished";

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
  const audioStartRef = useRef<Promise<AudioTurnRecorder> | null>(null);
  const audioControllerRef = useRef<AbortController | null>(null);
  const busyRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const phaseRef = useRef<HearingPhase>("ready");
  const startedAtMsRef = useRef(0);
  const closingDueRef = useRef(false);
  const verdictRecordedRef = useRef(false);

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
  const [hearingPhase, setHearingPhase] = useState<HearingPhase>("ready");
  const [elapsed, setElapsed] = useState(0);
  const [clerkLine, setClerkLine] = useState<string | null>(null);
  const changePhase = useCallback((phase: HearingPhase) => {
    phaseRef.current = phase;
    setHearingPhase(phase);
  }, []);
  const [typed, setTyped] = useState("");
  const [preferTyping, setPreferTyping] = useState(false);
  /** Current spoken text for the reading guide. */
  const [streamingReply, setStreamingReply] = useState("");
  const [micAvailable, setMicAvailable] = useState(true);
  const [elevenSttAvailable, setElevenSttAvailable] = useState(false);
  // Frost is the bench across both courtrooms; godfrey belongs to the clerk.
  const [judgeVoice] = useState("frost");
  const proceeding = proceedingFor(problem);
  const otherRole = opposingRole(problem);
  const canAddress = Boolean(problem && (hearingPhase === "hearing" || hearingPhase === "closing-user") &&
    !opposingPending && !["thinking", "judge-speaking", "counsel-speaking"].includes(status));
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

  useEffect(() => {
    let cancelled = false;
    fetch("/api/stt").then((res) => res.json()).then((data: { available?: boolean }) => {
      if (cancelled) return;
      const available = Boolean(data.available && audioCaptureSupported());
      setElevenSttAvailable(available);
      setMicAvailable(sttSupported() || available);
    }).catch(() => { /* Browser recognition or typing remains available. */ });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => () => {
    abortControllerRef.current?.abort();
    audioControllerRef.current?.abort();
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
    if (!canAddress || busyRef.current || recRef.current || audioStartRef.current) return;
    // Mobile browsers require audio to be unlocked by a direct user gesture;
    // waiting until the judge replies is too late for autoplay permission.
    unlockAudio();
    if (elevenSttAvailable) {
      const controller = new AbortController();
      audioControllerRef.current = controller;
      const session = useSession.getState();
      const keyterms = [session.problem?.reference?.title,
        ...session.citedCases.map((entry) => entry.caseName),
        ...session.authorities.filter((entry) => entry.source === "case").map((entry) => entry.title)]
        .filter((term): term is string => Boolean(term && term.trim()))
        .slice(0, 12);
      const started = startAudioTurn(keyterms, controller.signal);
      audioStartRef.current = started;
      started.catch((err) => {
        if (audioStartRef.current !== started) return;
        audioStartRef.current = null;
        if (controller.signal.aborted) return;
        setStatus("error", err instanceof Error ? `Microphone unavailable: ${err.message}` : "Microphone unavailable. Type your submission below.");
        setPreferTyping(true);
      });
      if (!isSilent) setStatus("listening", "Recording your submission…");
      return;
    }
    const rec = createRecognizer({
      onInterim: (text) => {
        setInterim(text);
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
  }, [canAddress, elevenSttAvailable, setStatus, setInterim]);

  const stopListening = useCallback((cancel: boolean | React.SyntheticEvent = false) => {
    const isCancel = cancel === true;
    const audioStart = audioStartRef.current;
    if (audioStart) {
      audioStartRef.current = null;
      const controller = audioControllerRef.current;
      if (isCancel) controller?.abort();
      else setStatus("thinking", "Transcribing your submission…");
      void (async () => {
        try {
          const recorder = await audioStart;
          if (isCancel || controller?.signal.aborted) { recorder.abort(); return; }
          const text = await recorder.stop();
          if (controller?.signal.aborted) return;
          if (text) handleUtteranceRef.current?.(text);
          else setStatus("idle", "No speech was detected. Please try again.");
        } catch (err) {
          if (!controller?.signal.aborted) {
            if (err instanceof Error && (err.message === "ElevenLabs key rejected" || err.message === "ElevenLabs quota exceeded")) {
              setElevenSttAvailable(false);
              setMicAvailable(sttSupported());
              setStatus("error", `${err.message}. Browser recognition is available for your next turn, or you may type.`);
            } else setStatus("error", err instanceof Error ? err.message : "Transcription unavailable. Please try typing.");
          }
        } finally {
          if (audioControllerRef.current === controller) audioControllerRef.current = null;
        }
      })();
      return;
    }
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

  const isCurrent = (controller: AbortController, phase?: HearingPhase) =>
    !controller.signal.aborted && phaseRef.current !== "finished" &&
    phaseRef.current !== "ruling" && (!phase || phaseRef.current === phase);

  const pause = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

  const speakClerk = useCallback(async (line: string, controller: AbortController) => {
    if (controller.signal.aborted) return;
    setClerkLine(line);
    setStatus("counsel-speaking", "The clerk addresses the court");
    try {
      const played = await speakAloud(line, "godfrey", controller.signal);
      if (!played && !controller.signal.aborted) await pause(1000);
    } catch {
      if (!controller.signal.aborted) await pause(1000);
    } finally {
      setClerkLine(null);
    }
  }, [setStatus]);

  const speakJudge = useCallback(async (line: string, controller: AbortController, allowRuling = false) => {
    if (controller.signal.aborted || (!allowRuling && (phaseRef.current === "ruling" || phaseRef.current === "finished"))) return;
    addEntry({ speaker: "judge", text: line, at: Date.now() });
    setStreamingReply(line);
    setStatus("judge-speaking", "The court speaks");
    try { await judgeRef.current?.say(line, { voice: judgeVoice }); } catch { /* The written turn remains on record. */ }
    setStreamingReply("");
  }, [addEntry, judgeVoice, setStatus]);

  const judgeTurn = useCallback(async (target: string, opening: boolean, controller: AbortController) => {
    const currentProblem = useSession.getState().problem;
    if (!currentProblem || !isCurrent(controller, "hearing")) return false;
    setStatus("thinking", "The bench considers…");
    const started = Date.now();
    let reply = opening
      ? `Counsel for the ${target}, please make your opening submission.`
      : `Counsel for the ${target}, please address the point just made.`;
    try {
      const res = await fetch("/api/judge", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]),
        body: JSON.stringify({
          sectorId, difficulty, scope: sessionId,
          citedCases: useSession.getState().citedCases,
          problem: currentProblem,
          transcript: useSession.getState().transcript,
          turnTo: { side: target, opening },
        }),
      });
      if (!res.ok) throw new Error("Bench turn unavailable");
      const data = await res.json();
      if (typeof data.reply === "string" && data.reply.trim()) reply = data.reply.replaceAll(HEAR_OPPOSING, "").trim();
      if (Array.isArray(data.authorities)) addAuthorities(data.authorities);
      setLatency(Date.now() - started);
    } catch { /* The bench still hands over in the scheduled order. */ }
    if (!isCurrent(controller, "hearing")) return false;
    await speakJudge(reply, controller);
    return isCurrent(controller, "hearing");
  }, [sectorId, difficulty, sessionId, addAuthorities, setLatency, setStatus, speakJudge]);

  const fetchOpposing = useCallback(async (controller: AbortController, closing = false) => {
    const currentProblem = useSession.getState().problem;
    if (!currentProblem || controller.signal.aborted) return false;
    const role = opposingRole(currentProblem);
    const opening = !useSession.getState().transcript.some((turn) => turn.speaker === "opposing");
    setOpposingPending(true);
    setStatus("thinking", `Counsel for the ${role} prepares to speak…`);
    let text = "";
    try {
      const started = Date.now();
      const res = await fetch("/api/opposing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]),
        body: JSON.stringify({
          sectorId, difficulty, scope: sessionId, problem: currentProblem,
          transcript: useSession.getState().transcript,
          phase: closing ? "closing-prayers" : undefined,
        }),
      });
      if (!res.ok) throw new Error("Submission unavailable");
      const data = await res.json();
      if (typeof data.submission !== "string" || !data.submission.trim()) throw new Error("Empty submission");
      if (Array.isArray(data.authorities)) addAuthorities(data.authorities);
      text = data.submission.trim();
      await pause(Math.max(0, SUBMISSION_GAP_MS - (Date.now() - started)));
    } catch {
      text = opposingFallback(currentProblem, opening);
      if (opening) text = opposingOpening(currentProblem, role, text);
      if (closing) text += ` I pray that the ${currentProblem.proceeding?.includes("appeal") ? "appeal be dismissed" : "relief sought by the other side be refused"}.`;
    }
    if (controller.signal.aborted || (closing ? phaseRef.current !== "closing-opponent" : phaseRef.current !== "hearing")) {
      setOpposingPending(false);
      return false;
    }
    addEntry({ speaker: "opposing", text, at: Date.now() });
    setStreamingReply(text);
    setStatus("counsel-speaking", `Counsel for the ${role} submits`);
    try { await speakAloud(text, RESPONDENT_VOICE, controller.signal); } catch { /* The transcript still advances. */ }
    setStreamingReply("");
    setOpposingPending(false);
    return !controller.signal.aborted && (closing ? phaseRef.current === "closing-opponent" : phaseRef.current === "hearing");
  }, [sectorId, difficulty, sessionId, addAuthorities, addEntry, setOpposingPending, setStatus]);

  const finishHearing = useCallback(async () => {
    const currentProblem = useSession.getState().problem;
    if (!currentProblem || verdictRecordedRef.current || phaseRef.current === "finished" || phaseRef.current === "ruling") return;
    abortControllerRef.current?.abort();
    abortAllSpeech();
    judgeRef.current?.stop();
    setOpposingPending(false);
    try { recRef.current?.abort(); } catch { /* A recognizer may already be closed. */ }
    recRef.current = null;
    const controller = new AbortController();
    abortControllerRef.current = controller;
    changePhase("ruling");
    setInterim("");
    setStatus("thinking", "The bench prepares its verdict…");
    await pause(7000);
    if (controller.signal.aborted) return;
    await speakClerk(CLERK_VERDICT_ANNOUNCEMENT, controller);
    if (controller.signal.aborted) return;
    let ruling = deadlineVerdict(currentProblem);
    try {
      const res = await fetch("/api/judge", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]),
        body: JSON.stringify({
          sectorId, difficulty, scope: sessionId,
          citedCases: useSession.getState().citedCases,
          problem: currentProblem,
          transcript: useSession.getState().transcript,
          phase: "closing-ruling",
        }),
      });
      if (res.ok) {
        const data = await res.json();
        if (typeof data.reply === "string" && data.reply.trim()) ruling = data.reply.trim();
        if (Array.isArray(data.authorities)) addAuthorities(data.authorities);
      }
    } catch { /* A provider outage uses the record-based fallback. */ }
    if (controller.signal.aborted) return;
    verdictRecordedRef.current = true;
    addEntry({ speaker: "judge", text: ruling, at: Date.now() });
    setStreamingReply(ruling);
    setStatus("judge-speaking", "The court delivers its verdict");
    try { await judgeRef.current?.say(ruling, { voice: judgeVoice }); } catch { /* The written verdict is final. */ }
    setStreamingReply("");
    if (!controller.signal.aborted) await speakClerk(CLERK_RISE, controller);
    if (controller.signal.aborted) return;
    changePhase("finished");
    setStatus("idle", "The session has adjourned. Review your record.");
    busyRef.current = false;
  }, [sectorId, difficulty, sessionId, addAuthorities, addEntry, changePhase, judgeVoice, setOpposingPending, setStatus, speakClerk]);

  const inviteClosing = useCallback(async (controller: AbortController, role: string) => {
    if (controller.signal.aborted) return;
    await speakJudge(`Counsel for the ${role}, please make your closing submission and state the order you seek.`, controller);
    if (!controller.signal.aborted) setStatus("idle", `Closing submission for the ${role}`);
  }, [speakJudge, setStatus]);

  const closeOpponent = useCallback(async () => {
    const currentProblem = useSession.getState().problem;
    if (!currentProblem || phaseRef.current === "ruling" || phaseRef.current === "finished") return;
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    changePhase("closing-opponent");
    busyRef.current = true;
    await inviteClosing(controller, opposingRole(currentProblem));
    if (!controller.signal.aborted) await fetchOpposing(controller, true);
    busyRef.current = false;
    if (!controller.signal.aborted) await finishHearing();
  }, [changePhase, inviteClosing, fetchOpposing, finishHearing]);

  const beginClosing = useCallback(async () => {
    const currentProblem = useSession.getState().problem;
    if (!currentProblem || phaseRef.current !== "hearing" || busyRef.current) return;
    busyRef.current = true;
    const studentFirst = currentProblem.side === proceedingFor(currentProblem).roles[0];
    if (!studentFirst) {
      const controller = new AbortController();
      abortControllerRef.current = controller;
      changePhase("closing-opponent");
      await inviteClosing(controller, opposingRole(currentProblem));
      if (!controller.signal.aborted) await fetchOpposing(controller, true);
      if (controller.signal.aborted) return;
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;
    changePhase("closing-user");
    await inviteClosing(controller, currentProblem.side);
    if (!controller.signal.aborted) {
      busyRef.current = false;
      setStatus("idle", "Your closing submission is due");
    }
  }, [changePhase, inviteClosing, fetchOpposing, setStatus]);

  const beginCourt = useCallback(async () => {
    const currentProblem = useSession.getState().problem;
    if (!currentProblem || phaseRef.current !== "ready" || busyRef.current) return;
    unlockAudio();
    busyRef.current = true;
    startedAtMsRef.current = Date.now();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    changePhase("hearing");
    await speakClerk(clerkOpening(currentProblem), controller);
    if (!isCurrent(controller, "hearing")) return;
    const studentFirst = currentProblem.side === proceedingFor(currentProblem).roles[0];
    if (studentFirst) {
      await judgeTurn(currentProblem.side, true, controller);
    } else {
      await judgeTurn(opposingRole(currentProblem), true, controller);
      if (isCurrent(controller, "hearing")) await fetchOpposing(controller);
      if (isCurrent(controller, "hearing")) await judgeTurn(currentProblem.side, true, controller);
    }
    busyRef.current = false;
    if (isCurrent(controller, "hearing")) {
      if (closingDueRef.current) await beginClosing();
      else setStatus("idle", "Your submission is due");
    }
  }, [changePhase, speakClerk, judgeTurn, fetchOpposing, beginClosing, setStatus]);

  const handleUtterance = useCallback(async (text: string) => {
    if (!(["hearing", "closing-user"] as HearingPhase[]).includes(phaseRef.current) || busyRef.current || !text.trim()) return;
    if (text.trim().split(/\s+/).length < 2) {
      setInterim("");
      setStatus("idle", "The court did not catch that — please speak again");
      return;
    }
    const closing = phaseRef.current === "closing-user";
    busyRef.current = true;
    setInterim("");
    addEntry({ speaker: "counsel", text: text.trim(), at: Date.now() });
    queueMicrotask(() => {
      const [mention] = detectCaseMentions(text);
      if (mention) setMention({ raw: mention.raw, name: mention.name, year: mention.year });
    });
    if (closing) {
      const currentProblem = useSession.getState().problem;
      if (currentProblem?.side === proceedingFor(currentProblem).roles[0]) await closeOpponent();
      else await finishHearing();
      return;
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const otherOpened = useSession.getState().transcript.some((turn) => turn.speaker === "opposing");
    if (await judgeTurn(otherRole, !otherOpened, controller)) {
      if (await fetchOpposing(controller)) await judgeTurn(useSession.getState().problem?.side ?? "appellant", false, controller);
    }
    busyRef.current = false;
    if (isCurrent(controller, "hearing")) {
      if (closingDueRef.current) await beginClosing();
      else setStatus("idle", "Your submission is due");
    }
  }, [addEntry, setMention, setStatus, closeOpponent, finishHearing, judgeTurn, fetchOpposing, beginClosing, otherRole]);
  useEffect(() => { handleUtteranceRef.current = handleUtterance; }, [handleUtterance]);

  useEffect(() => {
    if (hearingPhase === "ready" || hearingPhase === "finished") return;
    const checkClock = () => {
      const age = Date.now() - startedAtMsRef.current;
      setElapsed(Math.min(age, STUDENT_SITTING_MS));
      if (age >= STUDENT_CLOSING_AT_MS) closingDueRef.current = true;
    };
    checkClock();
    const timer = window.setInterval(checkClock, 500);
    return () => window.clearInterval(timer);
  }, [hearingPhase]);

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
          {hearingPhase !== "ready" && (
            <span className="rounded border border-amber-800/60 px-2 py-1 text-xs tabular-nums text-amber-300" aria-label="Fifteen minute court guide" title="Guide only: the hearing continues until the verdict is complete">
              {String(Math.floor(Math.max(0, STUDENT_SITTING_MS - elapsed) / 60_000)).padStart(2, "0")}:{String(Math.floor((Math.max(0, STUDENT_SITTING_MS - elapsed) % 60_000) / 1000)).padStart(2, "0")}
            </span>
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
        activity={clerkLine ? "Clerk" : status === "judge-speaking" ? "Judge" : status === "counsel-speaking" ? `Counsel for ${otherRole}` : status === "thinking" ? "Bench preparing" : status === "listening" ? "Listening" : undefined}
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
          {(clerkLine || interim || busy || status === "loading-avatar") && (
            <div className="absolute inset-x-0 bottom-24 flex justify-center px-6">
              <div className="max-h-40 max-w-xl overflow-y-auto rounded-lg bg-black/60 px-4 py-2 text-center text-sm text-stone-200 backdrop-blur">
                {clerkLine ? <ReadingGuide>{clerkLine}</ReadingGuide>
                  : status === "judge-speaking" || status === "counsel-speaking"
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
            {hearingPhase === "ready" ? (
              <button
                onClick={() => void beginCourt()}
                disabled={!problem || busy}
                className="rounded-full bg-amber-500 px-6 py-4 text-sm font-medium text-stone-950 hover:bg-amber-400 disabled:opacity-40"
              >
                Call court to order
              </button>
            ) : hearingPhase === "finished" ? (
              <Link href={`/session/${sessionId}/review`} className="rounded-full bg-amber-500 px-6 py-4 text-sm font-medium text-stone-950 hover:bg-amber-400">
                Review this hearing
              </Link>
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
            {micAvailable && (hearingPhase === "hearing" || hearingPhase === "closing-user") && (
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
