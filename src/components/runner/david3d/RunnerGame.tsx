import { lazy, Suspense, useState } from "react";
import type { Language } from "@/components/game/questionBank";
import { RunnerShell, type RunnerEngineSpec } from "../RunnerShell";
import { loadDavid3DAssets, parseProps, type PropGeos } from "./assets";
import { David3DEngine } from "./engine";

const ENGINE_3D: RunnerEngineSpec<PropGeos> = {
  load: async () => parseProps(await loadDavid3DAssets()),
  create: (canvas, props, lang, cb) => new David3DEngine(canvas, props, lang, cb),
};

const PixelRunner = lazy(() => import("../RunnerGame").then((m) => ({ default: m.RunnerGame })));

/**
 * The default runner: the 3D David map. If WebGL 2 cannot start on this
 * device, the pixel-art map takes over.
 */
export function RunnerGame({ lang, onExit }: { lang: Language; onExit: () => void }) {
  const [fallback, setFallback] = useState(false);
  if (fallback)
    return (
      <Suspense fallback={null}>
        <PixelRunner lang={lang} onExit={onExit} />
      </Suspense>
    );
  return (
    <RunnerShell
      lang={lang}
      onExit={onExit}
      engine={ENGINE_3D}
      onUnsupported={() => setFallback(true)}
    />
  );
}
