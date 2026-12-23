import { err, type Result } from "../../diagnostics/result.ts";
import { echoInput, type InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import type { CallExpr } from "../../syntax/base/ast.ts";
import { checkCall } from "../calls/check-call.ts";
import { type InferKind, type NameKinds } from "../calls/signature/signature.ts";
import { narrowedCall } from "./narrow.ts";
import { voidValue } from "../calls/call-errors.ts";
import { ValueKind, type Kind } from "../types/base/kinds.ts";

/** The kind a call gives, refusing a call that narrows a name in a clash. */
export function checkCallExpr(
  source: string,
  expr: CallExpr,
  kinds: NameKinds,
  inferKind: InferKind,
): Result<Kind | undefined, InterpretTuffError> {
  const clash = narrowedCall(source, expr, kinds);

  return clash === undefined ? checkCall(source, expr, kinds, inferKind) : err(clash);
}

/** The kind of a call used as a value. A Void call gives no value, so only a statement may be one. */
export function checkValueCall(
  source: string,
  expr: CallExpr,
  kinds: NameKinds,
  inferKind: InferKind,
): Result<Kind | undefined, InterpretTuffError> {
  const called = checkCallExpr(source, expr, kinds, inferKind);
  if (called.ok && called.value === ValueKind.Void) return err(voidValue(source, `the call to "${echoInput(expr.name)}"`));

  return called;
}
