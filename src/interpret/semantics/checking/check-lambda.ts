// A closure, checked without running it: its kind is its parameter kinds, its result, and its mode.
import type { InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { ok, type Result } from "../../../diagnostics/result.ts";
import type { LambdaExpr } from "../../syntax/ast.ts";
import { bindName } from "../functions.ts";
import { closureMode } from "../calls/fn-mode.ts";
import { isKindEntry, type InferKind, type NameKinds } from "../calls/signature.ts";
import { kindOfType } from "../types/type-test.ts";
import type { FnKind } from "../types/kinds.ts";

/** Checks a closure: its parameters are in scope in its body, and the names it sees from outside are the names of kinds. */
export function checkLambda(source: string, expr: LambdaExpr, kinds: NameKinds, inferKind: InferKind): Result<FnKind, InterpretTuffError> {
  const params = expr.params.map((param) => kindOfType(param.type));
  const inner = expr.params.reduce<NameKinds>((names, param, index) => bindName(names, param.name, params[index]), kinds);
  const body = inferKind(source, expr.body, inner);
  if (!body.ok) return body;

  const mode = closureMode(expr.params.map((param) => param.name), expr.body, (name) => kinds.has(name) && isKindEntry(kinds.get(name)));
  return ok({ params, result: body.value, mode });
}
