import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { loadQuestionBank, type GameQuestion, type Language } from "@/components/game/questionBank";
import { getT } from "@/components/game/i18n";
import { isRtl, loadBibleRefs } from "@/components/game/bibleRefs";
import { MistakeBanner, type Mistake } from "@/components/game/MistakeBanner";
import { RunSummary } from "@/components/game/RunSummary";
import { summarizeRun, type RunStats } from "@/components/game/runLog";
import { music } from "@/lib/music";
import { sfx } from "@/lib/sfx";
import type { RunnerCallbacks, RunnerHud, RunnerResult } from "./engine";
import { loadPixelFont, MANNA_ICON_URL, PIXEL_FONT_STACK, PORTRAIT_URL } from "./runnerAssets";
import { getRunnerT } from "./runnerStrings";

// Prototype scores stay on the device (never sent to the leaderboard).
const BEST_KEY = "btr_runner_best";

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

const SAFE_TOP = "max(10px, env(safe-area-inset-top))";
const SAFE_BOTTOM = "max(16px, env(safe-area-inset-bottom))";

// Pixel palette of the pastoral map.
const INK = "#3a1f08";
const OUTLINE = "#4b271e";
const CREAM = "#f8f3e7";
const CREAM_SHADE = "#e2cca8";
const GREEN = "#46a83a";
const GREEN_DARK = "#2d6b2a";
const GREEN_LIGHT = "#86d46a";
const RED = "#d94f2c";

