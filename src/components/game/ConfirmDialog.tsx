/** In-game replacement for window.confirm, styled like the other overlays. */
export function ConfirmDialog({
  message,
  confirmLabel,
  cancelLabel,
  onConfirm,
  onCancel,
  danger,
  dir,
}: {
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  danger?: boolean;
  dir?: "ltr" | "rtl";
}) {
  return (
    <div
      role="alertdialog"
      aria-modal="true"
      className="absolute inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm animate-fade-in"
    >
      <div
        dir={dir}
        className="mx-4 max-w-xs rounded-2xl border border-amber-200/30 bg-black/85 p-5 text-center text-amber-50 shadow-[0_0_40px_rgba(255,200,140,0.25)]"
      >
        <p style={{ fontFamily: '"Cormorant Garamond", Georgia, serif', fontSize: 18 }}>{message}</p>
        <div className="mt-4 flex items-center justify-center gap-3">
          <button
            type="button"
            onClick={onConfirm}
            className={
              "rounded-full px-5 py-1.5 text-xs font-medium tracking-[0.2em] ring-1 transition " +
              (danger
                ? "bg-red-500/20 text-red-100 ring-red-300/60 hover:bg-red-500/30"
                : "bg-amber-300/30 text-amber-50 ring-amber-200/50 hover:bg-amber-300/40")
            }
          >
            {confirmLabel}
          </button>
          <button
            type="button"
            autoFocus
            onClick={onCancel}
            className="rounded-full bg-black/50 px-5 py-1.5 text-xs font-medium tracking-[0.2em] text-amber-100 ring-1 ring-amber-200/30 transition hover:bg-black/70"
          >
            {cancelLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
