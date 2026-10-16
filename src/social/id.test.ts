import { afterEach, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";
import { clientId } from "./id";

afterEach(() => vi.unstubAllGlobals());

it("uses the native UUID API with its Crypto receiver when available", () => {
  const crypto = {
    randomUUID() {
      expect(this).toBe(crypto);
      return "native-id";
    },
  };
  vi.stubGlobal("crypto", crypto);
  expect(clientId()).toBe("native-id");
});

it("creates distinct RFC 4122 v4 identifiers when randomUUID is unavailable", () => {
  vi.stubGlobal("crypto", {
    getRandomValues: webcrypto.getRandomValues.bind(webcrypto),
  });
  const ids = Array.from({ length: 100 }, clientId);
  expect(new Set(ids).size).toBe(100);
  for (const id of ids)
    expect(id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
});

it("sets version and variant bits without substituting weak randomness", () => {
  vi.stubGlobal("crypto", {
    getRandomValues: (bytes: Uint8Array) => bytes.fill(255),
  });
  expect(clientId()).toBe("ffffffff-ffff-4fff-bfff-ffffffffffff");
});