// Small keyframe set for the overlays (honours reduced motion). Steps keep
// the motion chunky, like the pixel art.
const STYLES = `
@keyframes rp-bob { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-4px); } }
@keyframes rp-rise { from { opacity: 0; transform: translateY(12px); } to { opacity: 1; transform: none; } }
@keyframes rp-pop { 0% { transform: scale(1); } 40% { transform: scale(1.4); } 100% { transform: scale(1); } }
@keyframes rp-badge { 0% { transform: scale(.4); opacity: 0; } 60% { transform: scale(1.2); opacity: 1; } 100% { transform: none; } }
@keyframes rp-pulse { 0%, 100% { transform: scale(1); } 50% { transform: scale(1.06); } }
@keyframes rp-drop { from { opacity: 0; transform: translateY(-14px); } to { opacity: 1; transform: none; } }
.rp-font { font-family: ${PIXEL_FONT_STACK}; -webkit-font-smoothing: none; }
.rp-px { image-rendering: pixelated; image-rendering: crisp-edges; }
.rp-bob { animation: rp-bob 1.6s steps(4) infinite; }
.rp-rise { animation: rp-rise .35s steps(5) both; }
.rp-pop { animation: rp-pop .35s steps(4) both; }
.rp-badge { animation: rp-badge .35s steps(5) both; }
.rp-pulse { animation: rp-pulse 1.2s steps(3) infinite; }
.rp-drop { animation: rp-drop .25s steps(4) both; }
.rp-btn { transition: transform .08s steps(2); }
.rp-btn:active { transform: translateY(2px); }
@media (prefers-reduced-motion: reduce) {
  .rp-bob, .rp-rise, .rp-pop, .rp-badge, .rp-pulse, .rp-drop { animation: none; }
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

/** What the shell needs from a runner engine (the 2D pixel one or the 3D one). */
export interface RunnerEngineHandle {
  start(): void;
  pause(): void;
  resume(): void;
  fireSling(): void;
  setMannaTarget(x: number, y: number): void;
  destroy(): void;
}

/** How to load a map's art and build its engine on the shell's canvas. */
export interface RunnerEngineSpec<A> {
  load(): Promise<A>;
  create(
    canvas: HTMLCanvasElement,
    assets: A,
    lang: Language,
    cb: RunnerCallbacks,
  ): RunnerEngineHandle;
}

/**
 * Full-screen portrait runner on the pastoral David map. The engine does the
 * gameplay on the canvas; this component draws the HUD, the question dialog
 * and the overlays as crisp DOM in a pixel-art style. If `create` throws and
 * `onUnsupported` is given (the 3D map without WebGL), the caller takes over.
 */
export function RunnerShell<A>({
  lang,
  onExit,
  engine,
  onUnsupported,
}: {
  lang: Language;
  onExit: () => void;
  engine: RunnerEngineSpec<A>;
  onUnsupported?: (err: unknown) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const mannaRef = useRef<HTMLImageElement>(null);
  const engineRef = useRef<RunnerEngineHandle | null>(null);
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
    Promise.all([engine.load(), loadPixelFont(), loadQuestionBank(lang), loadBibleRefs()])
      .then(([assets]) => {
        if (cancelled || !canvasRef.current) return;
        const callbacks: RunnerCallbacks = {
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
        };
        try {
          engineRef.current = engine.create(canvasRef.current, assets, lang, callbacks);
        } catch (err) {
          console.error("[runner] engine failed to start", err);
          if (onUnsupported) onUnsupported(err);
          else setPhase("error");
          return;
        }
        // Dev-only handle so screenshot scripts can drive the engine.
        if (import.meta.env.DEV)
          (window as unknown as { __runner?: unknown }).__runner = engineRef.current;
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
    // The engine spec is a module constant of each map.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lang]);

  // Collected manna flies to the HUD counter.
  const inRun = phase === "playing" || phase === "paused";
  useLayoutEffect(() => {
    if (!inRun) return;
    const place = () => {
      const icon = mannaRef.current?.getBoundingClientRect();
      const cv = canvasRef.current?.getBoundingClientRect();
      if (icon && cv)
        engineRef.current?.setMannaTarget(
          icon.left + icon.width / 2 - cv.left,
          icon.top + icon.height / 2 - cv.top,
        );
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

  // The card stays compact so the horizon backdrop (hills, treeline) shows below it.
  const promptPx = Math.round(Math.max(17, Math.min(23, frame.w * 0.046, frame.h * 0.024)));
  const answerPx = Math.round(Math.max(15, Math.min(18, frame.w * 0.039, frame.h * 0.021)));
  const showPortrait = frame.w >= 520;
  const slingSecs = Math.ceil((1 - hud.sling) * 15);

  return (
    <div
      className="rp-font fixed inset-0 z-50 flex items-center justify-center bg-[#2e1a12] select-none"
      onPointerDown={onRootPointerDown}
    >
      <style>{STYLES}</style>
      <div
        className="relative overflow-hidden bg-[#b6c93c] touch-none"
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
              <div className="flex items-center gap-2.5">
                <RoundButton
                  label={rt("pause")}
                  onClick={() => engineRef.current?.pause()}
                  size={44}
                >
                  <PixelIcon icon="pause" scale={3} />
                </RoundButton>
                <div
                  className="flex items-center gap-1.5 px-1.5 py-1"
                  style={pixelBox(CREAM, OUTLINE, 3)}
                >
                  <PixelIcon icon={hud.lives > 0 ? "heart" : "heartEmpty"} scale={3} />
                  <LifeBar lives={hud.lives} />
                </div>
              </div>
              <div className="flex flex-col items-end gap-2">
                <div
                  className="px-2.5 pb-0.5 pt-0 text-[26px] font-bold leading-tight tabular-nums"
                  style={{ ...pixelBox(CREAM, OUTLINE, 3), color: INK }}
                >
                  {hud.score.toLocaleString("en-US")}
                </div>
                <div className="flex items-center gap-2">
                  {hud.multiplier > 1 && <ComboBadge key={hud.multiplier} value={hud.multiplier} />}
                  <span
                    className="flex items-center gap-1 py-0.5 pe-2 ps-1 text-[17px] font-bold leading-none tabular-nums"
                    style={{ ...pixelBox(CREAM, OUTLINE, 3), color: INK }}
                  >
                    <img ref={mannaRef} src={MANNA_ICON_URL} alt="" className="rp-px h-6 w-6" />
                    {hud.manna}
                  </span>
                </div>
              </div>
            </div>

            {/* Question dialog */}
            {question && (
              <div
                className="pointer-events-none absolute inset-x-0 z-10 flex justify-center px-3"
                style={{ top: `calc(${SAFE_TOP} + 70px)` }}
              >
                <div
                  className="rp-drop relative w-full max-w-[560px] px-2.5 pb-2 pt-1.5"
                  style={pixelBox(
                    CREAM,
                    feedback === "ok" ? GREEN_DARK : feedback === "wrong" ? "#a8321f" : OUTLINE,
                    4,
                  )}
                >
                  <div className="flex items-start gap-2.5" dir={rtl ? "rtl" : "ltr"}>
                    {showPortrait && <Portrait />}
                    <p
                      className="flex-1 self-center text-start leading-[1.15]"
                      style={{ fontSize: promptPx, fontWeight: 700, color: INK }}
                    >
                      {question.prompt}
                    </p>
                  </div>
                  <div
                    className="my-1.5 h-[3px]"
                    style={{
                      background: `repeating-linear-gradient(90deg, ${CREAM_SHADE} 0 6px, transparent 6px 9px)`,
                    }}
                  />
                  {/* Answers in lane order (left, center, right) regardless of text direction. */}
                  <div className="grid grid-cols-3 gap-2.5 px-0.5" dir="ltr">
                    {question.answers.map((a, i) => {
                      const right = feedback && i === question.safe;
                      const wrong = feedback === "wrong" && i === chosen && i !== question.safe;
                      const here = !feedback && i === hud.lane;
                      const fill = right ? GREEN : wrong ? RED : here ? "#fde68a" : "#fffaf0";
                      const rim = right
                        ? GREEN_DARK
                        : wrong
                          ? "#8e2a1a"
                          : here
                            ? OUTLINE
                            : "#a8825c";
                      return (
                        <div
                          key={i}
                          dir={rtl ? "rtl" : "ltr"}
                          className="relative flex min-h-[2.1em] items-center justify-center px-1 py-0.5 text-center font-bold leading-[1.1] break-words"
                          style={{
                            ...pixelBox(fill, rim, 3),
                            fontSize: answerPx,
                            color: right || wrong ? "#fffaf0" : INK,
                            transform: here ? "translateY(-2px)" : undefined,
                          }}
                        >
                          {here && (
                            <span
                              aria-hidden
                              className="absolute -top-[13px] left-1/2 -translate-x-1/2"
                            >
                              <PixelIcon icon="arrowDown" scale={2} />
                            </span>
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
                  className="rp-badge px-5 py-1.5 text-2xl font-bold tracking-[0.12em]"
                  style={{ ...pixelBox("#fde68a", OUTLINE, 4), color: INK }}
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
              <MistakeBanner
                mistake={mistake}
                lang={lang}
                t={t}
                onDone={() => setMistake(null)}
                variant="pixel"
                font={PIXEL_FONT_STACK}
              />
            </div>

            <SlingButton
              charge={hud.sling}
              label={hud.sling >= 1 ? rt("sling") : `${slingSecs}s`}
              aria={rt("sling")}
              onFire={() => engineRef.current?.fireSling()}
            />
          </>
        )}

        {phase === "loading" && (
          <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-[#2e1a12]/55">
            <div className="rp-bob">
              <img src={MANNA_ICON_URL} alt="" className="rp-px h-12 w-12" />
            </div>
            <span
              className="px-3 py-1 text-xl font-bold"
              style={{ ...pixelBox(CREAM, OUTLINE, 3), color: INK }}
            >
              {t("loading")}
            </span>
          </div>
        )}

        {phase === "error" && (
          <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-4 bg-[#2e1a12]/60 px-6 text-center">
            <CreamButton onClick={exit}>{rt("back")}</CreamButton>
          </div>
        )}

        {phase === "ready" && (
          <div
            className="absolute inset-0 z-30 flex flex-col items-center px-5 text-center"
            style={{
              background:
                "linear-gradient(180deg, rgba(46,26,18,.42) 0%, rgba(46,26,18,.08) 34%, rgba(46,26,18,0) 55%, rgba(46,26,18,.5) 100%)",
              paddingTop: `calc(${SAFE_TOP} + 62px)`,
              paddingBottom: SAFE_BOTTOM,
            }}
            dir={rtl ? "rtl" : "ltr"}
          >
            <div className="absolute start-3" style={{ top: SAFE_TOP }}>
              <RoundButton label={rt("back")} onClick={exit} size={46}>
                <span className="rtl:-scale-x-100">
                  <PixelIcon icon="back" scale={3} />
                </span>
              </RoundButton>
            </div>
            <Logo subtitle={rt("mapName")} />
            <ul
              className="rp-rise mt-5 w-full max-w-[350px] space-y-2 px-3 py-3 text-[14px] leading-snug"
              style={{ ...pixelBox(CREAM, OUTLINE, 4), color: INK, animationDelay: ".1s" }}
            >
              <Hint icon="swipe" text={rt("hintTouch")} />
              <Hint icon="keys" text={rt("hintKeys")} />
              <Hint icon="fence" text={rt("hintObstacles")} />
              <Hint icon="gate" text={rt("hintGates")} strong />
            </ul>
            <div className="flex-1" />
            <button
              type="button"
              data-runner-begin
              onClick={begin}
              className="rp-btn rp-pulse rounded-full px-14 py-3.5 text-[26px] font-bold tracking-[0.12em] text-[#fffaf0]"
              style={greenButton}
            >
              {t("begin")}
            </button>
            {best > 0 && (
              <p
                className="mt-3 px-2.5 py-0.5 text-[15px]"
                style={{ ...pixelBox(CREAM, OUTLINE, 3), color: INK }}
              >
                {t("best")}:{" "}
                <span className="font-bold tabular-nums">{best.toLocaleString("en-US")}</span>
              </p>
            )}
            <p
              className="mt-2 text-[12px] text-[#fffaf0]"
              style={{ textShadow: "0 1px 0 #2e1a12" }}
            >
              {rt("prototypeNote")}
            </p>
          </div>
        )}

        {phase === "paused" && (
          <div className="absolute inset-0 z-30 flex items-center justify-center bg-[#2e1a12]/55 px-6">
            <Panel>
              <h2
                className="text-center text-[32px] font-bold tracking-[0.1em]"
                style={{ color: INK }}
              >
                {rt("paused")}
              </h2>
              <div className="mt-5 flex flex-col items-center gap-3.5">
                <button
                  type="button"
                  onClick={() => engineRef.current?.resume()}
                  className="rp-btn rounded-full px-12 py-3 text-xl font-bold tracking-[0.1em] text-[#fffaf0]"
                  style={greenButton}
                >
                  {rt("resume")}
                </button>
                <CreamButton onClick={exit}>{t("mainMenu")}</CreamButton>
              </div>
            </Panel>
          </div>
        )}

        {phase === "over" && result && (
          <div className="absolute inset-0 z-30 overflow-y-auto overscroll-contain bg-[#2e1a12]/65">
            <div
              className="flex min-h-full flex-col items-center justify-center px-4 text-center"
              style={{
                paddingTop: `calc(${SAFE_TOP} + 16px)`,
                paddingBottom: `calc(${SAFE_BOTTOM} + 16px)`,
              }}
              dir={rtl ? "rtl" : "ltr"}
            >
              <Panel>
                <h2
                  className="text-[30px] font-bold leading-tight tracking-[0.08em]"
                  style={{ color: INK }}
                >
                  {rt("runOver")}
                </h2>
                {newBest && (
                  <div
                    className="rp-badge mx-auto mt-2 w-fit px-2.5 py-0.5 text-[13px] font-bold tracking-wider"
                    style={{ ...pixelBox("#fde68a", OUTLINE, 3), color: INK }}
                  >
                    {t("newPersonalBest")}
                  </div>
                )}
                <div
                  className="mt-2 text-[56px] font-bold leading-none tabular-nums text-[#fbd25a]"
                  style={{ textShadow: outlineShadow(3, OUTLINE) }}
                >
                  {result.score.toLocaleString("en-US")}
                </div>
                <div className="mt-1 text-[12px] uppercase tracking-[0.25em] text-[#8b4e34]">
                  {t("score")}
                </div>
                <div
                  className="mt-4 grid grid-cols-3 gap-1 p-2.5"
                  style={pixelBox("#fffaf0", "#a8825c", 3)}
                >
                  <Stat
                    value={`${result.distance.toLocaleString("en-US")} m`}
                    label={rt("distance")}
                  />
                  <Stat
                    value={String(result.manna)}
                    label={rt("manna")}
                    icon={<img src={MANNA_ICON_URL} alt="" className="rp-px h-4 w-4" />}
                  />
                  <Stat value={best.toLocaleString("en-US")} label={t("best")} />
                </div>
                {stats && (
                  // The shared summary is a dark card; it sits on a wood inset here.
                  <div
                    className="mt-5 p-1 [&>*]:!mt-0 [&>*]:!w-full [&>*]:!rounded-none [&>*]:!border-0"
                    style={pixelBox("#6b3b26", OUTLINE, 3)}
                  >
                    <RunSummary stats={stats} lang={lang} t={t} />
                  </div>
                )}
                <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
                  <button
                    type="button"
                    onClick={begin}
                    className="rp-btn rounded-full px-9 py-3 text-lg font-bold tracking-[0.1em] text-[#fffaf0]"
                    style={greenButton}
                  >
                    {t("tryAgain")}
                  </button>
                  <CreamButton onClick={exit}>{t("mainMenu")}</CreamButton>
                </div>
                <p className="mt-3 text-[11px] text-[#8b4e34]">{rt("prototypeNote")}</p>
              </Panel>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ----- Styling helpers -----

/**
 * Pixel box: a flat fill with a hard border drawn by four offset shadows,
 * which leaves the corners notched like a pixel-art dialog, a darker bottom
 * edge and a hard drop shadow.
 */
function pixelBox(fill: string, border: string, px: number): React.CSSProperties {
  return {
    background: fill,
    boxShadow: [
      `0 -${px}px 0 0 ${border}`,
      `0 ${px}px 0 0 ${border}`,
      `-${px}px 0 0 0 ${border}`,
      `${px}px 0 0 0 ${border}`,
      `inset 0 -${px}px 0 0 rgba(120, 70, 30, .16)`,
      `0 ${px * 2}px 0 0 rgba(46, 26, 18, .32)`,
    ].join(", "),
  };
}

/** Text outline built from hard offset shadows (no blur). */
function outlineShadow(px: number, col: string): string {
  return [
    `-${px}px 0 0 ${col}`,
    `${px}px 0 0 ${col}`,
    `0 -${px}px 0 ${col}`,
    `0 ${px}px 0 ${col}`,
    `-${px}px -${px}px 0 ${col}`,
    `${px}px -${px}px 0 ${col}`,
    `-${px}px ${px}px 0 ${col}`,
    `${px}px ${px}px 0 ${col}`,
    `0 ${px * 2}px 0 #2e1a12`,
  ].join(", ");
}

