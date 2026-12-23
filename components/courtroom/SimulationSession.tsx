"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useSession, type Speaker, type TranscriptEntry } from "@/lib/store";
import { hearingBody, proceedingFor, type PartyRole } from "@/lib/moot";
import { LAW_SECTORS } from "@/lib/sectors";
import { DIFFICULTIES } from "@/lib/difficulty";
import { HEAR_OPPOSING, type CourtPhase, type CounselPhase, type MootProblem, type SessionDifficulty } from "@/lib/llm/judge";
import { JudgeAvatar, type JudgeAvatarHandle } from "@/components/courtroom/JudgeAvatar";
import {
  BriefPanel,
  InsightsPanel,
  MatterOverlay,
  RecordPanel,
} from "@/components/insights/InsightsPanel";
import { MobileSessionNav, type MobileSessionTab } from "./MobileSessionNav";
import { previousMoot, saveSession } from "@/lib/history";
import { newId } from "@/lib/ids";
import type { Authority } from "@/lib/coach/types";
import { ReadingGuide } from "./ReadingGuide";
import { abortAllSpeech, prefetchSpeech, SENTENCE_PAUSE_MS, speakAloud, speechRetryDelay, speechSegments, unlockAudio } from "@/lib/voice/tts";
import { RESPONDENT_VOICE } from "@/lib/voice/respondent";

/**
 * A watched moot: the bench and counsel for both sides argue the problem end
 * to end while the student listens. Everything is spoken aloud — the whole
 * point is to hear how an exchange of submissions actually sounds, before
 * ever standing up.
 */

type BenchSpeaker = "judge" | "first" | "second";
/** The bench, the two advocates, and the clerk who opens and closes the court. */
type CourtVoice = BenchSpeaker | "clerk";

const VOICES: Record<CourtVoice, string> = {
  judge: "frost",
  first: "baobab",
  second: RESPONDENT_VOICE,
  clerk: "godfrey",
};

// The advocate invents their own name in the opening, so the sitting has to
// tell the model which voice will speak it: a female voice must introduce a
// woman and a male voice a man, or the courtroom visibly mismatches.
const VOICE_GENDER: Record<CourtVoice, "male" | "female"> = {
  judge: "male",
  first: "male",
  second: "female",
  clerk: "male",
};

/**
 * How long a sitting may run before the court rises: ten minutes, with the
 * final stretch reserved for closing prayers and the court's ruling
 * (CLOSING_MS). Sized so a full course of brief exchanges fits even when a
 * provider is slow on a turn or two.
 */
const SITTING_MS = 600_000;
/**
 * How long before the rise the closing sequence begins: the bench invites
 * closing submissions, each side asks for its prayers, and the court rules.
 */
const CLOSING_MS = 180_000;
const MAX_TURNS = 28;
// Leave a short beat once the previous speaker has finished.
const TURN_GAP_MS = 1400;
const VERDICT_PAUSE_MS = 7000;
const AUDIO_UNAVAILABLE = "Audio is unavailable for this turn. The hearing continues in the transcript.";

const OPENING_RUN: BenchSpeaker[] = [
  "first", "judge", "first", "judge", "second", "judge", "second", "judge",
];
const REPLY_CYCLE: BenchSpeaker[] = ["first", "judge", "second", "judge"];
const OPENING_STEPS = new Set([0, 4]);

const scheduledSpeaker = (step: number): BenchSpeaker =>
  step < OPENING_RUN.length
    ? OPENING_RUN[step]
    : REPLY_CYCLE[(step - OPENING_RUN.length) % REPLY_CYCLE.length];

