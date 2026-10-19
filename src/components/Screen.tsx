import type { ReactNode } from "react";
import "../social/social.css";

/** A page that replaces the board in the main pane. */
export default function Screen({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <section
      className="social-screen compact:mt-2 compact:landscape:mt-0 compact:landscape:h-full"
      aria-label={label}
    >
      <div className="social-screen-inner">{children}</div>
    </section>
  );
}
