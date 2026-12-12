"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { SessionDifficulty } from "@/lib/llm/judge";
import { newId } from "@/lib/ids";

/**
 * Argue a judgment the student brings themselves.
 *
 * The upload is scoped to the session it will be argued in, so the bench can
 * retrieve it — and nobody else's bundle ever intersects with it. Once the
 * report is indexed, the court settles a brief from the judgment's own facts
 * and the sitting opens on it.
 */

const STATUS_LABEL: Record<string, string> = {
  pending: "Queued",
  parsing: "Reading the judgment",
  embedding: "Indexing it for the bench",
  ready: "On the record",
  failed: "Could not be read",
};

type UploadStatus = "pending" | "parsing" | "embedding" | "ready" | "failed";

type UploadView = {
  id: string;
  filename: string;
  status: UploadStatus;
  title?: string;
  detectedType: string | null;
  chunkCount: number;
  pages: number | null;
  documentId?: string | null;
  error: string | null;
};

const SEARCH_SITES: [string, string][] = [
  ["Search ULII", "https://ulii.org/search/?q="],
  ["Search AfricanLII", "https://africanlii.org/search/?q="],
  ["Search BAILII", "https://www.bailii.org/form/search_cases.html"],
];

/**
 * The case the student is chasing, kept in sessionStorage so it survives the
 * tab being suspended or reloaded while they are over on ULII. Stored outside
 * React state so the server render and the first client render agree — reading
 * sessionStorage during render would otherwise hydrate a different value.
 */
const CASE_LINK_KEY = "mootlm.case-desk.link";
const linkListeners = new Set<() => void>();

function readCaseLink(): string {
  try {
    return sessionStorage.getItem(CASE_LINK_KEY) ?? "";
  } catch {
    return "";
  }
}

function subscribeCaseLink(onChange: () => void) {
  linkListeners.add(onChange);
  return () => linkListeners.delete(onChange);
}

function writeCaseLink(value: string) {
  try {
    if (value) sessionStorage.setItem(CASE_LINK_KEY, value);
    else sessionStorage.removeItem(CASE_LINK_KEY);
  } catch {
    // Private mode can refuse storage; the field still works for this visit.
  }
  for (const listener of linkListeners) listener();
}

