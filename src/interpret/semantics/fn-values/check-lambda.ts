// A closure, checked without running it: its kind is its parameter kinds, its result, and its mode.
import type { InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { ok, type Result } from "../../../diagnostics/result.ts";
import type { LambdaExpr } from "../../syntax/ast.ts";
import { BODY_KEY, bindName } from "../functions.ts";
import { isKindEntry, isSignature, signatureKey, type InferKind, type NameKinds } from "../calls/signature.ts";
import { kindOfType } from "../types/type-test.ts";
import type { FnKind } from "../types/kinds.ts";
import { modeOfWrites, writesThrough } from "../writes.ts";

/** Checks a closure: its parameters are in scope in its body, and the names it sees from outside are the names of kinds. */
export function checkLambda(source: string, expr: LambdaExpr, kinds: NameKinds, inferKind: InferKind): Result<FnKind, InterpretTuffError> {
  const params = expr.params.map((param) => kindOfType(param.type));
  const named = expr.params.reduce<NameKinds>((names, param, index) => bindName(names, param.name, params[index]), kinds);
  // As in a fn body, a name that is not declared is unknown, rather than a name with no kind.
  const inner = new Map(named);
  inner.set(BODY_KEY, undefined);
  const body = inferKind(source, expr.body, inner);
  if (!body.ok) return body;

  const names = expr.params.map((param) => param.name);
  const writes = writesThrough(expr.body, (callee) => {
    const entry = kinds.get(signatureKey(callee));
    return isSignature(entry) ? entry.assigns : undefined;
  });
  const mode = modeOfWrites(writes, names, (name) => kinds.has(name) && isKindEntry(kinds.get(name)));
  return ok({ params, result: body.value, mode });
}