const greenButton: React.CSSProperties = {
  background: GREEN,
  border: `3px solid ${OUTLINE}`,
  boxShadow: `inset 0 3px 0 ${GREEN_LIGHT}, inset 0 -4px 0 ${GREEN_DARK}, 0 4px 0 rgba(46,26,18,.45)`,
  textShadow: `0 2px 0 ${GREEN_DARK}`,
};

function Panel({ children }: { children: React.ReactNode }) {
  return (
    <div
      className="rp-rise relative w-full max-w-[360px] px-5 py-5"
      style={pixelBox(CREAM, OUTLINE, 4)}
    >
      {children}
    </div>
  );
}

function CreamButton({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="rp-btn rounded-full px-8 py-2.5 text-[17px] font-bold tracking-[0.06em]"
      style={{
        background: "#fffaf0",
        color: INK,
        border: `3px solid ${OUTLINE}`,
        boxShadow: `inset 0 -4px 0 ${CREAM_SHADE}, 0 4px 0 rgba(46,26,18,.4)`,
      }}
    >
      {children}
    </button>
  );
}

function RoundButton({
  label,
  onClick,
  size,
  children,
}: {
  label: string;
  onClick: () => void;
  size: number;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="rp-btn pointer-events-auto flex items-center justify-center rounded-full"
      style={{ ...greenButton, width: size, height: size }}
    >
      {children}
    </button>
  );
}

