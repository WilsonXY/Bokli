import { useRef, type ReactNode, type RefObject } from "react";
import { useModalFocusTrap } from "@/lib/use-modal-focus-trap";

interface DialogProps {
  open: boolean;
  id: string;
  onClose: () => void;
  children: ReactNode;
  boxClassName?: string;
  tabIndex?: -1;
  busy?: boolean;
  busyText?: string;
  dialogRef?: RefObject<HTMLDivElement | null>;
  returnFocusTo: HTMLElement | null;
  fallbackFocusRef?: RefObject<HTMLElement | null>;
  suppressFocusRestore?: boolean;
}

export function Dialog({
  open,
  id,
  onClose,
  children,
  boxClassName = "max-w-sm overflow-y-auto space-y-5",
  tabIndex,
  busy,
  busyText,
  dialogRef,
  returnFocusTo,
  fallbackFocusRef,
  suppressFocusRestore,
}: DialogProps) {
  const ownRef = useRef<HTMLDivElement | null>(null);
  const containerRef = dialogRef ?? ownRef;

  useModalFocusTrap({
    isOpen: open,
    containerRef,
    onClose,
    canClose: !busy,
    returnFocusTo,
    fallbackFocusRef,
    suppressFocusRestore,
  });

  if (!open) return null;
  return (
    <div
      ref={containerRef}
      tabIndex={tabIndex}
      role="dialog"
      aria-modal="true"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-desc`}
      className={`fixed inset-0 !mt-0 z-50 flex items-center justify-center p-4 bg-black/45 backdrop-blur-sm animate-slide-down${tabIndex === undefined ? "" : " focus:outline-none"}`}
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      {busyText !== undefined && (
        <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
          {busy ? busyText : ""}
        </span>
      )}
      <div
        aria-busy={busy}
        className={`w-full max-h-[calc(100dvh-2rem)] bg-surface rounded-2xl p-6 shadow-popover border border-surface-border ${boxClassName}`}
      >
        {children}
      </div>
    </div>
  );
}
