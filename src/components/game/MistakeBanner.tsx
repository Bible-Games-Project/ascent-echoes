import { useEffect } from "react";
import type { Language } from "./questionBank";
import type { UIKey } from "./i18n";
import { formatBibleRef, isRtl } from "./bibleRefs";

export interface Mistake {
  /** Changes for every wrong answer so the banner restarts its timer. */
  key: number;
  id: string;
  correctAnswer: string;
}

export const MISTAKE_BANNER_MS = 2200;

/**
 * Non-blocking hint shown after a wrong answer: the correct answer and its
 * Bible reference. It never takes input (pointer-events: none) and hides
 * itself after about two seconds; the game keeps running underneath.
 */
export function MistakeBanner({
  mistake,
  lang,
  t,
  onDone,
}: {
  mistake: Mistake | null;
  lang: Language;
  t: (key: UIKey) => string;
  onDone: () => void;
}) {
  useEffect(() => {
    if (!mistake) return;
    const id = window.setTimeout(onDone, MISTAKE_BANNER_MS);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mistake?.key]);

  if (!mistake) return null;
  const ref = formatBibleRef(mistake.id, lang);
  return (
    <div
      key={mistake.key}
      role="status"
      aria-live="polite"
      className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex justify-center px-4 animate-fade-in"
    >
      <div
        dir={isRtl(lang) ? "rtl" : "ltr"}
        className="max-w-[min(92%,520px)] rounded-2xl border border-rose-200/30 bg-black/65 px-4 py-2 text-center text-amber-50 shadow-[0_0_24px_rgba(255,140,140,0.25)] backdrop-blur-md"
      >
        <div className="text-[9px] uppercase tracking-[0.3em] text-rose-200/80">{t("correctAnswer")}</div>
        <div
          className="mt-0.5 leading-tight"
          style={{ fontFamily: '"Cormorant Garamond", Georgia, serif', fontSize: "clamp(15px, 3.6vw, 20px)", fontWeight: 500 }}
        >
          {mistake.correctAnswer}
        </div>
        {ref && <div className="mt-0.5 text-[10px] tracking-wider text-amber-200/75">{ref}</div>}
      </div>
    </div>
  );
}
