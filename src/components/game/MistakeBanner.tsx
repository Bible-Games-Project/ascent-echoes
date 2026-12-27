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
  variant,
  font,
}: {
  mistake: Mistake | null;
  lang: Language;
  t: (key: UIKey) => string;
  onDone: () => void;
  /** "pixel": cream pixel-art dialog for the pastoral David runner. */
  variant?: "pixel";
  /** Font stack of the pixel variant (the runner's pixel font). */
  font?: string;
}) {
  useEffect(() => {
    if (!mistake) return;
    const id = window.setTimeout(onDone, MISTAKE_BANNER_MS);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mistake?.key]);

  if (!mistake) return null;
  const ref = formatBibleRef(mistake.id, lang);
  if (variant === "pixel") return <PixelBanner mistake={mistake} lang={lang} t={t} bibleRef={ref} font={font ?? PX_FONT} />;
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

const PX_INK = "#3a1f08";
const PX_OUTLINE = "#4b271e";
const PX_FONT = '"Pixelify Sans", system-ui, sans-serif';

/** Pixel box: flat cream fill, hard notched border and a hard drop shadow. */
const pixelBox: React.CSSProperties = {
  background: "#f8f3e7",
  boxShadow: [
    `0 -3px 0 0 ${PX_OUTLINE}`,
    `0 3px 0 0 ${PX_OUTLINE}`,
    `-3px 0 0 0 ${PX_OUTLINE}`,
    `3px 0 0 0 ${PX_OUTLINE}`,
    "inset 0 -3px 0 0 rgba(120, 70, 30, .16)",
    "0 6px 0 0 rgba(46, 26, 18, .32)",
  ].join(", "),
};

function PixelBanner({
  mistake,
  lang,
  t,
  bibleRef,
  font,
}: {
  mistake: Mistake;
  lang: Language;
  t: (key: UIKey) => string;
  bibleRef: string | null | undefined;
  font: string;
}) {
  return (
    <div
      key={mistake.key}
      role="status"
      aria-live="polite"
      className="pointer-events-none absolute inset-x-0 bottom-5 z-20 flex justify-center px-5 animate-fade-in"
    >
      <div
        dir={isRtl(lang) ? "rtl" : "ltr"}
        className="max-w-[min(90%,480px)] px-4 py-2 text-center"
        style={{ ...pixelBox, color: PX_INK, fontFamily: font, WebkitFontSmoothing: "none" }}
      >
        <div className="text-[13px] font-bold tracking-[0.04em]" style={{ color: "#b12c20" }}>
          {t("correctAnswer")}
        </div>
        <div className="mt-0.5 font-bold leading-tight" style={{ fontSize: "clamp(16px, 4vw, 21px)" }}>
          {mistake.correctAnswer}
        </div>
        {bibleRef && (
          <div className="mt-0.5 text-[12px]" style={{ color: "#8b4e34" }}>
            {bibleRef}
          </div>
        )}
      </div>
    </div>
  );
}
