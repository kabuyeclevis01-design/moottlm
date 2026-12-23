import { CourtroomSession } from "@/components/courtroom/CourtroomSession";
import { SimulationSession } from "@/components/courtroom/SimulationSession";
import { parseDifficulty } from "@/lib/difficulty";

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
  const { sector: requestedSector = "constitutional", difficulty: requestedDifficulty, mode, case: caseDocumentId } =
    await searchParams;
  const difficulty = parseDifficulty(requestedDifficulty);
  const sector = requestedSector === "tax" ? "tort" : requestedSector;

  if (mode === "simulate") {
    return (
      <SimulationSession
        // Remount when the branch changes so a watched moot always starts clean.
        key={`${id}-${sector}-${difficulty}`}
        sessionId={id}
        sectorId={sector}
        difficulty={difficulty}
      />
    );
  }

  return (
    <CourtroomSession
      sessionId={id}
      sectorId={sector}
      difficulty={difficulty}
      caseDocumentId={caseDocumentId}
    />
  );
}
