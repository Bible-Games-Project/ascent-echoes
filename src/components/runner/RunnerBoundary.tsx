import { Component, lazy, type ReactNode } from "react";

const RELOAD_FLAG = "btr_runner_reload_at";

/**
 * Which runner map to load. The pastoral David map is the default; the
 * original Exodus road prototype is kept intact as the hidden "egypt" map and
 * is only reachable with `?map=egypt` in the URL.
 */
function wantsEgypt(): boolean {
  try {
    return new URLSearchParams(window.location.search).get("map") === "egypt";
  } catch {
    return false;
  }
}

/**
 * Lazy-loads the runner. If its chunk fails to load (typically a stale page
 * after a new deploy removed the old hashed files), reload the page once
 * instead of leaving the player on a blank screen.
 */
export const LazyRunnerGame = lazy(() =>
  (wantsEgypt()
    ? import("@/components/runner/egypt/RunnerGame")
    : import("@/components/runner/RunnerGame")
  )
    .then((m) => ({ default: m.RunnerGame }))
    .catch((err: unknown) => {
      try {
        const last = Number(sessionStorage.getItem(RELOAD_FLAG) || "0");
        if (Date.now() - last > 30_000) {
          sessionStorage.setItem(RELOAD_FLAG, String(Date.now()));
          window.location.reload();
          return new Promise<never>(() => {});
        }
      } catch {
        /* ignore */
      }
      throw err;
    }),
);

interface Props {
  children: ReactNode;
  onExit: () => void;
}

interface State {
  error: Error | null;
}

/** Keeps a runner crash inside the runner: shows the error and a way back. */
export class RunnerBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error("[runner] crashed", error);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-4 bg-stone-950 px-6 text-center text-amber-50">
        <p className="text-4xl" aria-hidden>
          ⚠️
        </p>
        <p className="max-w-xs break-words font-mono text-xs text-amber-100/70">
          {error.message || String(error)}
        </p>
        <div className="flex gap-3">
          <button
            type="button"
            onClick={() => {
              this.setState({ error: null });
              this.props.onExit();
            }}
            className="rounded-full border border-amber-200/60 px-6 py-2 text-lg"
            aria-label="Back"
          >
            ←
          </button>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="rounded-full bg-amber-100 px-6 py-2 text-lg text-stone-900"
            aria-label="Reload"
          >
            ⟳
          </button>
        </div>
      </div>
    );
  }
}
