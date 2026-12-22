"use client";

export type MobileSessionTab = "court" | "brief" | "record";

const TABS: { id: MobileSessionTab; label: string }[] = [
  { id: "court", label: "Court" },
  { id: "brief", label: "Brief" },
  { id: "record", label: "Record" },
];

/**
 * The phone's way around a sitting.
 *
 * Below the desktop breakpoint the three rails cannot sit side by side, so
 * the courtroom becomes an app with three rooms: the bench and the controls,
 * the brief and bundle, and the record. The tab strip is 44px tall — a real
 * touch target — and the desktop layout never sees it.
 */
export function MobileSessionNav({
  active,
  onChange,
  recordCount = 0,
  activity,
}: {
  active: MobileSessionTab;
  onChange: (tab: MobileSessionTab) => void;
  recordCount?: number;
  activity?: string;
}) {
  return (
    <nav
      role="tablist"
      aria-label="Session panels"
      className="flex w-full min-w-0 shrink-0 border-b border-stone-800 bg-[#0d0b09] lg:hidden"
    >
      {TABS.map((tab) => {
        const selected = tab.id === active;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={selected}
            onClick={() => onChange(tab.id)}
            className={`relative flex min-h-11 min-w-0 flex-1 flex-col items-center justify-center px-2 text-sm font-medium transition ${
              selected ? "text-amber-300" : "text-stone-400 active:bg-stone-900"
            }`}
          >
            <span className="flex items-center gap-1.5">
              {tab.label}
            {tab.id === "record" && recordCount > 0 && (
              <span
                className={`rounded-full px-1.5 py-px text-[10px] tabular-nums ${
                  selected
                    ? "bg-amber-500/20 text-amber-300"
                    : "bg-stone-800 text-stone-400"
                }`}
              >
                {recordCount}
              </span>
            )}
            </span>
            {tab.id === "court" && activity && (
              <span className="max-w-28 truncate text-[10px] font-normal text-amber-400/80" aria-live="off">
                {activity}
              </span>
            )}
            {selected && (
              <span className="absolute inset-x-6 bottom-0 h-0.5 rounded-t-full bg-amber-400" />
            )}
          </button>
        );
      })}
    </nav>
  );
}
