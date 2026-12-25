import { expect, test } from "bun:test";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { outcomeOf } from "../../outcome.ts";

test("a repeat inside an annotated array is an array of its own", () => {
  expect(outcomeOf(interpretAndCompileTuff("let a : [[I32; 3]; 1] = [[0I32; 3]]; if (a[0].length == 3USize) 1 else 0"))).toMatchObject({ ok: true, value: 1 });
});

test("a repeat of the wrong length inside an annotated array is rejected", () => {
  expect(outcomeOf(interpretAndCompileTuff("let a : [[I32; 3]; 1] = [[0I32; 2]]; 1"))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.TypeMismatch } });
});
