import { redirect } from "next/navigation";
import { LAW_SECTORS } from "@/lib/sectors";
import { parseDifficulty } from "@/lib/difficulty";

export default async function NewSession({
  searchParams,
}: {
  searchParams: Promise<{ sector?: string; mode?: string; difficulty?: string }>;
}) {
  const { sector, mode = "interactive", difficulty: requestedDifficulty } = await searchParams;
  const difficulty = parseDifficulty(requestedDifficulty);
  // A watched moot belongs to no branch of its own: draw one of the six at
  // random so the bench is heard across the curriculum, not just
  // constitutional law every time.
  const chosen =
    (sector === "tax" ? "tort" : sector) ??
    (mode === "simulate"
      ? LAW_SECTORS[Math.floor(Math.random() * LAW_SECTORS.length)].id
      : "constitutional");
  redirect(
    `/session/${crypto.randomUUID()}?sector=${chosen}&mode=${mode}&difficulty=${difficulty}`
  );
}