function Logo({ subtitle }: { subtitle: string }) {
  return (
    <div className="rp-bob flex flex-col items-center" dir="ltr">
      <div
        className="text-[40px] font-bold uppercase leading-[1] tracking-[0.06em] text-[#fffaf0]"
        style={{ textShadow: outlineShadow(3, OUTLINE) }}
      >
        Bible Trivia
      </div>
      <div
        className="mt-1 text-[76px] font-bold uppercase leading-[0.95] tracking-[0.1em] text-[#fbd25a]"
        style={{ textShadow: outlineShadow(4, OUTLINE) }}
      >
        Run
      </div>
      <div
        className="mt-3 px-3 py-0.5 text-[15px] font-bold tracking-wide"
        style={{ ...pixelBox(CREAM, OUTLINE, 3), color: INK }}
      >
        {subtitle}
      </div>
    </div>
  );
}

function Hint({ icon, text, strong }: { icon: IconName; text: string; strong?: boolean }) {
  return (
    <li className={`flex items-start gap-2.5 ${strong ? "font-bold text-[#23593a]" : ""}`}>
      <span className="mt-[2px] shrink-0">
        <PixelIcon icon={icon} scale={2} />
      </span>
      <span className="flex-1 text-start">{text}</span>
    </li>
  );
}

