import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { loadQuestionBank, type GameQuestion, type Language } from "@/components/game/questionBank";
import { getT } from "@/components/game/i18n";
import { isRtl, loadBibleRefs } from "@/components/game/bibleRefs";
import { MistakeBanner, type Mistake } from "@/components/game/MistakeBanner";
import { RunSummary } from "@/components/game/RunSummary";
import { summarizeRun, type RunStats } from "@/components/game/runLog";
import { music } from "@/lib/music";
import { sfx } from "@/lib/sfx";
import { RunnerEngine, type RunnerHud, type RunnerResult } from "./engine";
import { loadRunnerImages, MANNA_ICON_URL } from "./runnerAssets";
import { getRunnerT } from "../runnerStrings";

// Prototype scores stay on the device (never sent to the leaderboard).
// The hidden Egypt map keeps its own best so it never overwrites the main one.
const BEST_KEY = "btr_runner_best_egypt";

type Phase = "loading" | "ready" | "playing" | "paused" | "over" | "error";

const EMPTY_HUD: RunnerHud = {
  lives: 3,
  score: 0,
  manna: 0,
  multiplier: 1,
  sling: 1,
  distance: 0,
  lane: 1,
};

const SERIF = '"Cormorant Garamond", "Noto Serif", Georgia, serif';
const SAFE_TOP = "max(10px, env(safe-area-inset-top))";
const SAFE_BOTTOM = "max(16px, env(safe-area-inset-bottom))";

