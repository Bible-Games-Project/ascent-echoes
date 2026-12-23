import type { Language } from "./questionBank";
import type { UIKey } from "./i18n";
import { formatBibleRef, isRtl } from "./bibleRefs";
import type { RunStats } from "./runLog";

/** End-of-run stats plus a scrollable list of the missed questions. */
export function RunSummary({
  stats,
  lang,
  t,
}: {
  stats: RunStats;
  lang: Language;
  t: (key: UIKey) => string;
}) {
  const cells: [UIKey, string][] = [
    ["answered", String(stats.answered)],
    ["correctCount", String(stats.correct)],
    ["accuracy", `${stats.accuracy}%`],
    ["bestStreak", String(stats.bestStreak)],
  ];
  return (
    <div
      dir={isRtl(lang) ? "rtl" : "ltr"}
      className="mt-5 w-[340px] max-w-[92vw] rounded-2xl border border-amber-200/25 bg-black/45 p-3 backdrop-blur-md"
    >
      <div className="text-center text-[10px] tracking-[0.3em] text-amber-200/70">{t("runSummary")}</div>
      <div className="mt-2 grid grid-cols-4 gap-1 text-center">
        {cells.map(([key, value]) => (
          <div key={key} className="flex flex-col items-center">
            <span className="text-lg font-light tabular-nums text-amber-50">{value}</span>
            <span className="text-[8px] uppercase leading-tight tracking-[0.15em] text-amber-200/60">{t(key)}</span>
          </div>
        ))}
      </div>
      {stats.answered > 0 && (
        <>
          <div className="mt-3 text-[10px] tracking-[0.25em] text-amber-200/70">
            {t("missedQuestions")} ({stats.missed.length})
          </div>
          {stats.missed.length === 0 ? (
            <p className="mt-1 text-xs text-amber-100/70">{t("noMistakes")}</p>
          ) : (
            <ul className="mt-1 max-h-44 overflow-y-auto overscroll-contain pe-1 text-start">
              {stats.missed.map((m, i) => {
                const ref = formatBibleRef(m.id, lang);
                return (
                  <li key={`${m.id}-${i}`} className="border-t border-amber-200/10 py-1.5 first:border-t-0">
                    <div className="text-[12px] leading-snug text-amber-100/85">{m.prompt}</div>
                    <div className="mt-0.5 text-[12px] font-medium leading-snug text-emerald-200/90">✓ {m.correctAnswer}</div>
                    {ref && <div className="text-[10px] tracking-wide text-amber-200/60">{ref}</div>}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
