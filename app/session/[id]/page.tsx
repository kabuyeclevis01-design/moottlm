import { CourtroomSession } from "@/components/courtroom/CourtroomSession";
import { SimulationSession } from "@/components/courtroom/SimulationSession";
import type { SessionDifficulty } from "@/lib/llm/judge";

export default async function SessionPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{
    sector?: string;
    mode?: string;
    difficulty?: string;
    case?: string;
  }>;
}) {
  const { id } = await params;
  const { sector: requestedSector = "constitutional", difficulty = "moderate", mode, case: caseDocumentId } =
    await searchParams;
  const sector = requestedSector === "tax" ? "tort" : requestedSector;

  if (mode === "simulate") {
    return (
      <SimulationSession
        // Remount when the branch changes so a watched moot always starts clean.
        key={`${id}-${sector}-${difficulty}`}
        sessionId={id}
        sectorId={sector}
        difficulty={difficulty as SessionDifficulty}
      />
    );
  }

  return (
    <CourtroomSession
      sessionId={id}
      sectorId={sector}
      difficulty={difficulty as SessionDifficulty}
      caseDocumentId={caseDocumentId}
    />
  );
}
