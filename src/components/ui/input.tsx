import * as React from "react";
import { cn } from "../../lib/utils";

function Input({
  className,
  type = "text",
  ...props
}: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        "box-border min-h-11 w-full min-w-0 appearance-none rounded-lg border border-solid border-input bg-card px-3 py-2.5 font-[inherit] text-base text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-3 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-ring",
        className,
      )}
      {...props}
    />
  );
}

export { Input };
