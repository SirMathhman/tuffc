import { expect, test } from "bun:test";
import { FILES, InterpretTuffReason } from "../../../main/ts/core/diagnostics/diagnostic.ts";
import { ok } from "../../../main/ts/core/diagnostics/result.ts";
import { interpretAndCompileTuff } from "../../../main/ts/interpret/interpret-tuff.ts";
import { outcomeOf } from "../outcome.ts";

test.each<[string, InterpretTuffReason]>([
  ["if (false) zz else 1", InterpretTuffReason.UnknownIdentifier],
  ["if (false) { zz = 1; } 1", InterpretTuffReason.UnknownIdentifier],
  ["let x = 1; if (false) { x = 2; } x", InterpretTuffReason.ImmutableAssignment],
  ["let [x] = [1]; if (false) { x = 2; } x", InterpretTuffReason.ImmutableAssignment],
])("a static error is reported by the checker though its code never runs: %s", (source, reason) => {
  expect(outcomeOf(interpretAndCompileTuff(source))).toMatchObject({ ok: false, error: { reason, file: FILES.check } });
});

test.each([
  "let [mut x] = [1]; x = 2; x",
  "struct P { a : I32 } let { mut a } = P { a : 1I32 }; a = 2I32; a",
])("a name a pattern binds with mut can be assigned: %s", (source) => {
  expect(outcomeOf(interpretAndCompileTuff(source))).toEqual({ ok: true, value: 2 });
});