export function BringYourCase({
  sectorId,
  difficulty = "moderate",
}: {
  sectorId: string;
  difficulty?: SessionDifficulty;
}) {
  const router = useRouter();
  const [sessionId] = useState(() => newId());
  const [record, setRecord] = useState<UploadView | null>(null);
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const [opening, setOpening] = useState(false);
  const [query, setQuery] = useState("");
  const [pasted, setPasted] = useState("");
  const [pasteOpen, setPasteOpen] = useState(false);
  const [backNudge, setBackNudge] = useState(false);
  const caseLink = useSyncExternalStore(subscribeCaseLink, readCaseLink, () => "");
  const inputRef = useRef<HTMLInputElement>(null);

  const uploadFile = useCallback(
    async (file: File | null) => {
      if (!file) return;
      setError("");
      setRecord(null);
      const form = new FormData();
      form.append("file", file);
      form.append("scope", sessionId);
      form.append("sectorId", sectorId);
      form.append("kind", "judgment");
      try {
        const res = await fetch("/api/upload", { method: "POST", body: form });
        const data = await res.json();
        if (!res.ok) {
          setError(data.error ?? "That file could not be accepted");
          return;
        }
        // The response also carries the full record when the file was already
        // in this session's bundle (dedup) — keep it, or the card would claim
        // "On the record" while knowing nothing about it.
        setRecord({
          id: data.uploadId,
          filename: file.name,
          status: data.status ?? "pending",
          title: data.title,
          detectedType: data.detectedType ?? null,
          chunkCount: data.chunkCount ?? 0,
          pages: data.pages ?? null,
          documentId: data.documentId ?? null,
          error: data.error ?? null,
        });
      } catch {
        setError("Upload failed — check your connection and try again");
      }
    },
    [sessionId, sectorId]
  );

  const upload = useCallback(
    (files: FileList | null) => void uploadFile(files?.[0] ?? null),
    [uploadFile]
  );

  /**
   * The report copied off the page by hand. MootLM never fetches the page
   * itself — the student brings the text, which is the same compliant route as
   * uploading the downloaded PDF.
   */
  const indexPasted = useCallback(() => {
    const text = pasted.trim();
    if (text.length < 200) {
      setError("That is too short to be a judgment — paste the whole report text.");
      return;
    }
    setError("");
    setPasteOpen(false);
    setPasted("");
    void uploadFile(new File([text], "pasted-judgment.txt", { type: "text/plain" }));
  }, [pasted, uploadFile]);

  const search = useCallback(
    (event: FormEvent) => {
      event.preventDefault();
      const q = query.trim();
      if (!q) return;
      // A new tab, deliberately: the case desk (and the upload you are about
      // to make) must survive the trip.
      window.open(
        `https://ulii.org/search/?q=${encodeURIComponent(q)}`,
        "_blank",
        "noopener,noreferrer"
      );
    },
    [query]
  );

  // Coming back from ULII after a download is the moment the student needs the
  // upload steps; the tab only becomes visible again when they return.
  useEffect(() => {
    let hiddenAt = 0;
    const onVisibility = () => {
      if (document.hidden) {
        hiddenAt = Date.now();
        return;
      }
      if (hiddenAt && Date.now() - hiddenAt > 4000) {
        hiddenAt = 0;
        setBackNudge(true);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  const polling = !!record && record.status !== "ready" && record.status !== "failed";
  useEffect(() => {
    if (!polling || !record) return;
    const timer = setInterval(async () => {
      try {
        const res = await fetch(`/api/upload?id=${encodeURIComponent(record.id)}`);
        if (!res.ok) return;
        const data = await res.json();
        if (data?.id) setRecord(data);
      } catch {
        // transient — the next tick tries again
      }
    }, 1200);
    return () => clearInterval(timer);
  }, [polling, record]);

  const open = useCallback(() => {
    if (!record || record.status !== "ready") return;
    setOpening(true);
    const documentId = record.documentId ?? record.id;
    router.push(
      `/session/${sessionId}?sector=${encodeURIComponent(sectorId)}&difficulty=${encodeURIComponent(
        difficulty
      )}&case=${encodeURIComponent(documentId)}`
    );
  }, [record, router, sessionId, sectorId, difficulty]);

  return (
    <main className="min-h-dvh bg-[#0d0b09] px-4 pb-12 pt-8 text-stone-100 sm:px-6 sm:py-10">
      <div className="mx-auto max-w-2xl">
        <Link href="/dashboard" className="text-sm text-stone-500 hover:text-stone-300">
          ← Chambers
        </Link>
        <h1 className="mt-6 text-2xl font-semibold sm:text-3xl">Bring your own case</h1>
        <p className="mt-2 text-sm leading-relaxed text-stone-400 sm:text-base">
          Argue a real judgment. Bring the report in — the downloaded file or the text copied
          from the page — and the court will settle a brief from its own facts, then hear you on
          it.
        </p>

        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            void upload(e.dataTransfer.files);
          }}
          className={`mt-6 rounded-lg border-2 border-dashed p-6 text-center transition sm:p-8 ${
            dragging ? "border-amber-500 bg-amber-950/20" : "border-stone-700 bg-stone-900/40"
          }`}
        >
          <p className="text-sm text-stone-300">Drop the judgment here</p>
          <p className="mt-1 text-xs text-stone-500">PDF or text, up to 20MB</p>
          <button
            onClick={() => inputRef.current?.click()}
            className="mt-4 w-full rounded-md bg-amber-500 px-4 py-3 text-sm font-medium text-stone-950 hover:bg-amber-400 sm:w-auto sm:py-2"
          >
            Choose a file
          </button>
          <input
            ref={inputRef}
            type="file"
            accept=".pdf,.txt,.md,application/pdf,text/plain,text/markdown"
            className="hidden"
            onChange={(e) => void upload(e.target.files)}
          />
        </div>

        {error && (
          <p className="mt-4 rounded-md bg-red-950/60 px-3 py-2 text-sm text-red-200">{error}</p>
        )}

        {record && (
          <div className="mt-6 rounded-lg border border-stone-800 bg-stone-900/60 p-4">
            <div className="flex items-baseline justify-between gap-3">
              <span className="truncate text-sm text-stone-200">
                {record.title || record.filename}
              </span>
              <span
                className={`shrink-0 text-xs ${
                  record.status === "failed"
                    ? "text-red-300"
                    : record.status === "ready"
                      ? "text-emerald-300"
                      : "text-stone-400"
                }`}
              >
                {STATUS_LABEL[record.status]}
              </span>
            </div>
            {record.status === "failed" && (
              <p className="mt-2 text-xs text-red-300/90">
                {record.error ?? "The text could not be extracted. Scanned images need OCR first."}
              </p>
            )}
            {record.status === "ready" && (
              <>
                <p className="mt-2 text-xs text-stone-500">
                  {record.pages ? `${record.pages} pages · ` : ""}
                  {record.chunkCount} passages indexed
                  {record.detectedType && record.detectedType !== "unknown"
                    ? ` · read as a ${record.detectedType}`
                    : ""}
                </p>
                <p className="mt-2 text-[11px] leading-relaxed text-amber-500/80">
                  This report is your own bundle. The court has not verified it, and the bench
                  will press you on it as it would any authority counsel brings.
                </p>
                <button
                  onClick={open}
                  disabled={opening}
                  className="mt-3 w-full rounded-md bg-amber-500 px-4 py-3 text-sm font-medium text-stone-950 hover:bg-amber-400 disabled:opacity-50 sm:w-auto sm:py-2"
                >
                  {opening ? "Rising…" : "Open the court on this case"}
                </button>
              </>
            )}
          </div>
        )}

        <div className="mt-10 border-t border-stone-800 pt-6">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-stone-500">
            Finding a judgment
          </h2>
          <p className="mt-2 text-xs leading-relaxed text-stone-500">
            MootLM does not download judgments. ULII and AfricanLII both ask automated systems
            not to take their reports for AI use, and we respect that. Search them yourself, then
            bring the report back here — as the downloaded PDF, or as text copied from the page.
          </p>

          <form onSubmit={search} className="mt-4 flex flex-col gap-2 sm:flex-row">
            <label htmlFor="case-search" className="sr-only">
              Case name or citation
            </label>
            <input
              id="case-search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Case name or citation — e.g. Kakooza v Attorney General"
              className="min-w-0 flex-1 rounded-md border border-stone-700 bg-stone-900 px-3 py-2 text-sm text-stone-100 placeholder:text-stone-600 focus:border-amber-600 focus:outline-none"
            />
            <button
              type="submit"
              disabled={!query.trim()}
              className="rounded-md bg-stone-800 px-4 py-2 text-sm font-medium text-stone-200 hover:bg-stone-700 disabled:opacity-40"
            >
              Search ULII ↗
            </button>
          </form>
          <p className="mt-2 text-[11px] leading-relaxed text-stone-600">
            Opens in a new tab — this page stays here with your place kept. On a phone, use the
            browser&apos;s tab button to come back.
          </p>

          <div className="mt-3 flex flex-wrap gap-2">
            {SEARCH_SITES.map(([label, href]) => (
              <a
                key={label}
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="rounded border border-stone-700 px-2.5 py-1 text-xs text-stone-300 hover:border-amber-600/60 hover:text-amber-300"
              >
                {label} ↗
              </a>
            ))}
          </div>

          {backNudge && !record && (
            <div className="mt-4 rounded-md border border-amber-900/60 bg-amber-950/20 px-3 py-2 text-xs leading-relaxed text-amber-200/90">
              Back from the search? On the ULII page, use <strong>Download</strong> to save the
              PDF, then drop it above — or copy the judgment text and paste it below.
            </div>
          )}

          <div className="mt-5">
            <label htmlFor="case-link" className="text-xs font-medium text-stone-400">
              Bring the case back
            </label>
            <div className="mt-1 flex gap-2">
              <input
                id="case-link"
                value={caseLink}
                onChange={(e) => writeCaseLink(e.target.value)}
                placeholder="Paste the ULII case link"
                className="min-w-0 flex-1 rounded-md border border-stone-700 bg-stone-900 px-3 py-2 text-sm text-stone-100 placeholder:text-stone-600 focus:border-amber-600 focus:outline-none"
              />
              {caseLink && (
                <button
                  type="button"
                  onClick={() => writeCaseLink("")}
                  className="rounded-md border border-stone-700 px-3 py-2 text-xs text-stone-400 hover:border-stone-500 hover:text-stone-200"
                >
                  Clear
                </button>
              )}
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-stone-600">
              The link records which case you chose and is kept while you switch tabs. It cannot
              fetch the report itself — add the file above, or paste the text below.
            </p>
          </div>

          <div className="mt-4">
            <button
              type="button"
              onClick={() => setPasteOpen((open) => !open)}
              className="text-xs font-medium text-amber-400/90 hover:text-amber-300"
            >
              {pasteOpen ? "Hide the text box" : "Paste the judgment text instead"}
            </button>
            {pasteOpen && (
              <div className="mt-2">
                <label htmlFor="case-text" className="sr-only">
                  Judgment text
                </label>
                <textarea
                  id="case-text"
                  value={pasted}
                  onChange={(e) => setPasted(e.target.value)}
                  rows={7}
                  placeholder="Select the judgment on the ULII page, copy it, and paste it here…"
                  className="w-full rounded-md border border-stone-700 bg-stone-900 px-3 py-2 text-sm leading-relaxed text-stone-100 placeholder:text-stone-600 focus:border-amber-600 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={indexPasted}
                  disabled={!pasted.trim()}
                  className="mt-2 w-full rounded-md bg-amber-500 px-4 py-3 text-sm font-medium text-stone-950 hover:bg-amber-400 disabled:opacity-40 sm:w-auto sm:py-2"
                >
                  Index this judgment
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </main>
  );
}