function Portrait() {
  return (
    <div
      className="mt-0.5 shrink-0 p-[3px]"
      style={{ ...pixelBox("#cfdc5a", OUTLINE, 3), margin: 3 }}
    >
      <img src={PORTRAIT_URL} alt="" className="rp-px block h-[60px] w-[48px]" />
    </div>
  );
}

/** Three red segments, one per life. */
function LifeBar({ lives }: { lives: number }) {
  return (
    <div className="flex gap-[3px] p-[3px]" style={{ background: OUTLINE }}>
      {[0, 1, 2].map((i) => (
        <span
          key={`${i}-${i < lives}`}
          className={i < lives ? "" : "rp-pop"}
          style={{
            width: 16,
            height: 12,
            background: i < lives ? RED : "#8b6a55",
            boxShadow:
              i < lives
                ? "inset 0 3px 0 #f07f63, inset 0 -3px 0 #a8321f"
                : "inset 0 -3px 0 #6b4f3e",
          }}
        />
      ))}
    </div>
  );
}

function ComboBadge({ value }: { value: number }) {
  return (
    <span
      className="rp-badge flex items-center gap-1 py-0.5 pe-1.5 ps-1 text-[18px] font-bold leading-none"
      style={{
        ...pixelBox("#f59a1e", OUTLINE, 3),
        color: "#fffaf0",
        textShadow: "0 2px 0 #b2410e",
      }}
    >
      <PixelIcon icon="flame" scale={2} />×{value}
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
  const R = 37;
  const C = 2 * Math.PI * R;
  return (
    <button
      type="button"
      aria-label={aria}
      onPointerDown={(e) => {
        e.stopPropagation();
        onFire();
      }}
      className={`rp-btn absolute z-10 h-[84px] w-[84px] rounded-full ${ready ? "rp-pulse" : ""}`}
      style={{ right: "max(14px, env(safe-area-inset-right))", bottom: SAFE_BOTTOM }}
    >
      {/* Cooldown ring around the round green button. */}
      <svg viewBox="0 0 84 84" width="84" height="84" className="absolute inset-0" aria-hidden>
        <circle cx="42" cy="42" r="41" fill={OUTLINE} />
        <circle cx="42" cy="42" r={R} fill="none" stroke="#8b6a55" strokeWidth="6" />
        <circle
          cx="42"
          cy="42"
          r={R}
          fill="none"
          stroke="#fbd25a"
          strokeWidth="6"
          strokeDasharray={`${C * charge} ${C}`}
          transform="rotate(-90 42 42)"
        />
        <circle cx="42" cy="42" r="32" fill={OUTLINE} />
        <circle cx="42" cy="42" r="30" fill={ready ? GREEN : "#7f8f6a"} />
        <path
          d="M17 38 A 25 25 0 0 1 67 38"
          fill="none"
          stroke={ready ? GREEN_LIGHT : "#a3ae8f"}
          strokeWidth="3"
        />
      </svg>
      <span className="absolute left-1/2 top-[17px] -translate-x-1/2">
        <PixelIcon icon="sling" scale={3} />
      </span>
      <span
        className="absolute inset-x-0 bottom-[13px] text-center text-[12px] font-bold leading-none text-[#fffaf0]"
        style={{
          textShadow: `0 1px 0 ${OUTLINE}, 1px 0 0 ${OUTLINE}, -1px 0 0 ${OUTLINE}, 0 -1px 0 ${OUTLINE}`,
        }}
      >
        {label}
      </span>
    </button>
  );
}

function Stat({ value, label, icon }: { value: string; label: string; icon?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center">
      <span
        className="flex items-center gap-1 text-[19px] font-bold tabular-nums"
        style={{ color: INK }}
        dir="ltr"
      >
        {icon}
        {value}
      </span>
      <span className="text-[10px] uppercase leading-tight tracking-[0.1em] text-[#8b4e34]">
        {label}
      </span>
    </div>
  );
}

// ----- Pixel icons -----

// Each icon is a grid of characters; every character maps to a colour.
const ICON_COLORS: Record<string, string> = {
  o: OUTLINE,
  r: RED,
  w: "#fffaf0",
  d: "#a8321f",
  e: "#8b6a55",
  c: CREAM,
  y: "#fbd25a",
  Y: "#f59a1e",
  g: GREEN,
  G: GREEN_DARK,
  b: "#c06d40",
  B: "#8b4e34",
  s: "#b3ae95",
  S: "#7d735b",
};

const ICONS = {
  heart: [
    ".oo...oo.",
    "owro.orro",
    "owrrorrro",
    "orrrrrrdo",
    ".orrrrdo.",
    "..orrdo..",
    "...odo...",
    "....o....",
  ],
  heartEmpty: [
    ".oo...oo.",
    "oeeo.oeeo",
    "oeeeoeeeo",
    "oeeeeeeeo",
    ".oeeeeeo.",
    "..oeeeo..",
    "...oeo...",
    "....o....",
  ],
  pause: ["ww.ww", "ww.ww", "ww.ww", "ww.ww", "ww.ww", "ww.ww"],
  back: ["...w....", "..ww....", ".wwwwwww", "wwwwwwww", ".wwwwwww", "..ww....", "...w...."],
  arrowDown: ["ooooooo", "oyyyyyo", ".oyyyo.", "..oyo..", "...o..."],
  flame: ["...o...", "..oyo..", ".oyyo..", ".oyYyo.", "oyYwYyo", "oyYwYyo", ".oyyyo.", "..ooo.."],
  // Sling: two cords and a pouch holding a stone.
  sling: [
    "w.........w",
    ".w.......w.",
    ".w.......w.",
    "..w.....w..",
    "..w.....w..",
    "...wsssw...",
    "...ssSSs...",
    "....sss....",
  ],
  swipe: [
    "....oo....",
    "...oyyo...",
    "....oo....",
    ".o..oo..o.",
    "oyooyyooyo",
    ".o..oo..o.",
    "....oo....",
    "...oyyo...",
    "....oo....",
  ],
  keys: ["...ooooo...", "...ocwco...", "...ooooo...", "ooooooooooo", "ocwcocwcocw", "ooooooooooo"],
  fence: [
    ".o...o...o.",
    "obo.obo.obo",
    "obBoobBoobo",
    "obbbbbbbbbo",
    "oBBBBBBBBBo",
    "obo.obo.obo",
    "obo.obo.obo",
    "ooo.ooo.ooo",
  ],
  gate: [
    "ooooooooooo",
    "obbbbbbbbbo",
    "ooooooooooo",
    ".ob.....bo.",
    ".obocccobo.",
    ".obocgcobo.",
    ".obocccobo.",
    ".ob.....bo.",
    ".oo.....oo.",
  ],
} satisfies Record<string, string[]>;

type IconName = keyof typeof ICONS;

/** A tiny pixel-art icon drawn as SVG rects (crisp at any scale). */
function PixelIcon({ icon, scale }: { icon: IconName; scale: number }) {
  const rows = ICONS[icon];
  const w = Math.max(...rows.map((r) => r.length));
  const h = rows.length;
  const rects: React.ReactNode[] = [];
  rows.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      const ch = row[x];
      let run = 1;
      while (x + run < row.length && row[x + run] === ch) run++;
      if (ch !== ".")
        rects.push(
          <rect key={`${x}-${y}`} x={x} y={y} width={run} height={1} fill={ICON_COLORS[ch]} />,
        );
      x += run;
    }
  });
  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      width={w * scale}
      height={h * scale}
      shapeRendering="crispEdges"
      aria-hidden
      className="block"
    >
      {rects}
    </svg>
  );
}
