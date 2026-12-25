import { expect, test } from "bun:test";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { outcomeOf } from "../../outcome.ts";

// The checker refuses a ! of a value that is not a boolean before the run, so the refusal names check.ts and not the run.
test.each<string>([
  "!1I32",
  "fn f(v : I32) : Bool => !v; f(1I32)",
  "fn f<T>(v : T) : Bool => !v; f(true)",
  "fn f<T>(v : T) : Bool => !v; f(1I32)",
])("a ! of a value that is not a boolean is refused by the checker, so %s is refused", (source) => {
  expect(outcomeOf(interpretAndCompileTuff(source))).toMatchObject({
    ok: false,
    error: { reason: InterpretTuffReason.TypeMismatch, file: "src/main/ts/core/semantics/checking/check.ts" },
  });
});
