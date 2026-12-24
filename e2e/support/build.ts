import { execFileSync } from "node:child_process";

/** CI downloads the exact build from its own run; local runs build first. */
export default function build() {
  if (process.env.PLAYWRIGHT_SKIP_BUILD !== "1")
    execFileSync("nub", ["run", "build"], { stdio: "inherit" });
}
