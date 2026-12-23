import type { SessionDifficulty } from "@/lib/llm/judge";

export const DIFFICULTIES: { id: SessionDifficulty; label: string; icon: string; description: string }[] = [
  { id: "easy", label: "Easy", icon: "🟢", description: "Core issues and clear questions" },
  { id: "moderate", label: "Moderate", icon: "🟡", description: "Firm questions on evidence and law" },
  { id: "supreme", label: "Supreme", icon: "🔥", description: "Close scrutiny of reasoning and procedure" },
];

export function parseDifficulty(value: string | undefined): SessionDifficulty {
  return value === "easy" || value === "supreme" ? value : "moderate";
}
