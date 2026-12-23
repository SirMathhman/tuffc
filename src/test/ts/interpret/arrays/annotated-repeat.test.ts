import { expect, test } from "bun:test";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";

test("a repeat inside an annotated array is an array of its own", () => {
  expect(interpretAndCompileTuff("let a : [[I32; 3]; 1] = [[0I32; 3]]; a[0].length")).toMatchObject({ ok: true, value: 3 });
});

test("a repeat of the wrong length inside an annotated array is rejected", () => {
  expect(interpretAndCompileTuff("let a : [[I32; 3]; 1] = [[0I32; 2]]; 1")).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.TypeMismatch } });
});
