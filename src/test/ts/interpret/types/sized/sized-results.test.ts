import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../../main/ts/interpret/interpret-tuff.ts";
import { InterpretTuffReason } from "../../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../../../main/ts/core/diagnostics/result.ts";
import { outcomeOf } from "../../../outcome.ts";

test.each<[string, number]>([
  ["let x = if (true) { 255 } else { 1U8 }; x", 255],
  ["let x = if (true) { 5 } else { 1U8 }; x is U8", 1],
  ["let n = 2; let x = if (true) { n } else { 1U8 }; x is U8", 1],
])("interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toEqual({ ok: true, value: expected });
});

test.each<string>([
  "let x = if (true) { 300 } else { 1U8 }; x",
  "let x = if (true) { 1000 } else { 1I8 }; x",
  "let x = match (1U8) { case 1 => 300; case _ => 2U8; }; x",
  "let x = if (false) { 300 } else { 1U8 }; x",
  "let n = 300; let x = if (true) { n } else { 1U8 }; x",
])("interpretTuff(%p) overflows", (input) => {
  expect(outcomeOf(interpretAndCompileTuff(input))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.Overflow } });
});
