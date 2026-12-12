import { create } from "zustand";
import type { Authority } from "@/lib/coach/types";
import type { MootProblem, SessionDifficulty } from "@/lib/llm/judge";

/**
 * "counsel" is the student. "opposing" is the AI advocate for the other
 * party, who speaks only when the bench turns to them, and only in writing —
 * their submissions appear on screen so counsel can read and rebut them.
 */
export type Speaker = "counsel" | "judge" | "opposing";

export type TranscriptEntry = {
  speaker: Speaker;
  text: string;
  at: number;
};

/** A case counsel has confirmed they rely on, put before the bench. */
export type CitedCase = {
  documentId: string;
  caseName: string;
  citation: string | null;
  /** False when the court's record does not confirm it — the judge is told. */
  verified: boolean;
};

export type CaseMentionPrompt = {
  /** Exactly as transcribed, so counsel can see what needs correcting. */
  raw: string;
  name: string;
  year?: number;
};

export type SessionStatus =
  | "loading-avatar"
  | "idle"
  | "listening"
  | "thinking"
  | "judge-speaking"
  | "counsel-speaking"
  | "error";

type SessionState = {
  /** Claimed by a simulated sitting so a navigation reset is detectable. */
  sessionId: string | null;
  sectorId: string;
  difficulty: SessionDifficulty;
  status: SessionStatus;
  statusDetail: string;
  problem: MootProblem | null;
  /**
   * The brief could not be settled. Kept in the store (not local state) so
   * every surface that promises a brief — the rails and the sim's overlay —
   * offers the same retry.
   */
  problemError: boolean;
  problemErrorReason: string;
  /** Bumped by retryProblem; the problem fetch effect re-runs on it. */
  problemNonce: number;
  transcript: TranscriptEntry[];
  authorities: Authority[];
  lastLatencyMs: number | null;
  opposingPending: boolean;
  pendingMention: CaseMentionPrompt | null;
  citedCases: CitedCase[];
  timings: Record<string, number>;
  /**
   * Enter a session, clearing the previous sitting's record unless it is the
   * same session re-mounting (StrictMode, back-navigation).
   */
  startSession: (sessionId: string, sectorId: string, difficulty: SessionDifficulty) => void;
  setSector: (id: string) => void;
  setDifficulty: (d: SessionDifficulty) => void;
  setStatus: (s: SessionStatus, detail?: string) => void;
  setProblem: (p: MootProblem) => void;
  setProblemError: (error: boolean, reason?: string) => void;
  retryProblem: () => void;
  addEntry: (e: TranscriptEntry) => void;
  setAuthorities: (a: Authority[]) => void;
  /** Add the authorities from one turn, keeping the bundle in first-seen order. */
  addAuthorities: (a: Authority[]) => void;
  setLatency: (ms: number) => void;
  setOpposingPending: (pending: boolean) => void;
  setMention: (m: CaseMentionPrompt | null) => void;
  clearMention: () => void;
  addCitedCase: (c: CitedCase) => void;
  setTiming: (name: string, ms: number) => void;
  reset: () => void;
};

export const useSession = create<SessionState>((set) => ({
  sessionId: null,
  sectorId: "constitutional",
  difficulty: "moderate",
  status: "loading-avatar",
  statusDetail: "",
  problem: null,
  problemError: false,
  problemErrorReason: "",
  problemNonce: 0,
  transcript: [],
  authorities: [],
  lastLatencyMs: null,
  opposingPending: false,
  pendingMention: null,
  citedCases: [],
  timings: {},
  startSession: (sessionId, sectorId, difficulty) =>
    set((s) =>
      s.sessionId === sessionId
        ? { sectorId, difficulty }
        : {
            sessionId,
            sectorId,
            difficulty,
            status: "loading-avatar" as SessionStatus,
            statusDetail: "",
            problem: null,
            problemError: false,
            problemErrorReason: "",
            problemNonce: 0,
            transcript: [],
            authorities: [],
            lastLatencyMs: null,
            opposingPending: false,
            pendingMention: null,
            citedCases: [],
            timings: {},
          }
    ),
  setSector: (id) => set({ sectorId: id }),
  setDifficulty: (difficulty) => set({ difficulty }),
  setStatus: (status, statusDetail = "") => set({ status, statusDetail }),
  setProblem: (problem) => set({ problem }),
  setProblemError: (problemError, problemErrorReason = "") =>
    set({ problemError, problemErrorReason }),
  retryProblem: () => set((s) => ({ problemError: false, problemNonce: s.problemNonce + 1 })),
  addEntry: (e) => set((s) => ({ transcript: [...s.transcript, e] })),
  setAuthorities: (authorities) => set({ authorities }),
  addAuthorities: (list) =>
    set((s) => {
      const authorities = [...s.authorities];
      let changed = false;
      for (const entry of list) {
        if (!entry) continue;
        const index = authorities.findIndex((a) => a.id === entry.id || (a.source === entry.source && a.ref === entry.ref));
        if (index === -1) {
          authorities.push(entry);
          changed = true;
        } else if (entry.cited && !authorities[index].cited) {
          authorities[index] = { ...authorities[index], cited: true };
          changed = true;
        }
      }
      return changed ? { authorities } : {};
    }),
  setLatency: (lastLatencyMs) => set({ lastLatencyMs }),
  setOpposingPending: (opposingPending) => set({ opposingPending }),
  setMention: (pendingMention) => set({ pendingMention }),
  clearMention: () => set({ pendingMention: null }),
  addCitedCase: (c) =>
    set((s) => ({
      pendingMention: null,
      citedCases: s.citedCases.some((x) => x.documentId === c.documentId)
        ? s.citedCases
        : [...s.citedCases, c],
    })),
  setTiming: (name, ms) => set((s) => ({ timings: { ...s.timings, [name]: ms } })),
  reset: () =>
    set({
      difficulty: "moderate",
      status: "idle",
      statusDetail: "",
      problem: null,
      problemError: false,
      problemErrorReason: "",
      problemNonce: 0,
      transcript: [],
      authorities: [],
      lastLatencyMs: null,
      opposingPending: false,
      pendingMention: null,
      citedCases: [],
      timings: {},
    }),
}));
