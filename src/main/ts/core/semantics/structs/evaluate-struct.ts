// Runs a struct literal.
import type { InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { ok, type Result } from "../../diagnostics/result.ts";
import type { StructExpr } from "../../syntax/base/ast.ts";
import { substituteStruct } from "../../syntax/types/instantiate.ts";
import { abandon, type DropReplaced, type EvaluateExpr } from "../arrays/evaluate-array.ts";
import type { Scope } from "../state/scope.ts";
import type { Value } from "../types/base/operate.ts";
import { annotate } from "../types/type-test.ts";

/** Evaluates the fields in the order they are written, and stores them in the order they are declared. */
export function evaluateStruct(
  source: string,
  expr: StructExpr,
  scope: Scope,
  evaluateExpr: EvaluateExpr,
  drop: DropReplaced,
): Result<Value, InterpretTuffError> {
  // The literal's type may name the type parameters of the scope it runs in, so they are put in place first.
  const type = substituteStruct(expr.type, scope.typeArgs);
  const values = new Map<string, Value>();
  for (const { name, value } of expr.fields) {
    const found = evaluateExpr(source, value, scope);
    if (!found.ok) return abandon(found.error, [...values.values()], drop);

    const field = type.fields.find((declared) => declared.name === name);
    const given = field === undefined ? found : annotate(source, field.type, found.value);
    if (!given.ok) return given;

    values.set(name, given.value);
  }

  const elements = type.fields.flatMap((field) => values.get(field.name) ?? []);

  return ok({ kind: { struct: type }, elements });
}
