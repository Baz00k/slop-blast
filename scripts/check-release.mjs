import { readFileSync } from "node:fs";

const tag = process.argv[2];
if (!/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tag ?? "")) {
  throw new Error("Release tags must be stable SemVer, for example v1.1.0");
}
const version = tag.slice(1);
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
// nub.lock records dependency versions, not the app version. CI validates its
// manifest consistency separately with `nub ci`.
if (pkg.version !== version) {
  throw new Error(`Tag ${tag} must match package.json`);
}
console.log(`Validated release ${tag}`);
