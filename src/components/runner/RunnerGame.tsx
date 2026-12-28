import type { Language } from "@/components/game/questionBank";
import { RunnerEngine } from "./engine";
import { loadRunnerImages, type RunnerImages } from "./runnerAssets";
import { RunnerShell, type RunnerEngineSpec } from "./RunnerShell";

const PIXEL_ENGINE: RunnerEngineSpec<RunnerImages> = {
  load: loadRunnerImages,
  create: (canvas, images, lang, cb) => new RunnerEngine(canvas, images, lang, cb),
};

/** The 2D pixel-art pastoral runner (`?map=pixel`, and the fallback without WebGL). */
export function RunnerGame({ lang, onExit }: { lang: Language; onExit: () => void }) {
  return <RunnerShell lang={lang} onExit={onExit} engine={PIXEL_ENGINE} />;
}
