import Link from "next/link";
import { LAW_SECTORS } from "@/lib/sectors";
import { PastSessions } from "@/components/dashboard/PastSessions";
import { LocalProgress } from "@/components/dashboard/LocalProgress";
import { SectorCard } from "@/components/dashboard/SectorCard";
import { SiteDisclaimer } from "@/components/SiteDisclaimer";

export default async function Dashboard({
  searchParams,
}: {
  searchParams: Promise<{ sector?: string }>;
}) {
  const { sector: selected } = await searchParams;

  return (
    <main className="flex-1 bg-[#0d0b09] px-4 pb-16 pt-8 text-stone-100 sm:px-6 sm:py-16">
      <div className="mx-auto max-w-5xl">
        <Link href="/" className="text-sm text-stone-500 hover:text-stone-300">
          ← MootLM
        </Link>
        <div className="mt-4 flex flex-wrap items-end justify-between gap-3">
          <h1 className="text-2xl font-semibold sm:text-3xl">Chambers</h1>
          <div className="flex gap-4 text-sm">
            <Link href="/library" className="text-stone-400 underline-offset-4 hover:text-amber-300 hover:underline">
              Law Library
            </Link>
            <Link href="/study" className="text-stone-400 underline-offset-4 hover:text-amber-300 hover:underline">
              Study guides
            </Link>
          </div>
        </div>
        <p className="mt-2 max-w-xl text-sm text-stone-400 sm:text-base">
          Choose an area of law and difficulty level, then step into the courtroom.
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-2 text-xs">
          <span className="rounded-full border border-amber-700/60 bg-amber-950/30 px-2.5 py-1 text-amber-300">Uganda · available</span>
          <span className="rounded-full border border-stone-700 px-2.5 py-1 text-stone-500">Kenya · authority collection pending</span>
          <span className="rounded-full border border-stone-700 px-2.5 py-1 text-stone-500">Tanzania · authority collection pending</span>
        </div>

        {/* Phones get the two ways in first — six sector cards are a lot of
            scrolling before you can start. Desktop keeps the reference order:
            pick your battleground, then the other entry points. */}
        <div className="mt-7 flex flex-col sm:mt-8 lg:mt-10">
          <section className="order-2 mt-8 lg:order-1 lg:mt-0">
            <h2 className="mb-3 text-lg font-semibold sm:mb-4 lg:hidden">
              Choose your battleground
            </h2>
            <div className="grid gap-3 sm:grid-cols-2 sm:gap-4 lg:grid-cols-3">
              {LAW_SECTORS.map((s) => (
                <SectorCard key={s.id} sector={s} isSelected={s.id === selected} />
              ))}
            </div>
          </section>

          <div className="order-1 grid gap-3 sm:grid-cols-2 sm:gap-4 lg:order-2 lg:mt-10">
            <div className="rounded-lg border border-stone-800 bg-stone-900/60 p-4">
              <Link
                href={`/session/new?mode=simulate${selected ? `&sector=${selected}` : ""}`}
                className="block transition"
              >
                <h2 className="font-medium">🎭 Watch a moot</h2>
                <p className="mt-1 text-sm leading-relaxed text-stone-400">
                  The bench and both advocates argue a problem end to end while you listen. Up to
                  seven minutes — useful before your first time on your feet.
                </p>
                <p className="mt-2 text-xs text-sky-400">Open ↗</p>
              </Link>
            </div>
            <Link
              href="/session/bring"
              className="rounded-lg border border-stone-800 bg-stone-900/60 p-4 transition hover:border-amber-600/60"
            >
              <h2 className="font-medium">📄 Bring your own case</h2>
              <p className="mt-1 text-sm leading-relaxed text-stone-400">
                Already have a judgment you want to argue? Upload the report and the court will
                settle a brief from its own facts, then hear you on it.
              </p>
              <p className="mt-2 text-xs text-amber-400">Open ↗</p>
            </Link>
          </div>
        </div>

        <LocalProgress />
        <PastSessions />
        <SiteDisclaimer className="mt-12" />
      </div>
    </main>
  );
}
