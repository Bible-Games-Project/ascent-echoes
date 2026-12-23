import { useState } from "react";
import type { Language } from "./questionBank";
import { daysLabel, fmt, type UIKey } from "./i18n";
import { isRtl } from "./bibleRefs";
import { RunSummary } from "./RunSummary";
import { Toast } from "./Toast";
import type { RunStats } from "./runLog";
import {
  buildShareText,
  dailyNumber,
  marksToSquares,
  shareResult,
  type DailyMark,
} from "@/lib/daily";

export interface DailyOutcome {
  date: string;
  /** This attempt's marks. */
  marks: DailyMark[];
  /** False for a replay of a day already completed (practice). */
  official: boolean;
  /** The day's official marks (used for sharing). */
  officialMarks: DailyMark[];
  streak: number;
  best: number;
}

/** Result screen of the daily challenge, with sharing. */
export function DailyResult({
  outcome,
  stats,
  lang,
  t,
  onPlayAgain,
  onMenu,
}: {
  outcome: DailyOutcome;
  stats: RunStats;
  lang: Language;
  t: (key: UIKey) => string;
  onPlayAgain: () => void;
  onMenu: () => void;
}) {
  const [toast, setToast] = useState<string | null>(null);
  const correct = outcome.marks.filter((m) => m === "correct").length;

  const share = async () => {
    const text = buildShareText(outcome.date, outcome.officialMarks, outcome.streak, t);
    const result = await shareResult(text);
    if (result === "copied") setToast(t("copied"));
    else if (result === "failed") setToast(t("copyFailed"));
  };

  return (
    <>
    <div className="absolute inset-0 z-20 overflow-y-auto overscroll-contain scrollbar-none bg-black/50 backdrop-blur-sm animate-fade-in" tabIndex={-1}>
      <div dir={isRtl(lang) ? "rtl" : "ltr"} className="flex min-h-full flex-col items-center justify-center px-4 py-8 text-center">
        <p className="text-xs uppercase tracking-[0.4em] text-amber-200/80">{t("dailyChallenge")}</p>
        <h1 className="mt-2 text-2xl font-light tracking-[0.2em] text-amber-50">
          {fmt(t("dailyNumber"), { n: dailyNumber(outcome.date) })}
        </h1>
        {!outcome.official && (
          <div className="mt-2 rounded-full bg-amber-100/10 px-3 py-0.5 text-[10px] tracking-[0.25em] text-amber-100/80 ring-1 ring-amber-200/30">
            {t("practice")}
          </div>
        )}
        <div className="mt-4 text-5xl font-light tabular-nums text-amber-50" dir="ltr">
          {correct}/{outcome.marks.length}
        </div>
        <div className="mt-2 text-xl tracking-[0.1em]" dir="ltr" aria-hidden>
          {marksToSquares(outcome.marks)}
        </div>
        <div className="mt-4 grid grid-cols-2 gap-8">
          <div className="flex flex-col items-center">
            <span className="text-[10px] tracking-[0.3em] text-amber-200/70">{t("dailyStreak")}</span>
            <span className="mt-1 text-xl font-light text-amber-50">🔥 {daysLabel(outcome.streak, t)}</span>
          </div>
          <div className="flex flex-col items-center">
            <span className="text-[10px] tracking-[0.3em] text-amber-200/70">{t("bestStreak")}</span>
            <span className="mt-1 text-xl font-light text-amber-50">{daysLabel(outcome.best, t)}</span>
          </div>
        </div>
        <p className="mt-3 text-[11px] tracking-wide text-amber-100/60">{t("comeBackTomorrow")}</p>
        <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={share}
            className="rounded-full bg-amber-100 px-8 py-3 text-sm font-medium tracking-[0.2em] text-stone-900 shadow-[0_0_40px_rgba(255,200,140,0.5)] transition-transform hover:scale-105 active:scale-95"
          >
            {t("share")}
          </button>
          <button
            type="button"
            onClick={onPlayAgain}
            className="rounded-full border border-amber-200/40 bg-black/30 px-6 py-3 text-xs font-medium tracking-[0.2em] text-amber-100/90 backdrop-blur transition hover:border-amber-200/70 hover:text-amber-50"
          >
            {t("tryAgain")}
          </button>
          <button
            type="button"
            onClick={onMenu}
            className="rounded-full border border-amber-200/40 bg-black/30 px-6 py-3 text-xs font-medium tracking-[0.2em] text-amber-100/90 backdrop-blur transition hover:border-amber-200/70 hover:text-amber-50"
          >
            {t("mainMenu")}
          </button>
        </div>
        <RunSummary stats={stats} lang={lang} t={t} />
      </div>
    </div>
    <Toast message={toast} onDone={() => setToast(null)} />
    </>
  );
}
