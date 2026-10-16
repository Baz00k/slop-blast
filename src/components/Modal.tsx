import { useRef, type ReactNode } from "react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";

export default function Modal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  // Start at the top of the content; the first tabbable can sit below the fold.
  const popup = useRef<HTMLDivElement>(null);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {/* Theme and skin tokens live on documentElement, so a body portal inherits
          the same live theme without lifting a portal above its token scope. */}
      <DialogContent
        ref={popup}
        initialFocus={popup}
        className="top-[calc(var(--app-height,100dvh)/2)] flex max-h-[calc(var(--app-height,100dvh)-2rem)] flex-col gap-0 overflow-hidden rounded-2xl p-5 shadow-[0_20px_80px_#0005] [overflow-wrap:anywhere] sm:max-w-125 sm:rounded-[20px] sm:p-7"
      >
        <DialogTitle className="mt-2 mr-10 mb-3 font-display text-[23px] leading-snug font-bold tracking-[-0.8px] sm:text-2xl">
          {title}
        </DialogTitle>
        <div
          data-slot="dialog-body"
          className="-mr-1 min-h-0 touch-pan-y overflow-y-auto overscroll-contain pr-1"
        >
          {children}
        </div>
      </DialogContent>
    </Dialog>
  );
}
