import { useEffect } from "react";

/** Small transient message; hides itself after `ms`. */
export function Toast({ message, onDone, ms = 1800 }: { message: string | null; onDone: () => void; ms?: number }) {
  useEffect(() => {
    if (!message) return;
    const id = window.setTimeout(onDone, ms);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [message]);
  if (!message) return null;
  return (
    <div role="status" aria-live="polite" className="pointer-events-none absolute inset-x-0 bottom-6 z-50 flex justify-center px-4 animate-fade-in">
      <div className="rounded-full bg-black/80 px-4 py-1.5 text-xs tracking-wider text-amber-50 ring-1 ring-amber-200/40 backdrop-blur">
        {message}
      </div>
    </div>
  );
}
