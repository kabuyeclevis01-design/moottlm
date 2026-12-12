/**
 * The standing caveat, repeated wherever the app's output could be mistaken
 * for legal advice: a moot sitting is a training exercise, so nothing said by
 * the bench, counsel or the review carries legal effect.
 */
export function SiteDisclaimer({ className = "" }: { className?: string }) {
  return (
    <div className={`border-t border-stone-800 pt-5 text-xs leading-relaxed text-stone-600 ${className}`}>
      <p className="font-semibold uppercase tracking-wider text-stone-500">Disclaimer</p>
      <p className="mt-1.5 max-w-2xl">
        Sessions on MootLM are simulated training exercises. The decisions, rulings,
        submissions and commentary produced here are not binding, do not constitute
        legal advice, and must not be relied on as a statement of the law. No liability
        shall be imposed upon the developers of this application for any reliance placed
        on its output.
      </p>
    </div>
  );
}