function clerkOpening(problem: MootProblem): string {
  const title = problem.title.trim().replace(/[.!?]+$/, "");
  const firstFact = problem.facts.replace(/\s+/g, " ").trim().split(/(?<=[.!?])\s+/)[0];
  const factWords = firstFact?.split(/\s+/).length ?? 0;
  const summary = factWords >= 6 && factWords <= 32
    ? firstFact.replace(/[.!?]+$/, "")
    : `The key issue is: ${problem.issues[0]?.trim().replace(/[.!?]+$/, "") || "the dispute set out in the brief"}`;
  return `All rise. The ${hearingBody(problem)} is in session. Before the ${hearingBody(problem)} is ${title}. ${summary}.`;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type TurnResult = {
  text: string;
  /** The bundle that grounded this turn, merged into the authorities panel. */
  authorities: Authority[];
};

async function fetchTurn(opts: {
  speaker: BenchSpeaker;
  sectorId: string;
  difficulty: SessionDifficulty;
  problem: MootProblem;
  transcript: TranscriptEntry[];
  scope: string;
  signal: AbortSignal;
  phase?: CourtPhase | CounselPhase;
  /** Watched moot: how this judge intervention fits the order of address. */
  turnTo?: { side: PartyRole; opening?: boolean };
  holdOpposing?: boolean;
}): Promise<TurnResult | null> {
  const { speaker, sectorId, difficulty, problem, transcript, scope, phase, turnTo, holdOpposing } = opts;
  const signal = AbortSignal.any([opts.signal, AbortSignal.timeout(45_000)]);
  try {
    if (speaker === "judge") {
      const res = await fetch("/api/judge", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        signal,
        body: JSON.stringify({
          sectorId,
          difficulty,
          scope,
          problem,
          phase,
          turnTo,
          holdOpposing,
          transcript: transcript.slice(-20),
        }),
      });
      if (!res.ok) return null;
      const data = await res.json();
      const reply = typeof data.reply === "string" ? data.reply.trim() : "";
      const authorities = Array.isArray(data.authorities) ? data.authorities : [];
      return reply ? { text: reply, authorities } : null;
    }
    const res = await fetch("/api/counsel", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal,
      body: JSON.stringify({
        sectorId,
        side: proceedingFor(problem).roles[speaker === "first" ? 0 : 1],
        difficulty,
        scope,
        problem,
        phase: phase === "closing-prayers" || phase === "opening" ? phase : undefined,
        introduceMatter: speaker === "first" && phase === "opening",
        voiceGender: VOICE_GENDER[speaker],
        transcript: transcript.slice(-14),
      }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    const submission = typeof data.submission === "string" ? data.submission.trim() : "";
    const authorities = Array.isArray(data.authorities) ? data.authorities : [];
    return submission ? { text: submission, authorities } : null;
  } catch {
    return null;
  }
}

export function SimulationSession({
  sessionId,
  sectorId,
  difficulty = "moderate",
}: {
  sessionId: string;
  sectorId: string;
  difficulty?: SessionDifficulty;
}) {
  const router = useRouter();
  const judgeRef = useRef<JudgeAvatarHandle>(null);
  const ctlRef = useRef<AbortController | null>(null);
  const runningRef = useRef(false);
  const startedAtRef = useRef<number | null>(null);

  const problem = useSession((s) => s.problem);
  const problemError = useSession((s) => s.problemError);
  const problemErrorReason = useSession((s) => s.problemErrorReason);
  const problemNonce = useSession((s) => s.problemNonce);
  const retryProblem = useSession((s) => s.retryProblem);
  const transcript = useSession((s) => s.transcript);
  const startSession = useSession((s) => s.startSession);
  const setProblem = useSession((s) => s.setProblem);
  const setProblemError = useSession((s) => s.setProblemError);
  const addEntry = useSession((s) => s.addEntry);
  const addAuthorities = useSession((s) => s.addAuthorities);
  const setStatus = useSession((s) => s.setStatus);

  const [phase, setPhase] = useState<"idle" | "running" | "finished" | "error">("idle");
  const [currentSpeaker, setCurrentSpeaker] = useState<BenchSpeaker | null>(null);
  const [subtitle, setSubtitle] = useState("");
  const [elapsed, setElapsed] = useState(0);
  const [readTurn, setReadTurn] = useState<(() => void) | null>(null);
  const [retryTurn, setRetryTurn] = useState<(() => void) | null>(null);
  const [notice, setNotice] = useState("");
  const [verdictPause, setVerdictPause] = useState(false);
  // The line the clerk is speaking, shown while his voice is heard. He opens
  // the sitting and announces its close; the rest of the court never uses it.
  const [clerkLine, setClerkLine] = useState<string | null>(null);
  /** Which room the phone is looking at; desktop renders the rails at once. */
  const [mobileTab, setMobileTab] = useState<MobileSessionTab>("court");
  const [visitedBrief, setVisitedBrief] = useState(false);

  // "idle" is overloaded: it means loading until the brief lands, ready after.
  const phaseKey =
    phase === "idle" ? (problem ? "ready" : "loading") : phase;

  useLayoutEffect(() => {
    startSession(sessionId, sectorId, difficulty);
  }, [sessionId, sectorId, difficulty, startSession]);

  // Settle the brief, with the same retry the benches use. Each failure the
  // provider reports as a quota problem stops the loop — retrying a rate
  // limit in a tight loop only digs the hole deeper.
  useEffect(() => {
    if (problem) return;
    let cancelled = false;
    let reason = "";
    const ctl = new AbortController();
    (async () => {
      setPhase("idle");
      for (let attempt = 0; attempt < 3 && !cancelled; attempt++) {
        if (attempt > 0) await sleep(800 * attempt);
        try {
          const res = await fetch("/api/problem", {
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
            // A slow success can land after the watchdog has already put the
            // screen into its error state; clear that too.
            setPhase((current) => (current === "error" ? "idle" : current));
            return;
          }
          reason = data.reason ?? "";
          if (data.quota) break;
        } catch {
          if (cancelled) return;
        }
      }
      if (!cancelled) {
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
            setPhase("idle");
            return;
          }
        } catch {
          // Keep the original error and offer manual retry.
        }
      }
      if (!cancelled) {
        setProblemError(true, reason);
        setPhase("error");
      }
    })();
    return () => {
      cancelled = true;
      ctl.abort();
    };
    // problemNonce re-runs this after the student asks for the brief again.
  }, [problem, sectorId, sessionId, difficulty, problemNonce, setProblem, setProblemError]);

  // A phone can suspend this request when the page is backgrounded. After a
  // minute without a brief, stop pretending it is still coming.
  useEffect(() => {
    if (problem || problemError) return;
    const t = setTimeout(() => {
      const s = useSession.getState();
      if (s.sessionId === sessionId && !s.problem && !s.problemError) {
        s.setProblemError(true, "The brief did not arrive. Draw it up again.");
        setPhase("error");
      }
    }, 50_000);
    return () => clearTimeout(t);
  }, [problem, problemError, sessionId]);

  // Returning from another app or a dropped connection: ask again if the
  // brief is still missing — the old request may have been suspended.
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

  useEffect(() => {
    // Read post-reset state: at mount this effect can run with the previous
    // session's transcript still in the closure.
    const s = useSession.getState();
    if (s.sessionId !== sessionId || s.transcript.length === 0) return;
    saveSession({
      id: sessionId,
      sectorId,
      difficulty,
      startedAt: (startedAtRef.current ??= Date.now()),
      updatedAt: Date.now(),
      problemTitle: s.problem?.title ?? null,
      problem: s.problem,
      watching: true,
      transcript: s.transcript,
      debrief: null,
    });
  }, [transcript, sessionId, sectorId, difficulty]);

  useEffect(
    () => () => {
      runningRef.current = false;
      ctlRef.current?.abort();
      abortAllSpeech();
    },
    []
  );

  const speak = useCallback(async (speaker: "clerk", text: string) => {
    const signal = ctlRef.current?.signal;
    if (!signal || signal.aborted) return;
    const lines = speechSegments(text, VOICES[speaker]);
    for (const [index, line] of lines.entries()) {
      if (signal.aborted) return;
      if (lines[index + 1]) prefetchSpeech(lines[index + 1], VOICES[speaker]);
      let played = await speakAloud(line, VOICES[speaker], signal);
      if (!played && !signal.aborted) {
        await sleep(300);
        played = await speakAloud(line, VOICES[speaker], signal);
      }
      if (!played && !signal.aborted) setNotice((current) => current || AUDIO_UNAVAILABLE);
      else if (played) setNotice((current) => current === AUDIO_UNAVAILABLE ? "" : current);
      if (lines[index + 1]) await sleep(SENTENCE_PAUSE_MS);
    }
  }, []);

  const riseEarly = () => {
    runningRef.current = false;
    ctlRef.current?.abort();
    abortAllSpeech();
    judgeRef.current?.stop();
    setCurrentSpeaker(null);
    setClerkLine(null);
    setVerdictPause(false);
    setPhase("finished");
    setStatus("idle");
  };

  const callToOrder = async () => {
    if (!problem || runningRef.current) return;
    unlockAudio();
    runningRef.current = true;
    setPhase("running");
    setNotice("");
    setVerdictPause(false);
    const ctl = new AbortController();
    ctlRef.current = ctl;
    const t0 = Date.now();
    const roles = proceedingFor(problem).roles;
    const openingLine = clerkOpening(problem);
    const closingLine = "All rise.";

    // A failed closing remains pending. The user can retry after an outage or rise early.
    const waitForRetry = async (message: string, readingMs = 0) => {
      if (ctl.signal.aborted) return;
      setNotice(message);
      const read = await new Promise<boolean>((resolve) => {
        const finish = (read: boolean) => {
          clearTimeout(timer);
          ctl.signal.removeEventListener("abort", retry);
          resolve(read);
        };
        const retry = () => finish(false);
        const timer = readingMs ? setTimeout(() => finish(true), readingMs) : undefined;
        ctl.signal.addEventListener("abort", retry, { once: true });
        if (!readingMs) setRetryTurn(() => retry);
        if (readingMs) setReadTurn(() => () => finish(true));
      });
      setRetryTurn(null);
      setReadTurn(null);
      setNotice("");
      return read;
    };

    let fails = 0;
    let retried = false;
    let failedStepAttempts = 0;
    // How many exchanges of the ordered schedule have been spoken (or skipped).
    let mainStep = 0;

    // The bench hears each party’s closing submissions before ruling.
    const closingPlan: { speaker: BenchSpeaker; phase: CourtPhase }[] = [
      { speaker: "judge", phase: "closing-invite-first" },
      { speaker: "first", phase: "closing-prayers" },
      { speaker: "judge", phase: "closing-invite-second" },
      { speaker: "second", phase: "closing-prayers" },
      { speaker: "judge", phase: "closing-ruling" },
    ];
    let closing = -1;
    let verdictAnnounced = false;

    // The next turn is fetched while the current one is still speaking: its
    // text is the one thing synthesis cannot warm in advance. The result is
    // consumed only if the schedule still points at the same step.
    let pendingTurn: {
      closing: number;
      mainStep: number;
      result: Promise<TurnResult | null>;
    } | null = null;

    const planTurn = (closingIndex: number, mainIndex: number) => {
      if (closingIndex >= 0) {
        const step = closingPlan[closingIndex];
        return step ? { speaker: step.speaker, phase: step.phase } : null;
      }
      const speaker = scheduledSpeaker(mainIndex);
      let phase: CourtPhase | CounselPhase | undefined;
      // A side's first words are its formal opening.
      if (OPENING_STEPS.has(mainIndex)) phase = "opening";
      let turnTo: { side: PartyRole; opening?: boolean } | undefined;
      let holdOpposing: boolean | undefined;
      // A judge intervention must also fit the order of address: tell the
      // bench whether it hands over after speaking, and to whom.
      if (speaker === "judge") {
        const next = scheduledSpeaker(mainIndex + 1);
        const prev = scheduledSpeaker(mainIndex - 1);
        if (next !== "judge" && next !== prev) {
          turnTo = { side: roles[next === "first" ? 0 : 1], opening: OPENING_STEPS.has(mainIndex + 1) };
        } else if (next !== "judge") {
          holdOpposing = true;
        }
      }
      return { speaker, phase, turnTo, holdOpposing };
    };

    const warmTurn = (turn: TurnResult | null, speaker: BenchSpeaker) => {
      if (turn && !ctl.signal.aborted) {
        const text = turn.text.replace(HEAR_OPPOSING, "").trim();
        if (text) prefetchSpeech(text, VOICES[speaker]);
      }
      return turn;
    };
    const openingTurn = planTurn(-1, 0)!;
    pendingTurn = {
      closing: -1,
      mainStep: 0,
      result: fetchTurn({ ...openingTurn, sectorId, difficulty, problem, transcript: [], scope: sessionId, signal: ctl.signal })
        .then(turn => warmTurn(turn, openingTurn.speaker)),
    };
    setClerkLine(openingLine);
    try {
      await speak("clerk", openingLine);
    } catch (err) {
      console.warn("Clerk audio failed:", err);
    }
    setClerkLine(null);
    if (!runningRef.current) return;

    while (!ctl.signal.aborted) {
      // Finish the opening exchange and any handover to the second advocate before closing.
      const canBeginClosing = mainStep > 4 && scheduledSpeaker(mainStep) !== "second";
      if (closing === -1 && canBeginClosing && (Date.now() - t0 >= SITTING_MS - CLOSING_MS || mainStep >= MAX_TURNS)) {
        closing = 0;
        retried = false;
      }
      if (closing >= closingPlan.length) break;

      if (closing === closingPlan.length - 1 && !verdictAnnounced) {
        const announcement = `The court has heard both sides' closing submissions. The judge will now deliver the final verdict.`;
        setCurrentSpeaker(null);
        setSubtitle("");
        setVerdictPause(true);
        await sleep(VERDICT_PAUSE_MS);
        setVerdictPause(false);
        if (ctl.signal.aborted || !runningRef.current) break;
        setClerkLine(announcement);
        try {
          await speak("clerk", announcement);
        } catch (err) {
          console.warn("Verdict announcement audio failed:", err);
        }
        setClerkLine(null);
        if (ctl.signal.aborted || !runningRef.current) break;
        verdictAnnounced = true;
      }

      const handoverStarted = Date.now();
      const plan = planTurn(closing, mainStep);
      if (!plan) break;
      const { speaker, phase } = plan;
      setCurrentSpeaker(speaker);
      setSubtitle("");
      setNotice((current) => current === AUDIO_UNAVAILABLE ? "" : current);

      // Consume the turn fetched during the previous speech when it still
      // matches this step; otherwise ask now.
      let fetched: Promise<TurnResult | null>;
      if (
        pendingTurn &&
        pendingTurn.closing === closing &&
        pendingTurn.mainStep === mainStep
      ) {
        fetched = pendingTurn.result;
      } else {
        fetched = fetchTurn({
          ...plan,
          sectorId,
          difficulty,
          problem,
          transcript: useSession.getState().transcript,
          scope: sessionId,
          signal: ctl.signal,
        });
      }
      pendingTurn = null;
      const turn = await fetched;
      if (ctl.signal.aborted) break;
      const clean = turn?.text.replace(HEAR_OPPOSING, "").trim();
      if (!turn || !clean) {
        if (closing >= 0 || speaker === "second") {
          failedStepAttempts++;
          if (failedStepAttempts < 3) await sleep(900 * failedStepAttempts);
          else await waitForRetry("This turn could not be prepared. Retry to continue from here.");
          continue;
        }
        if (++fails >= 3) {
          if (useSession.getState().transcript.length) {
            closing = 0;
            retried = false;
            continue;
          }
          setNotice("The sitting ended early — the court could not be reached.");
          break;
        }
        if (!retried) {
          retried = true;
          await sleep(1500);
          continue;
        }
        retried = false;
        mainStep++;
        continue;
      }
      fails = 0;
      retried = false;
      failedStepAttempts = 0;

      // Both sides' bundles build the authorities panel as the hearing runs.
      if (turn.authorities.length) addAuthorities(turn.authorities);

      setSubtitle(clean);
      addEntry({
        speaker: (speaker === "judge"
          ? "judge"
          : roles[speaker === "first" ? 0 : 1] === problem.side
            ? "counsel"
            : "opposing") as Speaker,
        text: clean,
        at: Date.now(),
      });
      // Warm the next turn while this one is spoken. The model's answer and
      // the next speaker's first clip then land during the current speech,
      // so the pause at the full stop that ends this turn stays short.
      if (
        runningRef.current &&
        (closing >= 0 || (mainStep + 1 < MAX_TURNS && Date.now() - t0 < SITTING_MS - CLOSING_MS - 15_000))
      ) {
        const nextClosing: number = closing >= 0 ? closing + 1 : -1;
        const nextStep: number = closing >= 0 ? mainStep : mainStep + 1;
        const next = planTurn(nextClosing, nextStep);
        if (next) {
          const result = fetchTurn({
            ...next,
            sectorId,
            difficulty,
            problem,
            transcript: useSession.getState().transcript,
            scope: sessionId,
            signal: ctl.signal,
          }).then(turn => warmTurn(turn, next.speaker));
          pendingTurn = { closing: nextClosing, mainStep: nextStep, result };
        }
      }
      // A deliberate beat before every turn, so one speaker's tail can
      // never bleed into the next speaker's opening. The next turn has
      // already been fetched and warmed above, so this costs only room tone.
      await sleep(Math.max(0, TURN_GAP_MS - (Date.now() - handoverStarted)));
      if (!runningRef.current) break;
      // Deliver one sentence at a time for every speaker. A partly delivered
      // paragraph must not count as a complete turn when a later clip fails.
      const lines = speechSegments(clean, VOICES[speaker]);
      for (const [index, line] of lines.entries()) {
        if (lines[index + 1]) prefetchSpeech(lines[index + 1], VOICES[speaker]);
        let played = false;
        for (let attempt = 0; attempt < 2 && !ctl.signal.aborted; attempt++) {
          if (speechRetryDelay(VOICES[speaker]) > 0) break;
          try {
            if (speaker === "judge") {
              if (!judgeRef.current) throw new Error("Judge audio unavailable");
              await judgeRef.current.say(line, { voice: VOICES.judge, requirePlayback: true });
              played = true;
            } else {
              played = await speakAloud(line, VOICES[speaker], ctl.signal);
            }
            if (played) break;
          } catch (err) {
            console.warn("Simulation TTS failed:", err);
          }
          if (attempt === 0 && !ctl.signal.aborted) await sleep(600);
        }
        if (ctl.signal.aborted) break;
        if (!played) {
          const readingMs = Math.min(10_000, Math.max(3_500, line.split(/\s+/).length * 260));
          await waitForRetry("Audio is unavailable. Read this sentence in the transcript; the hearing will continue.", readingMs);
        }
        if (lines[index + 1]) await sleep(SENTENCE_PAUSE_MS);
      }
      if (ctl.signal.aborted) break;
      if (closing === -1) mainStep++;
      if (closing >= 0) {
        closing++;
        if (phase === "closing-ruling") {
          setNotice("This session is adjourned.");
          break;
        }
      }
    }

    // The clerk closes the court in the same voice that opened it. "Rise
    // early" clears the flag first, so an interrupted sitting rises in
    // silence rather than waiting out the announcement.
    if (runningRef.current) {
      setSubtitle("");
      setCurrentSpeaker(null);
      setClerkLine(closingLine);
      try {
        await speak("clerk", closingLine);
      } catch {
        // The sitting is over either way; the notice still shows the rise.
      }
      setClerkLine(null);
    }

    runningRef.current = false;
    setCurrentSpeaker(null);
    setVerdictPause(false);
    setPhase("finished");
  };

  useEffect(() => {
    if (phaseKey !== "running") return;
    const started = Date.now();
    const timer = setInterval(() => setElapsed(Date.now() - started), 500);
    return () => clearInterval(timer);
  }, [phaseKey]);

  const remaining = Math.max(0, SITTING_MS - elapsed);
  const countdown = `${Math.floor(remaining / 60_000)}:${String(
    Math.floor((remaining % 60_000) / 1000)
  ).padStart(2, "0")}`;
  const preparingLine = phaseKey === "running" && !clerkLine && !retryTurn && !readTurn
    ? verdictPause
      ? "The bench considers its decision…"
      : currentSpeaker && !subtitle
        ? currentSpeaker === "judge"
          ? "The bench considers the submission…"
          : `Counsel for the ${proceedingFor(problem).roles[currentSpeaker === "first" ? 0 : 1]} prepares a submission…`
        : null
    : null;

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
          <select
            value={sectorId}
            onChange={(e) =>
              router.push(
                `/session/${newId()}?mode=simulate&sector=${e.target.value}&difficulty=${difficulty}`
              )
            }
            disabled={phase === "running"}
            aria-label="Area of law"
            title="Choose the branch of law to watch"
            className="min-w-0 max-w-[9.5rem] rounded-md border border-stone-700 bg-stone-900 px-2 py-1 text-xs text-stone-300 hover:border-stone-500 focus:outline-none disabled:opacity-50 sm:max-w-none sm:text-sm"
          >
            {LAW_SECTORS.map((s) => (
              <option key={s.id} value={s.id}>
                {s.emoji} {s.name}
              </option>
            ))}
          </select>
          <select
            value={difficulty}
            onChange={(event) => router.push(`/session/${newId()}?mode=simulate&sector=${encodeURIComponent(sectorId)}&difficulty=${event.target.value}`)}
            disabled={phase === "running"}
            aria-label="Simulation difficulty"
            title="Choose the difficulty before calling the court to order"
            className="max-w-[6.5rem] rounded-md border border-stone-700 bg-stone-900 px-1.5 py-1 text-xs text-stone-300 disabled:opacity-50 sm:max-w-none sm:text-sm"
          >
            {DIFFICULTIES.map((option) => <option key={option.id} value={option.id}>{option.icon} {option.label}</option>)}
          </select>
          <span className="hidden shrink-0 rounded-full border border-sky-800/60 bg-sky-950/40 px-2 py-0.5 text-xs text-sky-300 sm:inline-flex">
            🎭 Simulation
          </span>
          {phase === "running" && (
            <span className="shrink-0 font-mono text-xs tabular-nums text-stone-500">
              {countdown}
              <span className="hidden sm:inline"> left</span>
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {phase === "running" && (
            <button
              onClick={riseEarly}
              className="rounded-md border border-stone-700 px-2.5 py-1.5 text-xs text-stone-300 hover:border-rose-700/60 hover:text-rose-300 sm:px-3 sm:py-1"
            >
              Rise early
            </button>
          )}
          {transcript.length > 0 && phase !== "running" && (
            <Link
              href={`/session/${sessionId}/review`}
              className="rounded-md border border-stone-700 px-2.5 py-1.5 text-xs text-stone-300 hover:border-amber-600/60 hover:text-amber-300 sm:px-3 sm:py-1"
            >
              Read the record
            </Link>
          )}
        </div>
      </header>

      <MobileSessionNav
        active={mobileTab}
        onChange={(tab) => { if (tab === "brief") setVisitedBrief(true); setMobileTab(tab); }}
        recordCount={transcript.length}
        activity={clerkLine ? "Clerk" : verdictPause ? "Bench considers" : preparingLine ? (currentSpeaker === "judge" ? "Bench considers" : "Counsel prepares") : currentSpeaker === "judge" ? "Judge" : currentSpeaker ? `Counsel for ${proceedingFor(problem).roles[currentSpeaker === "first" ? 0 : 1]}` : phase === "running" ? "Preparing" : undefined}
      />

      <div className="relative min-h-0 min-w-0 flex-1">
      <div className={`flex h-full min-h-0 ${mobileTab === "court" ? "" : "invisible pointer-events-none lg:visible lg:pointer-events-auto"}`}>
        <div className="hidden w-80 shrink-0 xl:block">
          <BriefPanel
            sessionId={sessionId}
            sectorId={sectorId}
            showUploads={false}
            showOpposing={false}
          />
        </div>

        <div className="relative flex min-w-0 flex-1 flex-col">
          <MatterOverlay watching />
          <div className="relative min-w-0 flex-1">
            <JudgeAvatar
              ref={judgeRef}
              onReady={() => setStatus("idle")}
              onError={() => setStatus("idle", "Audio-only mode")}
            />
            {(currentSpeaker || subtitle || clerkLine || preparingLine) && (
              <div className="absolute inset-x-0 bottom-24 flex flex-col items-center gap-2 px-6">
                {clerkLine && (
                  <p className="rounded-lg bg-black/70 px-4 py-2 text-center text-sm text-stone-300 backdrop-blur">
                    <span className="text-stone-500">The clerk: </span>
                    <ReadingGuide>{clerkLine}</ReadingGuide>
                  </p>
                )}
                {preparingLine && (
                  <div role="status" aria-live="polite" className="flex max-w-full items-center gap-2 rounded-full border border-amber-500/30 bg-black/75 px-4 py-2 text-center text-xs text-amber-200 shadow-lg backdrop-blur">
                    <span aria-hidden className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-amber-300/30 border-t-amber-300 motion-reduce:animate-none" />
                    <span>{preparingLine}</span>
                  </div>
                )}
                {currentSpeaker && !preparingLine && <span
                  className={`rounded-full px-3 py-0.5 text-xs font-medium ${
                    currentSpeaker === "judge"
                      ? "bg-amber-500/20 text-amber-300"
                      : currentSpeaker === "first"
                        ? "bg-sky-500/20 text-sky-300"
                        : "bg-rose-500/20 text-rose-300"
                  }`}
                >
                  {currentSpeaker === "judge" ? proceedingFor(problem).forum : currentSpeaker ? `Counsel for the ${proceedingFor(problem).roles[currentSpeaker === "first" ? 0 : 1]}` : ""}
                </span>}
                {subtitle && !clerkLine && (
                  <div className="max-h-40 max-w-xl overflow-y-auto rounded-lg bg-black/70 px-4 py-2 text-center text-sm text-stone-200 backdrop-blur">
                    <ReadingGuide>{subtitle}</ReadingGuide>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="absolute inset-x-0 bottom-[max(1.5rem,env(safe-area-inset-bottom))] flex flex-col items-center gap-3 px-4 sm:bottom-6 sm:px-6">
            {retryTurn && phaseKey === "running" && (
              <button className="rounded-full bg-amber-500 px-4 py-2 text-stone-950" onClick={() => { unlockAudio(); retryTurn(); }}>
                Retry turn
              </button>
            )}
            {readTurn && phaseKey === "running" && (
              <button className="rounded-full bg-stone-800 px-4 py-2 text-stone-100" onClick={readTurn}>
                I’ve read this submission. Continue
              </button>
            )}
            {notice && (
              <p className="max-w-xs rounded-md bg-stone-900/80 px-3 py-1.5 text-center text-xs text-stone-400 sm:max-w-none">
                {notice}
              </p>
            )}
            {phaseKey === "loading" && (
              <div className="flex flex-col items-center gap-2">
                <p className="text-sm text-stone-500">The court is settling the brief…</p>
                <SlowBriefButton onRetry={retryProblem} />
              </div>
            )}
            {phaseKey === "error" && (
              <div className="flex flex-col items-center gap-2">
                <p className="max-w-md text-center text-sm text-amber-400">
                  {problemErrorReason || "The brief could not be drawn up."}
                </p>
                <button
                  onClick={() => {
                    setPhase("idle");
                    retryProblem();
                  }}
                  className="rounded-md border border-stone-700 px-3 py-1.5 text-xs text-stone-300 hover:border-amber-600/60 hover:text-amber-300"
                >
                  Draw up the brief again
                </button>
              </div>
            )}
            {phaseKey === "ready" && (
              <button
                onClick={callToOrder}
                className="w-full max-w-xs rounded-full bg-amber-500 px-6 py-4 font-medium text-stone-950 shadow-lg hover:bg-amber-400 sm:w-auto sm:px-8"
              >
                Call the court to order
              </button>
            )}
            {phaseKey === "finished" && (
              <div className="flex w-full max-w-xs flex-col items-center gap-2">
                <p className="text-center text-sm text-stone-400">
                  This session is adjourned. {transcript.length} submissions on the record.
                </p>
                <Link
                  href={`/session/${sessionId}/review`}
                  className="w-full rounded-full bg-amber-500 px-6 py-3 text-center text-sm font-medium text-stone-950 hover:bg-amber-400"
                >
                  Read the record
                </Link>
              </div>
            )}
          </div>
        </div>

        <div className="hidden w-96 shrink-0 lg:block">
          <InsightsPanel showOpposing={false} />
        </div>
      </div>

      {/* Phones get one room at a time; the court column stays mounted so a tab
          tap never tears down the avatar or the sitting in flight. */}
      {visitedBrief && (
        <div className={`absolute inset-0 z-10 min-h-0 overflow-hidden lg:hidden ${mobileTab === "brief" ? "block" : "hidden"}`}>
          <BriefPanel
            sessionId={sessionId}
            sectorId={sectorId}
            showUploads={false}
            showOpposing={false}
          />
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
 * A retry that appears only once the wait has been long enough that silence
 * reads as a broken screen. Mounted only while the brief is loading, so the
 * timer resets with the loading state and never fires outside it.
 */
function SlowBriefButton({ onRetry }: { onRetry: () => void }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 8_000);
    return () => clearTimeout(t);
  }, []);
  if (!slow) return null;
  return (
    <button
      onClick={onRetry}
      className="rounded-md border border-stone-700 px-3 py-1.5 text-xs text-stone-300 hover:border-amber-600/60 hover:text-amber-300"
    >
      Draw up the brief again
    </button>
  );
}
