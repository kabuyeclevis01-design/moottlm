import { BringYourCase } from "@/components/courtroom/BringYourCase";
import type { SessionDifficulty } from "@/lib/llm/judge";

export default async function BringPage({
  searchParams,
}: {
  searchParams: Promise<{ sector?: string; difficulty?: string }>;
}) {
  const { sector = "constitutional", difficulty = "moderate" } = await searchParams;
  return <BringYourCase sectorId={sector} difficulty={difficulty as SessionDifficulty} />;
}
