import * as React from "react";
import { Switch as SwitchPrimitive } from "radix-ui";
import { cn } from "../../lib/utils";

function Switch({
  className,
  ...props
}: React.ComponentProps<typeof SwitchPrimitive.Root>) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      className={cn(
        "group relative -my-[11px] flex h-11 w-[38px] shrink-0 items-center border-0 bg-transparent p-0 before:absolute before:inset-x-0 before:top-[11px] before:h-[22px] before:rounded-[20px] before:bg-border before:content-[''] data-[state=checked]:before:bg-[#438268] disabled:cursor-default",
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="pointer-events-none relative block size-4 translate-x-[3px] rounded-full bg-white shadow-[0_1px_3px_#0002] transition-transform duration-200 data-[state=checked]:translate-x-[19px]"
      />
    </SwitchPrimitive.Root>
  );
}

export { Switch };