// Small keyframe set for the overlays (honours reduced motion).
const STYLES = `
@keyframes rg-shine { 0% { background-position: 160% 0; } 60%, 100% { background-position: -60% 0; } }
@keyframes rg-float { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-5px); } }
@keyframes rg-glow { 0%, 100% { box-shadow: 0 0 0 2px rgba(255,236,190,.35), 0 8px 28px rgba(255,170,60,.45); } 50% { box-shadow: 0 0 0 2px rgba(255,236,190,.6), 0 8px 44px rgba(255,190,80,.85); } }
@keyframes rg-rise { from { opacity: 0; transform: translateY(14px) scale(.98); } to { opacity: 1; transform: none; } }
@keyframes rg-pop { 0% { transform: scale(1); } 40% { transform: scale(1.45); } 100% { transform: scale(.85); } }
@keyframes rg-ready { 0%, 100% { filter: drop-shadow(0 0 6px rgba(255,210,110,.7)); } 50% { filter: drop-shadow(0 0 16px rgba(255,220,130,1)); } }
@keyframes rg-badge { 0% { transform: scale(.4) rotate(-20deg); opacity: 0; } 60% { transform: scale(1.2) rotate(6deg); opacity: 1; } 100% { transform: none; } }
.rg-logo { background: linear-gradient(100deg, #f6d27a 0%, #fff4cf 18%, #e3a63c 36%, #f9dc8c 50%, #b8741f 70%, #f6d27a 100%); background-size: 220% 100%; -webkit-background-clip: text; background-clip: text; color: transparent; animation: rg-shine 5.5s ease-in-out infinite; }
.rg-float { animation: rg-float 3.4s ease-in-out infinite; }
.rg-cta { animation: rg-glow 2.2s ease-in-out infinite; transition: transform .15s ease; }
.rg-cta:hover { transform: translateY(-1px) scale(1.03); }
.rg-cta:active { transform: scale(.96); }
.rg-rise { animation: rg-rise .45s cubic-bezier(.2,.8,.2,1) both; }
.rg-pop { animation: rg-pop .4s ease-out both; }
.rg-ready { animation: rg-ready 1.6s ease-in-out infinite; }
.rg-badge { animation: rg-badge .45s cubic-bezier(.2,.8,.2,1.2) both; }
@media (prefers-reduced-motion: reduce) {
  .rg-logo, .rg-float, .rg-cta, .rg-rise, .rg-pop, .rg-ready, .rg-badge { animation: none; }
}
`;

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
  const mannaRef = useRef<HTMLImageElement>(null);
  const engineRef = useRef<RunnerEngine | null>(null);
  const answerTimer = useRef<number | null>(null);
  const tierTimer = useRef<number | null>(null);
  const [phase, setPhase] = useState<Phase>("loading");
  const [hud, setHud] = useState<RunnerHud>(EMPTY_HUD);
  const [question, setQuestion] = useState<GameQuestion | null>(null);
  const [feedback, setFeedback] = useState<"ok" | "wrong" | null>(null);
  const [chosen, setChosen] = useState(1);
  const [mistake, setMistake] = useState<Mistake | null>(null);
  const [tierToast, setTierToast] = useState<number | null>(null);
  const [result, setResult] = useState<RunnerResult | null>(null);
  const [stats, setStats] = useState<RunStats | null>(null);
  const [best, setBest] = useState(0);
  const [newBest, setNewBest] = useState(false);
  const frame = useFrameSize();
  const laneRef = useRef(1);
  laneRef.current = hud.lane;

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
            setChosen(laneRef.current);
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
        // Dev-only handle so screenshot scripts can drive the engine.
        if (import.meta.env.DEV) (window as unknown as { __runner?: unknown }).__runner = engineRef.current;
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

  // Collected manna flies to the HUD counter.
  const inRun = phase === "playing" || phase === "paused";
  useLayoutEffect(() => {
    if (!inRun) return;
    const place = () => {
      const icon = mannaRef.current?.getBoundingClientRect();
      const cv = canvasRef.current?.getBoundingClientRect();
      if (icon && cv)
        engineRef.current?.setMannaTarget(icon.left + icon.width / 2 - cv.left, icon.top + icon.height / 2 - cv.top);
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [inRun, frame.w, frame.h]);

  const begin = () => {
    sfx.preload();
    setResult(null);
    setStats(null);
    setQuestion(null);
    setFeedback(null);
    setMistake(null);
    setTierToast(null);
    setNewBest(false);
    setHud(EMPTY_HUD);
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

  const promptPx = Math.round(Math.max(18, Math.min(26, frame.w * 0.055)));
  const answerPx = Math.round(Math.max(14, Math.min(19, frame.w * 0.04)));
  const slingSecs = Math.ceil((1 - hud.sling) * 15);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black select-none"
      onPointerDown={onRootPointerDown}
    >
      <style>{STYLES}</style>
      <div
        className="relative overflow-hidden bg-[#f3d79f] touch-none"
        style={{ width: frame.w || "100%", height: frame.h || "100%" }}
      >
        <canvas
          ref={canvasRef}
          className="absolute inset-0 h-full w-full"
          style={{ touchAction: "none" }}
        />

        {inRun && (
          <>
            {/* Top HUD: fixed left-to-right layout in every language (numbers and icons only). */}
            <div
              className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-start justify-between"
              style={{
                paddingTop: SAFE_TOP,
                paddingLeft: "max(12px, env(safe-area-inset-left))",
                paddingRight: "max(12px, env(safe-area-inset-right))",
              }}
              dir="ltr"
            >
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  aria-label={rt("pause")}
                  onClick={() => engineRef.current?.pause()}
                  className="pointer-events-auto flex h-11 w-11 items-center justify-center rounded-full text-[#fff1cf] active:scale-95"
                  style={plate(true)}
                >
                  <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden>
                    <rect x="6" y="5" width="4" height="14" rx="1.2" fill="currentColor" />
                    <rect x="14" y="5" width="4" height="14" rx="1.2" fill="currentColor" />
                  </svg>
                </button>
                <div className="flex items-center gap-1 rounded-full px-2 py-1.5" style={plate(false)}>
                  {[0, 1, 2].map((i) => (
                    <Heart key={`${i}-${i < hud.lives}`} full={i < hud.lives} />
                  ))}
                </div>
              </div>
              <div className="flex flex-col items-end gap-1.5">
                <div
                  className="rounded-2xl px-3.5 py-0.5 text-[26px] font-extrabold leading-tight tabular-nums text-[#fff4d6]"
                  style={{ ...plate(false), textShadow: "0 2px 0 rgba(60,25,0,.6), 0 0 14px rgba(255,190,90,.35)" }}
                >
                  {hud.score.toLocaleString("en-US")}
                </div>
                <div className="flex items-center gap-1.5">
                  {hud.multiplier > 1 && <ComboBadge key={hud.multiplier} value={hud.multiplier} />}
                  <span
                    className="flex items-center gap-1.5 rounded-full py-0.5 pe-2.5 ps-1 text-[15px] font-bold tabular-nums text-[#fff1cf]"
                    style={plate(false)}
                  >
                    <img ref={mannaRef} src={MANNA_ICON_URL} alt="" className="h-6 w-6 drop-shadow-[0_0_6px_rgba(255,210,110,.8)]" />
                    {hud.manna}
                  </span>
                </div>
              </div>
            </div>

            {/* Question card */}
            {question && (
              <div
                className="pointer-events-none absolute inset-x-0 z-10 flex justify-center px-3"
                style={{ top: `calc(${SAFE_TOP} + 70px)` }}
              >
                <div
                  className="relative w-full max-w-[560px] rounded-[18px] px-3.5 pb-3 pt-3 animate-in fade-in slide-in-from-top-3 duration-300"
                  style={{
                    background:
                      "radial-gradient(120% 90% at 50% 0%, #fffaf0 0%, #f9ecc9 55%, #efd9a6 100%)",
                    boxShadow:
                      feedback === "ok"
                        ? "0 0 0 2px #2f9e5b, 0 0 0 5px rgba(255,248,225,.75), 0 10px 30px rgba(40,90,30,.45)"
                        : feedback === "wrong"
                          ? "0 0 0 2px #c2412d, 0 0 0 5px rgba(255,248,225,.75), 0 10px 30px rgba(120,20,10,.45)"
                          : "0 0 0 1.5px #9a6a2c, 0 0 0 4px rgba(255,244,214,.7), 0 0 0 5.5px rgba(120,76,30,.55), 0 12px 30px rgba(60,30,0,.4)",
                    transition: "box-shadow .2s",
                  }}
                >
                  <CardCorners />
                  <p
                    dir={rtl ? "rtl" : "ltr"}
                    className="px-1 text-center leading-[1.15] text-[#3a1f08]"
                    style={{ fontSize: promptPx, fontFamily: SERIF, fontWeight: 600 }}
                  >
                    {question.prompt}
                  </p>
                  <div className="mx-auto my-2 h-px w-2/3 bg-gradient-to-r from-transparent via-[#9a6a2c]/60 to-transparent" />
                  {/* Answers in lane order (left, center, right) regardless of text direction. */}
                  <div className="grid grid-cols-3 gap-1.5" dir="ltr">
                    {question.answers.map((a, i) => {
                      const right = feedback && i === question.safe;
                      const wrong = feedback === "wrong" && i === chosen && i !== question.safe;
                      const here = !feedback && i === hud.lane;
                      return (
                        <div
                          key={i}
                          dir={rtl ? "rtl" : "ltr"}
                          className="relative flex min-h-[2.5em] items-center justify-center rounded-xl px-1 py-1 text-center font-bold leading-tight break-words transition-all duration-150"
                          style={{
                            fontSize: answerPx,
                            color: right || wrong ? "#fff" : "#3a1f08",
                            background: right
                              ? "linear-gradient(#3fb36c, #23864a)"
                              : wrong
                                ? "linear-gradient(#d65a43, #a8321f)"
                                : here
                                  ? "linear-gradient(#fff3c4, #f4cf76)"
                                  : "linear-gradient(#fbf0d2, #ecd7a4)",
                            boxShadow: here
                              ? "0 0 0 2px #c48a2a, 0 0 14px rgba(255,190,70,.75), inset 0 1px 0 rgba(255,255,255,.8)"
                              : "0 0 0 1px rgba(120,76,30,.35), inset 0 1px 0 rgba(255,255,255,.7)",
                            transform: here ? "translateY(-1px)" : undefined,
                          }}
                        >
                          {here && (
                            <span
                              aria-hidden
                              className="absolute -top-[7px] left-1/2 h-0 w-0 -translate-x-1/2 border-x-[6px] border-t-[7px] border-x-transparent border-t-[#c48a2a]"
                            />
                          )}
                          {a}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {tierToast !== null && (
              <div className="pointer-events-none absolute inset-x-0 top-[42%] z-10 flex justify-center">
                <div
                  className="rounded-full px-6 py-2 text-xl font-bold tracking-[0.2em] text-[#fff1cf] animate-in zoom-in duration-300"
                  style={{ ...plate(false), fontFamily: SERIF, boxShadow: "0 0 34px rgba(255,200,120,.6)" }}
                >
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
            <SlingButton
              charge={hud.sling}
              label={hud.sling >= 1 ? rt("sling") : `${slingSecs}s`}
              aria={rt("sling")}
              onFire={() => engineRef.current?.fireSling()}
            />
          </>
        )}

        {phase === "loading" && (
          <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-[#2a1608]/70 text-amber-50">
            <span className="h-9 w-9 animate-spin rounded-full border-[3px] border-amber-200/30 border-t-amber-200" />
            <span style={{ fontFamily: SERIF, fontSize: 20 }}>{t("loading")}</span>
          </div>
        )}

        {phase === "error" && (
          <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-4 bg-black/60 px-6 text-center text-amber-50">
            <MenuButton onClick={exit}>{rt("back")}</MenuButton>
          </div>
        )}

        {phase === "ready" && (
          <div
            className="absolute inset-0 z-30 flex flex-col items-center px-6 text-center"
            style={{
              background:
                "linear-gradient(180deg, rgba(30,14,4,.55) 0%, rgba(30,14,4,.15) 38%, rgba(30,14,4,.1) 55%, rgba(30,14,4,.7) 100%)",
              paddingTop: `calc(${SAFE_TOP} + 64px)`,
              paddingBottom: SAFE_BOTTOM,
            }}
            dir={rtl ? "rtl" : "ltr"}
          >
            <BackButton label={rt("back")} onClick={exit} />
            <Logo subtitle={rt("menuButton")} />
            <ul
              className="rg-rise mt-5 w-full max-w-[340px] space-y-1.5 rounded-2xl p-3.5 text-[13px] leading-snug text-[#fff1cf]"
              style={{ ...plate(false), animationDelay: ".15s" }}
            >
              <li className="flex items-start gap-2">
                <HintIcon kind="swipe" />
                <span className="flex-1 text-start">{rt("hintTouch")}</span>
              </li>
              <li className="flex items-start gap-2">
                <HintIcon kind="keys" />
                <span className="flex-1 text-start">{rt("hintKeys")}</span>
              </li>
              <li className="flex items-start gap-2 font-semibold text-[#ffd98a]">
                <HintIcon kind="gate" />
                <span className="flex-1 text-start">{rt("hintGates")}</span>
              </li>
            </ul>
            <div className="flex-1" />
            <button
              type="button"
              data-runner-begin
              onClick={begin}
              className="rg-cta rg-rise rounded-full px-14 py-4 text-xl font-bold tracking-[0.25em] text-[#3a1f08]"
              style={{ ...goldButton, animationDelay: ".3s" }}
            >
              {t("begin")}
            </button>
            {best > 0 && (
              <p className="rg-rise mt-3 text-sm text-amber-100/90" style={{ animationDelay: ".4s" }}>
                {t("best")}: <span className="font-bold tabular-nums">{best.toLocaleString("en-US")}</span>
              </p>
            )}
            <p className="mt-2 text-[11px] text-amber-100/70">{rt("prototypeNote")}</p>
          </div>
        )}

        {phase === "paused" && (
          <div className="absolute inset-0 z-30 flex items-center justify-center bg-[#1c0e04]/60 px-6 backdrop-blur-sm">
            <Panel>
              <h2
                className="text-center text-3xl font-semibold tracking-[0.18em] text-[#fff1cf]"
                style={{ fontFamily: SERIF }}
              >
                {rt("paused")}
              </h2>
              <div className="mt-5 flex flex-col items-center gap-3">
                <button
                  type="button"
                  onClick={() => engineRef.current?.resume()}
                  className="rg-cta rounded-full px-12 py-3.5 text-lg font-bold tracking-[0.2em] text-[#3a1f08]"
                  style={goldButton}
                >
                  {rt("resume")}
                </button>
                <MenuButton onClick={exit}>{t("mainMenu")}</MenuButton>
              </div>
            </Panel>
          </div>
        )}

        {phase === "over" && result && (
          <div className="absolute inset-0 z-30 overflow-y-auto overscroll-contain bg-[#1c0e04]/75">
            <div
              className="flex min-h-full flex-col items-center justify-center px-4 text-center"
              style={{ paddingTop: `calc(${SAFE_TOP} + 16px)`, paddingBottom: `calc(${SAFE_BOTTOM} + 16px)` }}
              dir={rtl ? "rtl" : "ltr"}
            >
              <Panel>
                <h2
                  className="text-[28px] font-semibold tracking-[0.16em] text-[#fff1cf]"
                  style={{ fontFamily: SERIF }}
                >
                  {rt("runOver")}
                </h2>
                {newBest && (
                  <div
                    className="rg-badge mx-auto mt-2 w-fit rounded-full px-3 py-0.5 text-xs font-bold tracking-widest text-[#3a1f08]"
                    style={goldButton}
                  >
                    {t("newPersonalBest")}
                  </div>
                )}
                <div
                  className="rg-logo mt-2 text-6xl font-extrabold tabular-nums"
                  style={{ filter: "drop-shadow(0 2px 0 rgba(70,30,0,.6)) drop-shadow(0 0 18px rgba(255,190,90,.45))" }}
                >
                  {result.score.toLocaleString("en-US")}
                </div>
                <div className="text-[10px] uppercase tracking-[0.3em] text-amber-200/70">{t("score")}</div>
                <div className="mt-4 grid grid-cols-3 gap-1 rounded-2xl border border-[#e8c37a]/25 bg-black/30 p-3">
                  <Stat value={`${result.distance.toLocaleString("en-US")} m`} label={rt("distance")} />
                  <Stat
                    value={String(result.manna)}
                    label={rt("manna")}
                    icon={<img src={MANNA_ICON_URL} alt="" className="h-4 w-4" />}
                  />
                  <Stat value={best.toLocaleString("en-US")} label={t("best")} />
                </div>
                {stats && (
                  <div className="[&>*]:!w-full">
                    <RunSummary stats={stats} lang={lang} t={t} />
                  </div>
                )}
                <div className="mt-5 flex flex-wrap justify-center gap-3">
                  <button
                    type="button"
                    onClick={begin}
                    className="rg-cta rounded-full px-9 py-3 font-bold tracking-[0.2em] text-[#3a1f08]"
                    style={goldButton}
                  >
                    {t("tryAgain")}
                  </button>
                  <MenuButton onClick={exit}>{t("mainMenu")}</MenuButton>
                </div>
                <p className="mt-3 text-[11px] text-amber-100/60">{rt("prototypeNote")}</p>
              </Panel>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ----- Styling helpers -----

/** Dark bronze HUD plate with a thin gold rim. */
function plate(round: boolean): React.CSSProperties {
  return {
    background: "linear-gradient(180deg, rgba(74,42,18,.82), rgba(34,18,7,.82))",
    boxShadow:
      "inset 0 1px 0 rgba(255,226,160,.35), 0 0 0 1px rgba(232,195,122,.55), 0 3px 10px rgba(20,8,0,.35)",
    backdropFilter: "blur(4px)",
    WebkitBackdropFilter: "blur(4px)",
    borderRadius: round ? 9999 : undefined,
  };
}

const goldButton: React.CSSProperties = {
  background: "linear-gradient(180deg, #fff3c8 0%, #f6cf6e 45%, #d89a35 100%)",
  border: "1px solid rgba(120,70,10,.6)",
  textShadow: "0 1px 0 rgba(255,250,230,.7)",
};

function Panel({ children }: { children: React.ReactNode }) {
  return (
    <div
      className="rg-rise relative w-full max-w-[360px] rounded-3xl px-5 py-6"
      style={{
        background: "linear-gradient(180deg, rgba(82,48,20,.94), rgba(38,20,8,.96))",
        boxShadow:
          "inset 0 1px 0 rgba(255,226,160,.35), 0 0 0 1.5px rgba(232,195,122,.7), 0 0 0 5px rgba(60,30,8,.55), 0 20px 50px rgba(0,0,0,.5)",
      }}
    >
      {children}
    </div>
  );
}

function Logo({ subtitle }: { subtitle: string }) {
  return (
    <div className="rg-float flex flex-col items-center" dir="ltr">
      <div
        className="rg-logo text-[44px] font-semibold uppercase leading-[0.9] tracking-[0.08em]"
        style={{
          fontFamily: SERIF,
          filter: "drop-shadow(0 2px 0 #5a2c08) drop-shadow(0 4px 10px rgba(40,15,0,.6))",
        }}
      >
        Bible Trivia
      </div>
      <div className="mt-1 flex items-center gap-3">
        <span className="h-[2px] w-12 bg-gradient-to-r from-transparent to-[#f6d27a]" />
        <span
          className="rg-logo text-[64px] font-semibold uppercase leading-[0.95] tracking-[0.18em]"
          style={{
            fontFamily: SERIF,
            filter: "drop-shadow(0 3px 0 #5a2c08) drop-shadow(0 6px 14px rgba(40,15,0,.6))",
          }}
        >
          Run
        </span>
        <span className="h-[2px] w-12 bg-gradient-to-l from-transparent to-[#f6d27a]" />
      </div>
      <div
        className="mt-2 rounded-full px-4 py-1 text-[13px] font-semibold tracking-wider text-[#fff1cf]"
        style={plate(true)}
      >
        {subtitle}
      </div>
    </div>
  );
}

function Heart({ full }: { full: boolean }) {
  return (
    <svg viewBox="0 0 24 22" width="22" height="20" aria-hidden className={full ? "" : "rg-pop"}>
      <defs>
        <linearGradient id="rg-heart" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ff8a8a" />
          <stop offset="0.55" stopColor="#e0283c" />
          <stop offset="1" stopColor="#8e0f22" />
        </linearGradient>
      </defs>
      <path
        d="M12 21s-8.6-5.4-10.6-10.3C-.1 6.9 2.4 2 6.6 2c2.4 0 4 1.4 5.4 3.3C13.4 3.4 15 2 17.4 2c4.2 0 6.7 4.9 5.2 8.7C20.6 15.6 12 21 12 21z"
        fill={full ? "url(#rg-heart)" : "rgba(30,14,4,.6)"}
        stroke={full ? "#5a0a14" : "rgba(232,195,122,.45)"}
        strokeWidth="1.2"
      />
      {full && <ellipse cx="7.4" cy="7" rx="2.6" ry="1.7" fill="rgba(255,255,255,.55)" transform="rotate(-30 7.4 7)" />}
    </svg>
  );
}

function ComboBadge({ value }: { value: number }) {
  return (
    <span
      className="rg-badge flex h-9 items-center gap-0.5 rounded-full px-2.5 text-[17px] font-extrabold text-[#3a1f08]"
      style={{
        ...goldButton,
        boxShadow: "0 0 0 1px rgba(255,240,200,.6), 0 0 16px rgba(255,190,70,.85)",
      }}
    >
      <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden>
        <path
          d="M12 2c1 4 5 5.5 5 10.5A5 5 0 0 1 7 12.5c0-2 1-3.3 2-4.3.3 1.7 1.2 2.6 2.2 2.8C10.6 8 11 5 12 2z"
          fill="#b2410e"
        />
      </svg>
      ×{value}
    </span>
  );
}

function SlingButton({
  charge,
  label,
  aria,
  onFire,
}: {
  charge: number;
  label: string;
  aria: string;
  onFire: () => void;
}) {
  const ready = charge >= 1;
  const R = 36;
  const C = 2 * Math.PI * R;
  return (
    <button
      type="button"
      aria-label={aria}
      onPointerDown={(e) => {
        e.stopPropagation();
        onFire();
      }}
      className={`absolute z-10 h-[82px] w-[82px] rounded-full active:scale-95 ${ready ? "rg-ready" : ""}`}
      style={{
        right: "max(14px, env(safe-area-inset-right))",
        bottom: SAFE_BOTTOM,
        transition: "transform .1s",
      }}
    >
      <svg viewBox="0 0 82 82" width="82" height="82" className="absolute inset-0" aria-hidden>
        <defs>
          <radialGradient id="rg-sling-face" cx="0.4" cy="0.3" r="0.8">
            <stop offset="0" stopColor={ready ? "#a8682c" : "#6d5a48"} />
            <stop offset="1" stopColor={ready ? "#4a2508" : "#2d241c"} />
          </radialGradient>
          <linearGradient id="rg-sling-ring" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#fff1b8" />
            <stop offset="1" stopColor="#e0a03a" />
          </linearGradient>
        </defs>
        <circle cx="41" cy="41" r="40" fill="rgba(20,10,2,.55)" />
        <circle cx="41" cy="41" r={R} fill="none" stroke="rgba(255,235,190,.18)" strokeWidth="5" />
        <circle
          cx="41"
          cy="41"
          r={R}
          fill="none"
          stroke="url(#rg-sling-ring)"
          strokeWidth="5"
          strokeLinecap="round"
          strokeDasharray={`${C * charge} ${C}`}
          transform="rotate(-90 41 41)"
          style={{ transition: "stroke-dasharray .1s linear" }}
        />
        <circle cx="41" cy="41" r="31" fill="url(#rg-sling-face)" stroke="rgba(255,226,160,.5)" strokeWidth="1" />
        {/* Sling: two cords and a pouch with a stone. */}
        <g transform="translate(41 36)" stroke={ready ? "#ffe9b8" : "#bfae98"} fill="none" strokeLinecap="round">
          <path d="M-13 -11 C -9 -1, -6 4, -3 6" strokeWidth="2.2" />
          <path d="M13 -11 C 9 -1, 6 4, 3 6" strokeWidth="2.2" />
          <path d="M-5 5 Q 0 11 5 5" strokeWidth="3" />
        </g>
        <circle cx="41" cy="44" r="3.8" fill={ready ? "#e9e1d4" : "#8d8378"} />
      </svg>
      <span
        className={`absolute inset-x-0 bottom-[13px] text-center text-[10px] font-bold leading-none ${
          ready ? "text-[#ffe9b8]" : "text-stone-300"
        }`}
      >
        {label}
      </span>
    </button>
  );
}

function CardCorners() {
  const c = "absolute h-3 w-3 border-[#9a6a2c]/70";
  return (
    <>
      <span aria-hidden className={`${c} left-1.5 top-1.5 rounded-tl-md border-l-2 border-t-2`} />
      <span aria-hidden className={`${c} right-1.5 top-1.5 rounded-tr-md border-r-2 border-t-2`} />
      <span aria-hidden className={`${c} bottom-1.5 left-1.5 rounded-bl-md border-b-2 border-l-2`} />
      <span aria-hidden className={`${c} bottom-1.5 right-1.5 rounded-br-md border-b-2 border-r-2`} />
    </>
  );
}

function HintIcon({ kind }: { kind: "swipe" | "keys" | "gate" }) {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden className="mt-[1px] shrink-0">
      {kind === "swipe" && (
        <g fill="none" stroke="#ffd98a" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 12h16M4 12l3-3M4 12l3 3M20 12l-3-3M20 12l-3 3" />
          <path d="M12 4v16M12 4l-3 3M12 4l3 3M12 20l-3-3M12 20l3-3" opacity=".55" />
        </g>
      )}
      {kind === "keys" && (
        <g fill="none" stroke="#ffd98a" strokeWidth="1.6">
          <rect x="9" y="3" width="6" height="6" rx="1.2" />
          <rect x="2" y="11" width="6" height="6" rx="1.2" />
          <rect x="9" y="11" width="6" height="6" rx="1.2" />
          <rect x="16" y="11" width="6" height="6" rx="1.2" />
          <rect x="5" y="19" width="14" height="3" rx="1.2" opacity=".6" />
        </g>
      )}
      {kind === "gate" && (
        <g fill="#ffd98a">
          <rect x="3" y="3" width="18" height="3.2" rx="0.8" />
          <rect x="4.5" y="6" width="3.2" height="15" />
          <rect x="16.3" y="6" width="3.2" height="15" />
          <path d="M9.5 15.5l2 2 4-4.5" fill="none" stroke="#ffd98a" strokeWidth="1.8" strokeLinecap="round" />
        </g>
      )}
    </svg>
  );
}

function Stat({ value, label, icon }: { value: string; label: string; icon?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center">
      <span className="flex items-center gap-1 text-lg font-semibold tabular-nums text-amber-50" dir="ltr">
        {icon}
        {value}
      </span>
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
      className="rounded-full px-8 py-3 font-semibold tracking-[0.15em] text-[#fff1cf] transition-transform active:scale-95"
      style={plate(true)}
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
      className="absolute start-3 flex items-center gap-1.5 rounded-full px-3.5 py-2 text-sm font-semibold text-[#fff1cf] active:scale-95"
      style={{ ...plate(true), top: SAFE_TOP }}
    >
      <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden className="rtl:rotate-180">
        <path d="M15 4l-8 8 8 8" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      {label}
    </button>
  );
}
