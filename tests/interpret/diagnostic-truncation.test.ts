import { expect, test } from "bun:test";
import { interpretTuff } from "../../src/interpret/interpret-tuff.ts";

test.each(["a".repeat(100), "9".repeat(100)])(
  "the diagnostic for %p does not repeat it in full",
  (input) => {
    const result = interpretTuff(input);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected the input to fail");

    expect(result.error.message).not.toContain(input);
  },
);
