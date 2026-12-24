import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

// Dependabot updates only the Dockerfile, so CI could test another Node major
// than the one the image ships.
test(".nvmrc, engines and Dockerfile use the same Node major", () => {
  const major = Number.parseInt(read(".nvmrc"), 10);
  assert.equal(
    JSON.parse(read("package.json")).engines.node,
    `>=${major} <${major + 1}`,
  );
  const images = [...read("Dockerfile").matchAll(/^FROM node:(\d+)/gm)];
  assert.ok(images.length > 0, "no Node base image found in Dockerfile");
  for (const [from, image] of images) assert.equal(Number(image), major, from);
});
