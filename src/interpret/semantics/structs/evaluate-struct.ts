// Runs a struct literal.
import type { InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { ok, type Result } from "../../../diagnostics/result.ts";
import type { StructExpr } from "../../syntax/ast.ts";
import type { EvaluateExpr } from "../arrays/evaluate-array.ts";
import type { Scope } from "../scope.ts";
import type { Value } from "../types/operate.ts";
import { annotate } from "../types/type-test.ts";

/** Evaluates the fields in the order they are written, and stores them in the order they are declared. */
export function evaluateStruct(
  source: string,
  expr: StructExpr,
  scope: Scope,
  evaluateExpr: EvaluateExpr,
): Result<Value, InterpretTuffError> {
  const values = new Map<string, Value>();
  for (const { name, value } of expr.fields) {
    const found = evaluateExpr(source, value, scope);
    if (!found.ok) return found;

    const field = expr.type.fields.find((declared) => declared.name === name);
    const given = field === undefined ? found : annotate(source, field.type, found.value);
    if (!given.ok) return given;

    values.set(name, given.value);
  }

  const elements = expr.type.fields.flatMap((field) => values.get(field.name) ?? []);

  return ok({ kind: { struct: expr.type }, elements });
}
