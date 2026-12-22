import { err, type Result } from "../../../diagnostics/result.ts";
import { FILES, InterpretTuffReason, interpretError, echoInput, type InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { TypeKind, type BinaryExpr, type CallExpr } from "../../syntax/ast.ts";
import { Operator } from "../../syntax/tokenize.ts";
import { isSignature, signatureKey, type FnSignature, type InferKind, type NameKinds } from "../functions.ts";
import { takesReceiver } from "../receiver-call.ts";
import { equalityCall, recordOperatorCall } from "../struct-equality.ts";
import { aKind, isStructKind, ValueKind, type Kind } from "../types/kinds.ts";

/** Whether a fn has exactly the form (&T.this, other : &T) for the struct T: two shared references to it, and no type parameters. */
function comparesStruct(signature: FnSignature, struct: string): boolean {
  if (!signature.receiver || signature.typeParams.length !== 0 || signature.params.length !== 2) return false;

  return signature.params.every((type) => type.kind === TypeKind.Ref && !type.writable && takesReceiver(type, struct));
}

/** Why no call takes a comparison of the struct, and how to fix that. */
function uncompared(source: string, op: Operator, struct: string, call: CallExpr | undefined, declared: boolean): InterpretTuffError {
  const fn = op === Operator.Equal ? "eq" : "neq";
  const fix = call === undefined
    ? `bind each side to a name with let, then compare the names with ${op}.`
    : declared
      ? `a scope holds only one fn named ${fn}, and it is not fn ${fn}(&${struct}.this, other : &${struct}); give it that form, or compare fields, such as a.x ${op} b.x.`
      : `declare fn ${fn}(&${struct}.this, other : &${struct}) and compare two variables with ${op}, or compare fields, such as a.x ${op} b.x.`;

  return interpretError(
    InterpretTuffReason.TypeMismatch,
    FILES.check,
    echoInput(source),
    `${op} is used with a struct ${struct}, where a number or boolean is required`,
    "a struct takes == or != only between two variables, through a fn of the exact form that compares it.",
    fix,
  );
}

/**
 * Checks == or != whose left side is a struct, as the call of eq or neq it stands for, which has to give a boolean.
 * The call is recorded for the later passes. Undefined for any other operator or operand, which is checked as usual.
 */
export function checkEquality(
  source: string,
  expr: BinaryExpr,
  left: Kind | undefined,
  kinds: NameKinds,
  inferKind: InferKind,
): Result<Kind | undefined, InterpretTuffError> | undefined {
  if (expr.op !== Operator.Equal && expr.op !== Operator.NotEqual) return undefined;
  if (left === undefined || !isStructKind(left)) return undefined;

  const call = equalityCall(expr);
  const signature = call === undefined ? undefined : kinds.get(signatureKey(call.name));
  if (call === undefined || !isSignature(signature) || !comparesStruct(signature, left.struct.name)) {
    return err(uncompared(source, expr.op, left.struct.name, call, signature !== undefined));
  }

  const compared = inferKind(source, call, kinds);
  if (!compared.ok) return compared;
  if (compared.value === undefined || compared.value === ValueKind.Boolean) {
    recordOperatorCall(expr, call);
    return compared;
  }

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
