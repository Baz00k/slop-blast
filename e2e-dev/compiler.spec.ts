import { expect, test } from "@playwright/test";

test("StrictMode keeps a single coordinator writer on initial mount", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const scope = window as typeof window & { coordinatorWriters: string[] };
    scope.coordinatorWriters = [];
    // The wrapper calls the original method with its Storage receiver below.
    // oxlint-disable-next-line typescript/unbound-method
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (this === localStorage && key.includes("automation:local:")) {
        const { writer } = JSON.parse(value);
        scope.coordinatorWriters.push(writer);
      }
      return write.call(this, key, value);
    };
  });
  await page.goto("/");
  await expect(page.getByRole("grid")).toBeVisible({ timeout: 20_000 });
  const writers = await page.evaluate(
    () =>
      (window as typeof window & { coordinatorWriters: string[] })
        .coordinatorWriters,
  );
  expect(writers.length).toBeGreaterThan(0);
  expect(writers.every((writer) => typeof writer === "string")).toBe(true);
  expect(new Set(writers).size).toBe(1);
});
