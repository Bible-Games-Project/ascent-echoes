import { useEffect, useRef, useState } from "react";
import { loadQuestionBank, type GameQuestion, type Language } from "@/components/game/questionBank";
import { getT } from "@/components/game/i18n";
import { isRtl, loadBibleRefs } from "@/components/game/bibleRefs";
import { MistakeBanner, type Mistake } from "@/components/game/MistakeBanner";
import { RunSummary } from "@/components/game/RunSummary";
import { summarizeRun, type RunStats } from "@/components/game/runLog";
import { music } from "@/lib/music";
import { sfx } from "@/lib/sfx";
import mannaIcon from "@/assets/runner/manna.webp";
import { RunnerEngine, type RunnerHud, type RunnerResult } from "./engine";
import { loadRunnerImages } from "./runnerAssets";
import { getRunnerT } from "./runnerStrings";

// Prototype scores stay on the device (never sent to the leaderboard).
const BEST_KEY = "btr_runner_best";

type Phase = "loading" | "ready" | "playing" | "paused" | "over" | "error";

const EMPTY_HUD: RunnerHud = { lives: 3, score: 0, manna: 0, multiplier: 1, sling: 1, distance: 0 };

function readBest(): number {
  try {
    const n = Number(localStorage.getItem(BEST_KEY));
    return Number.isFinite(n) ? n : 0;
  } catch {
    return 0;
  }
}

/** Portrait frame size: the whole screen on portrait devices, ~9:16 elsewhere. */
function useFrameSize() {
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const update = () => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      if (vh >= vw) setSize({ w: vw, h: vh });
      else setSize({ w: Math.min(vw, Math.round((vh * 9) / 16)), h: vh });
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  return size;
}

/**
 * Full-screen portrait runner (prototype). Rendered outside the old game's
 * rotated landscape stage. The canvas engine does the gameplay; this
 * component only draws the HUD, the question card and the overlays.
 */
