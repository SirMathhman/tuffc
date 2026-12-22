import { err, type Result } from "../../../diagnostics/result.ts";
import { FILES, InterpretTuffReason, interpretError, echoInput, type InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import type { BinaryExpr } from "../../syntax/ast.ts";
import { isSignature, signatureKey, type InferKind, type NameKinds } from "../functions.ts";
import { comparesStruct, equalityCall } from "../struct-equality.ts";
import { aKind, isStructKind, ValueKind, type Kind } from "../types/kinds.ts";

/**
 * Checks a comparison that the eq or neq fn in scope makes, as the call it stands for, which has to give a boolean.
 * Undefined when no such fn takes the struct, so the operator is checked as any other.
 */
export function checkEquality(
  source: string,
  expr: BinaryExpr,
  left: Kind | undefined,
  kinds: NameKinds,
  inferKind: InferKind,
): Result<Kind | undefined, InterpretTuffError> | undefined {
  const call = equalityCall(expr);
  if (call === undefined || left === undefined || !isStructKind(left)) return undefined;

  const signature = kinds.get(signatureKey(call.name));
  if (!isSignature(signature) || !comparesStruct(signature.params, left.struct.name)) return undefined;

  const compared = inferKind(source, call, kinds);
  if (!compared.ok || compared.value === undefined || compared.value === ValueKind.Boolean) return compared;

  return err(
    interpretError(
      InterpretTuffReason.TypeMismatch,
      FILES.check,
      echoInput(source),
      `${expr.op} calls ${call.name}, which gives ${aKind(compared.value)}, where a boolean is required`,
      "a comparison is true or false, so the fn that makes it has to return a Bool.",
      `make the body of ${call.name} a comparison, such as Point.this.x ${expr.op} other.x.`,
    ),
  );
}
