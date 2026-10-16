import { useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
} from "@/components/ui/dialog";

export default function Modal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  // Panels are opened by several game controls, rather than one DialogTrigger.
  const returnFocus = useRef(
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null,
  );
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {/* Theme and skin tokens live on documentElement, so a body portal inherits
          the same live theme without lifting a portal above its token scope. */}
      <DialogPortal>
        <DialogOverlay>
          <DialogContent
            aria-describedby={undefined}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              // Radix dispatches this after unmount in a timer. Only restore an
              // otherwise-lost focus; a board/control interaction in the meantime
              // owns focus and must not be overridden by the closing panel.
              const opener = returnFocus.current;
              if (
                opener?.isConnected &&
                opener.ownerDocument.activeElement === opener.ownerDocument.body
              ) {
                opener.focus({ preventScroll: true });
              }
            }}
          >
            <DialogClose asChild>
              <Button
                variant="ghost"
                className="modal-close"
                aria-label="Close dialog"
              >
                <X size={20} />
              </Button>
            </DialogClose>
            <DialogTitle>{title}</DialogTitle>
            {children}
          </DialogContent>
        </DialogOverlay>
      </DialogPortal>
    </Dialog>
  );
}
