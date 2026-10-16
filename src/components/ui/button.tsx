import * as React from "react";
import { Slot } from "radix-ui";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "../../lib/utils";

const buttonVariants = cva("", {
  variants: {
    variant: {
      // Existing game controls keep their specialized CSS and pointer behavior.
      unstyled: "",
      default:
        "primary-button mt-5 flex min-h-11 w-full items-center justify-center gap-2.5 rounded-[9px] bg-primary px-4 py-3 text-[13px] font-semibold text-primary-foreground hover:brightness-[1.08]",
      secondary:
        "secondary-button mt-2.5 flex min-h-11 w-full items-center justify-center gap-2.5 rounded-[9px] border border-solid border-border bg-secondary px-4 py-3 text-[13px] font-semibold text-secondary-foreground",
      action:
        "inline-flex min-h-9 items-center justify-center gap-1.5 rounded-md border-0 bg-transparent px-2 py-1.5 text-xs font-semibold text-accent hover:bg-secondary aria-pressed:bg-[var(--accent-soft)] disabled:cursor-not-allowed disabled:opacity-50",
      tab: "inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border-0 bg-transparent px-3 py-2 text-sm font-semibold text-muted-foreground hover:bg-secondary aria-selected:bg-card aria-selected:text-accent",
      nav: "border-0 bg-transparent text-muted-foreground aria-[current=page]:bg-[var(--accent-soft)] aria-[current=page]:text-accent",
      option: "option-button",
      ghost: "icon-button",
      link: "text-button",
    },
  },
  defaultVariants: { variant: "unstyled" },
});

type ButtonProps = React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & { asChild?: boolean };

function Button({
  className,
  variant,
  asChild = false,
  type = "button",
  ...props
}: ButtonProps) {
  const Comp = asChild ? Slot.Root : "button";
  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      className={cn(buttonVariants({ variant, className }))}
      type={type}
      {...props}
    />
  );
}

export { Button, buttonVariants };
