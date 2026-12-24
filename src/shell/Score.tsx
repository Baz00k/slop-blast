import {
  memo,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { cn } from "@/lib/utils";
import "./score.css";

const DIGITS = Array.from({ length: 20 }, (_, index) => index % 10);

function DigitReel({
  quotient,
  previousQuotient,
  rolling,
  place,
}: {
  quotient: number;
  previousQuotient: number;
  rolling: boolean;
  place: number;
}) {
  const viewport = useRef<HTMLSpanElement>(null);
  const strip = useRef<HTMLSpanElement>(null);
  const [initialPosition] = useState(previousQuotient % 10);
  const digit = quotient % 10;

  useLayoutEffect(() => {
    const reel = strip.current!;
    const window = viewport.current!;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (!rolling || reduced) {
      reel.style.transition = "none";
      reel.style.setProperty("--reel-position", String(digit));
      return;
    }

    // Read the *interpolated* position before interrupting an in-flight roll.
    // Rebase to one revolution so even long sessions need only twenty rows.
    const transform = getComputedStyle(reel).transform;
    const height = window.getBoundingClientRect().height;
    const position =
      transform === "none" || !height
        ? previousQuotient % 10
        : -new DOMMatrixReadOnly(transform).m42 / height;
    const start = ((position % 10) + 10) % 10;
    let target = digit;
    if (
      target < start - 0.001 ||
      (Math.abs(target - start) < 0.001 && quotient > previousQuotient)
    ) {
      target += 10;
    }

    reel.style.transition = "none";
    reel.style.setProperty("--reel-position", String(start));
    // Commit the equivalent position before starting the next CSS transition.
    // A method call is preserved by the compiler; a discarded offsetHeight read
    // is optimized away even though its layout flush is observable here.
    reel.getBoundingClientRect();
    reel.style.removeProperty("transition");
    reel.style.setProperty("--reel-position", String(target));
  }, [digit, quotient, previousQuotient, rolling]);

  return (
    <span
      ref={viewport}
      className="score-reel"
      data-place={place}
      data-digit={digit}
      aria-hidden="true"
    >
      <span
        ref={strip}
        className="score-reel-strip"
        style={{ "--reel-position": initialPosition } as CSSProperties}
      >
        {DIGITS.map((rowDigit, index) => (
          <span
            className="score-reel-digit"
            data-digit={rowDigit}
            key={index}
          />
        ))}
      </span>
    </span>
  );
}

function Score({ value, className }: { value: number; className?: string }) {
  const [transition, setTransition] = useState({ value, from: value });
  if (transition.value !== value) {
    setTransition({ value, from: transition.value });
  }
  const from = transition.from;

  return (
    <strong
      className={cn("odometer-score", className)}
      role="img"
      aria-label={`Score ${value}`}
      data-score={value}
    >
      {String(value)
        .split("")
        .map((_, index, digits) => {
          const place = digits.length - index - 1;
          const divisor = 10 ** place;
          return (
            <DigitReel
              key={place}
              place={place}
              quotient={Math.floor(value / divisor)}
              previousQuotient={Math.floor(from / divisor)}
              rolling={value > from}
            />
          );
        })}
    </strong>
  );
}

// Drag/hover updates do not change the score or need to rebuild digit sheets.
export default memo(Score);