export function RunnerGame({ lang, onExit }: { lang: Language; onExit: () => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<RunnerEngine | null>(null);
  const answerTimer = useRef<number | null>(null);
  const tierTimer = useRef<number | null>(null);
  const [phase, setPhase] = useState<Phase>("loading");
  const [hud, setHud] = useState<RunnerHud>(EMPTY_HUD);
  const [question, setQuestion] = useState<GameQuestion | null>(null);
  const [feedback, setFeedback] = useState<"ok" | "wrong" | null>(null);
  const [mistake, setMistake] = useState<Mistake | null>(null);
  const [tierToast, setTierToast] = useState<number | null>(null);
  const [result, setResult] = useState<RunnerResult | null>(null);
  const [stats, setStats] = useState<RunStats | null>(null);
  const [best, setBest] = useState(0);
  const [newBest, setNewBest] = useState(false);
  const frame = useFrameSize();

  const t = getT(lang);
  const rt = getRunnerT(lang);
  const rtl = isRtl(lang);

  useEffect(() => {
    setBest(readBest());
  }, []);

  // Create the engine once the art, the question bank and the references are in.
  useEffect(() => {
    let cancelled = false;
    setPhase("loading");
    Promise.all([loadRunnerImages(), loadQuestionBank(lang), loadBibleRefs()])
      .then(([images]) => {
        if (cancelled || !canvasRef.current) return;
        engineRef.current = new RunnerEngine(canvasRef.current, images, lang, {
          onHud: setHud,
          onQuestion: (q) => {
            if (answerTimer.current) window.clearTimeout(answerTimer.current);
            setFeedback(null);
            setQuestion(q);
          },
          onAnswer: (ok, q) => {
            setFeedback(ok ? "ok" : "wrong");
            if (!ok) setMistake({ key: Date.now(), id: q.id, correctAnswer: q.answers[q.safe] });
            if (answerTimer.current) window.clearTimeout(answerTimer.current);
            answerTimer.current = window.setTimeout(() => {
              setQuestion(null);
              setFeedback(null);
            }, 1000);
          },
          onTier: (tier) => {
            sfx.playLevelUp();
            music.playLevel(tier);
            setTierToast(tier);
            if (tierTimer.current) window.clearTimeout(tierTimer.current);
            tierTimer.current = window.setTimeout(() => setTierToast(null), 1800);
          },
          onPauseChange: (paused) => setPhase(paused ? "paused" : "playing"),
          onGameOver: (r) => {
            music.stop();
            const prev = readBest();
            const isNew = r.score > prev;
            if (isNew) {
              try {
                localStorage.setItem(BEST_KEY, String(r.score));
              } catch {
                /* ignore */
              }
            }
            setBest(Math.max(prev, r.score));
            setNewBest(isNew);
            setResult(r);
            setStats(summarizeRun(r.records, r.bestStreak));
            setQuestion(null);
            setPhase("over");
          },
        });
        setPhase("ready");
      })
      .catch(() => {
        if (!cancelled) setPhase("error");
      });
    return () => {
      cancelled = true;
      engineRef.current?.destroy();
      engineRef.current = null;
      if (answerTimer.current) window.clearTimeout(answerTimer.current);
      if (tierTimer.current) window.clearTimeout(tierTimer.current);
    };
  }, [lang]);

  const begin = () => {
    sfx.preload();
    setResult(null);
    setStats(null);
    setQuestion(null);
    setFeedback(null);
    setMistake(null);
    setTierToast(null);
    setNewBest(false);
    music.playLevel(1);
    engineRef.current?.start();
    setPhase("playing");
  };

  const exit = () => {
    engineRef.current?.destroy();
    engineRef.current = null;
    onExit();
  };

  // Every button tap plays the game's click sound, like the main game.
  const onRootPointerDown = (e: React.PointerEvent) => {
    sfx.preload();
    if ((e.target as HTMLElement).closest("button")) sfx.playClick();
  };

  const promptPx = Math.round(Math.max(16, Math.min(23, frame.w * 0.048)));
  const answerPx = Math.round(Math.max(14, Math.min(20, frame.w * 0.04)));
  const slingSecs = Math.ceil((1 - hud.sling) * 15);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black select-none"
      onPointerDown={onRootPointerDown}
    >
      <div
        className="relative overflow-hidden bg-[#f3d79f] touch-none"
        style={{ width: frame.w || "100%", height: frame.h || "100%" }}
      >
        <canvas
          ref={canvasRef}
          className="absolute inset-0 h-full w-full"
          style={{ touchAction: "none" }}
        />

        {(phase === "playing" || phase === "paused") && (
          <>
            {/* Top HUD */}
            <div
              className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-start justify-between px-3"
              style={{ paddingTop: "max(10px, env(safe-area-inset-top))" }}
              dir="ltr"
            >
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  aria-label={rt("pause")}
                  onClick={() => engineRef.current?.pause()}
                  className="pointer-events-auto flex h-10 w-10 items-center justify-center rounded-full border border-amber-100/60 bg-black/35 text-amber-50 backdrop-blur active:scale-95"
                >
                  <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden>
                    <rect x="6" y="5" width="4" height="14" rx="1" fill="currentColor" />
                    <rect x="14" y="5" width="4" height="14" rx="1" fill="currentColor" />
                  </svg>
                </button>
                <div className="flex gap-0.5 rounded-full bg-black/30 px-2 py-1 backdrop-blur">
                  {[0, 1, 2].map((i) => (
                    <span
                      key={i}
                      className={`text-xl leading-none transition-all duration-200 ${
                        i < hud.lives
                          ? "text-rose-400 drop-shadow-[0_0_6px_rgba(255,110,130,0.8)]"
                          : "scale-90 text-white/25"
                      }`}
                    >
                      ♥
                    </span>
                  ))}
                </div>
              </div>
              <div className="flex flex-col items-end gap-1">
                <div className="rounded-full bg-black/35 px-3 py-0.5 text-2xl font-bold tabular-nums text-amber-50 drop-shadow backdrop-blur">
                  {hud.score.toLocaleString()}
                </div>
                <div className="flex items-center gap-1.5">
                  {hud.multiplier > 1 && (
                    <span
                      key={hud.multiplier}
                      className="rounded-full bg-gradient-to-b from-amber-200 to-amber-500 px-2 py-0.5 text-sm font-extrabold text-amber-950 shadow-[0_0_14px_rgba(255,200,80,0.9)] animate-in zoom-in duration-300"
                    >
                      x{hud.multiplier}
                    </span>
                  )}
                  <span className="flex items-center gap-1 rounded-full bg-black/30 px-2 py-0.5 text-sm font-semibold tabular-nums text-amber-50 backdrop-blur">
                    <img src={mannaIcon} alt="" className="h-4 w-4" />
                    {hud.manna}
                  </span>
                </div>
              </div>
            </div>

            {/* Question card */}
            {question && (
              <div
                className="pointer-events-none absolute inset-x-0 z-10 flex justify-center px-3"
                style={{ top: "calc(max(10px, env(safe-area-inset-top)) + 72px)" }}
              >
                <div
                  className={`w-full max-w-[560px] rounded-2xl border-2 bg-[#fff6dd]/95 px-3 py-2.5 shadow-[0_6px_24px_rgba(60,30,0,0.35)] transition-colors duration-200 ${
                    feedback === "ok"
                      ? "border-emerald-500"
                      : feedback === "wrong"
                        ? "border-rose-500"
                        : "border-amber-700/70"
                  } animate-in fade-in slide-in-from-top-2 duration-300`}
                >
                  <p
                    dir={rtl ? "rtl" : "ltr"}
                    className="text-center font-semibold leading-snug text-[#3a220c]"
                    style={{ fontSize: promptPx }}
                  >
                    {question.prompt}
                  </p>
                  {/* Answers in lane order (left, center, right) regardless of text direction. */}
                  <div className="mt-2 grid grid-cols-3 gap-1.5" dir="ltr">
                    {question.answers.map((a, i) => (
                      <div
                        key={i}
                        dir={rtl ? "rtl" : "ltr"}
                        className={`flex min-h-[2.2em] items-center justify-center rounded-xl border px-1 text-center font-bold leading-tight break-words transition-colors duration-200 ${
                          feedback && i === question.safe
                            ? "border-emerald-600 bg-emerald-500 text-white"
                            : "border-amber-800/30 bg-amber-100 text-[#3a220c]"
                        }`}
                        style={{ fontSize: answerPx }}
                      >
                        {a}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {tierToast !== null && (
              <div className="pointer-events-none absolute inset-x-0 top-[40%] z-10 flex justify-center">
                <div className="rounded-full bg-black/50 px-5 py-1.5 text-lg font-bold tracking-[0.2em] text-amber-100 shadow-[0_0_30px_rgba(255,200,120,0.6)] backdrop-blur animate-in zoom-in duration-300">
                  {t("level")} {tierToast}
                </div>
              </div>
            )}

            {/* Mistake banner, placed just under the question card. */}
            <div
              className="pointer-events-none absolute inset-x-0 top-0 z-20"
              style={{ height: "48%" }}
            >
              <MistakeBanner mistake={mistake} lang={lang} t={t} onDone={() => setMistake(null)} />
            </div>

            {/* Sling */}
            <button
              type="button"
              aria-label={rt("sling")}
              onPointerDown={(e) => {
                e.stopPropagation();
                engineRef.current?.fireSling();
              }}
              className="absolute z-10 flex h-[74px] w-[74px] flex-col items-center justify-center rounded-full p-[4px] active:scale-95"
              style={{
                right: 14,
                bottom: "max(16px, env(safe-area-inset-bottom))",
                background: `conic-gradient(#ffd75e ${hud.sling * 360}deg, rgba(0,0,0,0.35) 0deg)`,
              }}
            >
              <span
                className={`flex h-full w-full flex-col items-center justify-center rounded-full border border-amber-900/30 ${
                  hud.sling >= 1
                    ? "bg-amber-700 text-amber-50 shadow-[0_0_18px_rgba(255,210,100,0.9)]"
                    : "bg-stone-700/90 text-stone-200"
                }`}
              >
                <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden>
                  <path
                    d="M5 4c1 6 4 9 7 9s6-3 7-9"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                  <circle cx="12" cy="15.5" r="3" fill="currentColor" />
                </svg>
                <span className="text-[10px] font-bold leading-none">
                  {hud.sling >= 1 ? rt("sling") : `${slingSecs}s`}
                </span>
              </span>
            </button>
          </>
        )}

        {phase === "loading" && (
          <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/40 text-amber-50">
            {t("loading")}
          </div>
        )}

        {phase === "error" && (
          <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-4 bg-black/60 px-6 text-center text-amber-50">
            <MenuButton onClick={exit}>{rt("back")}</MenuButton>
          </div>
        )}

        {phase === "ready" && (
          <div
            className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-black/35 px-6 text-center backdrop-blur-[2px]"
            dir={rtl ? "rtl" : "ltr"}
          >
            <BackButton label={rt("back")} onClick={exit} />
            <h2 className="text-3xl font-extrabold tracking-wide text-amber-50 drop-shadow-[0_2px_12px_rgba(120,60,0,0.8)]">
              {rt("menuButton")}
            </h2>
            <ul className="mt-5 max-w-[340px] space-y-2 rounded-2xl bg-black/45 p-4 text-sm leading-snug text-amber-50 backdrop-blur">
              <li>{rt("hintTouch")}</li>
              <li>{rt("hintKeys")}</li>
              <li className="font-semibold text-amber-200">{rt("hintGates")}</li>
            </ul>
            <button
              type="button"
              onClick={begin}
              className="mt-7 rounded-full bg-amber-100 px-12 py-4 text-lg font-bold tracking-[0.25em] text-stone-900 shadow-[0_0_50px_rgba(255,200,140,0.7)] transition-transform active:scale-95"
            >
              {t("begin")}
            </button>
            {best > 0 && (
              <p className="mt-4 text-sm text-amber-100/90">
                {t("best")}: <span className="font-bold tabular-nums">{best.toLocaleString()}</span>
              </p>
            )}
            <p className="mt-2 text-[11px] text-amber-100/70">{rt("prototypeNote")}</p>
          </div>
        )}

        {phase === "paused" && (
          <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-4 bg-black/55 backdrop-blur-sm">
            <h2 className="text-3xl font-bold tracking-[0.2em] text-amber-50">{rt("paused")}</h2>
            <button
              type="button"
              onClick={() => engineRef.current?.resume()}
              className="rounded-full bg-amber-100 px-12 py-3.5 text-lg font-bold tracking-[0.2em] text-stone-900 shadow-[0_0_40px_rgba(255,200,140,0.6)] active:scale-95"
            >
              {rt("resume")}
            </button>
            <MenuButton onClick={exit}>{t("mainMenu")}</MenuButton>
          </div>
        )}

        {phase === "over" && result && (
          <div className="absolute inset-0 z-30 overflow-y-auto overscroll-contain bg-black/60 backdrop-blur-sm">
            <div
              className="flex min-h-full flex-col items-center justify-center px-4 py-8 text-center"
              dir={rtl ? "rtl" : "ltr"}
            >
              <h2 className="text-2xl font-bold tracking-[0.2em] text-amber-50">{rt("runOver")}</h2>
              {newBest && (
                <div className="mt-2 rounded-full bg-amber-300/25 px-3 py-0.5 text-xs font-semibold tracking-widest text-amber-100">
                  {t("newPersonalBest")}
                </div>
              )}
              <div className="mt-3 text-5xl font-extrabold tabular-nums text-amber-50 drop-shadow-[0_0_20px_rgba(255,190,90,0.6)]">
                {result.score.toLocaleString()}
              </div>
              <div className="text-[10px] uppercase tracking-[0.3em] text-amber-200/70">
                {t("score")}
              </div>
              <div className="mt-4 grid w-[340px] max-w-[92vw] grid-cols-3 gap-1 rounded-2xl border border-amber-200/25 bg-black/45 p-3">
                <Stat value={`${result.distance.toLocaleString()} m`} label={rt("distance")} />
                <Stat value={String(result.manna)} label={rt("manna")} />
                <Stat value={best.toLocaleString()} label={t("best")} />
              </div>
              {stats && <RunSummary stats={stats} lang={lang} t={t} />}
              <p className="mt-3 text-[11px] text-amber-100/60">{rt("prototypeNote")}</p>
              <div className="mt-5 flex flex-wrap justify-center gap-3">
                <button
                  type="button"
                  onClick={begin}
                  className="rounded-full bg-amber-100 px-9 py-3 font-bold tracking-[0.2em] text-stone-900 shadow-[0_0_40px_rgba(255,200,140,0.6)] active:scale-95"
                >
                  {t("tryAgain")}
                </button>
                <MenuButton onClick={exit}>{t("mainMenu")}</MenuButton>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function Stat({ value, label }: { value: string; label: string }) {
  return (
    <div className="flex flex-col items-center">
      <span className="text-lg font-semibold tabular-nums text-amber-50">{value}</span>
      <span className="text-[9px] uppercase leading-tight tracking-[0.15em] text-amber-200/60">
        {label}
      </span>
    </div>
  );
}

function MenuButton({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded-full border border-amber-200/60 bg-black/40 px-8 py-3 font-semibold tracking-[0.15em] text-amber-50 backdrop-blur active:scale-95"
    >
      {children}
    </button>
  );
}

function BackButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className="absolute start-3 flex items-center gap-1 rounded-full border border-amber-100/60 bg-black/40 px-3 py-2 text-sm font-semibold text-amber-50 backdrop-blur active:scale-95"
      style={{ top: "max(12px, env(safe-area-inset-top))" }}
    >
      <span aria-hidden className="rtl:rotate-180">
        ←
      </span>
      {label}
    </button>
  );
}
