import { err, ok, type Result } from "../../../diagnostics/result.ts";
import { FILES, InterpretTuffReason, interpretError, echoInput, type InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { ExprKind, TypeKind, type BinaryExpr, type CallExpr, type Expr, type StructType } from "../../syntax/ast.ts";
import { Operator } from "../../syntax/tokenize.ts";
import { isSignature, signatureKey, type FnSignature, type InferKind, type NameKinds } from "../functions.ts";
import { takesReceiver } from "../receiver-call.ts";
import { recordOperatorExpansion } from "../struct-equality.ts";
import { aKind, isScalarKind, isStructKind, ValueKind, type Kind } from "../types/kinds.ts";
import { kindOfType } from "../types/type-test.ts";

/** Whether a fn has exactly the form (&T.this, other : &T) for the struct T: two shared references to it, and no type parameters. */
function comparesStruct(signature: FnSignature, struct: string): boolean {
  if (!signature.receiver || signature.typeParams.length !== 0 || signature.params.length !== 2) return false;

  return signature.params.every((type) => type.kind === TypeKind.Ref && !type.writable && takesReceiver(type, struct));
}

/**
 * Whether the scope has an eq fn for the struct: none, one of the exact form (fits), or a fn named eq of another
 * form (wrong), which is an error rather than being ignored.
 */
enum EqState {
  None = "none",
  Fits = "fits",
  Wrong = "wrong",
}

function eqState(kinds: NameKinds, struct: string): EqState {
  const signature = kinds.get(signatureKey("eq"));
  if (signature === undefined) return EqState.None;
  if (!isSignature(signature)) return EqState.Wrong;

  return comparesStruct(signature, struct) ? EqState.Fits : EqState.Wrong;
}

/** The call eq(&left, &right), which compares two variables. */
function eqCall(left: Expr, right: Expr): CallExpr {
  return {
    kind: ExprKind.Call,
    name: "eq",
    typeArgs: [],
    args: [left, right].map((side) => ({ kind: ExprKind.Ref, name: side.kind === ExprKind.Identifier ? side.name : "", indexes: [], writable: false })),
  };
}

/** Either the expression that compares a struct, or why it cannot be compared. */
interface Built {
  /** The expression that compares the structs, when ok. */
  readonly expr?: Expr;
  /** Why the structs cannot be compared, when not ok. */
  readonly reason?: string;
}

/** Compares each field of two struct values with ==, as one && chain. A field must be a number, a boolean, or a struct compared the same way. */
function compareFields(left: Expr, right: Expr, struct: StructType, kinds: NameKinds): Built {
  const terms: Expr[] = [];
  for (const field of struct.fields) {
    const l: Expr = { kind: ExprKind.Field, target: left, name: field.name };
    const r: Expr = { kind: ExprKind.Field, target: right, name: field.name };
    const type = kindOfType(field.type);

    if (isStructKind(type)) {
      if (eqState(kinds, type.struct.name) !== EqState.None) return { reason: `field ${field.name} is a struct with its own eq, which a field cannot call` };

      const inner = compareFields(l, r, type.struct, kinds);
      if (inner.expr === undefined) return inner;

      terms.push(inner.expr);
    } else if (isScalarKind(type) && type !== ValueKind.Void) {
      terms.push({ kind: ExprKind.Binary, op: Operator.Equal, left: l, right: r });
    } else {
      return { reason: `field ${field.name} is ${aKind(type)}, which has no ==` };
    }
  }

  if (terms.length === 0) return { expr: { kind: ExprKind.Boolean, value: true } };

  return { expr: terms.reduce((chain, term) => ({ kind: ExprKind.Binary, op: Operator.And, left: chain, right: term })) };
}

/** Why a comparison of the struct cannot be done, with the fix. */
function uncompared(source: string, op: Operator, struct: string, reason: string, fix: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.TypeMismatch,
    FILES.check,
    echoInput(source),
    `${op} is used with a struct ${struct}, which cannot be compared: ${reason}`,
    "a struct compares with == through an eq fn of the exact form, or field by field when every field can be compared.",
    fix,
  );
}

/**
 * Checks == or != whose operands are both a struct. The comparison is either a call of eq(&a, &b), or the fields compared
 * one by one, and != is the ! of that. The expression is recorded for the later passes. Undefined for any other operands,
 * which are checked as usual.
 */
export function checkEquality(
  source: string,
  expr: BinaryExpr,
  left: Kind | undefined,
  right: Kind | undefined,
  kinds: NameKinds,
  inferKind: InferKind,
): Result<Kind | undefined, InterpretTuffError> | undefined {
  if (expr.op !== Operator.Equal && expr.op !== Operator.NotEqual) return undefined;
  if (left === undefined || !isStructKind(left)) return undefined;
  if (right === undefined || !isStructKind(right) || right.struct.name !== left.struct.name) return undefined;

  const struct = left.struct.name;
  const named = expr.left.kind === ExprKind.Identifier && expr.right.kind === ExprKind.Identifier;
  const state = eqState(kinds, struct);
  if (state === EqState.Wrong) {
    return err(uncompared(source, expr.op, struct, `the fn eq in scope is not fn eq(&${struct}.this, other : &${struct})`, `a scope holds only one fn named eq, so give it the form (&${struct}.this, other : &${struct}), or rename it.`));
  }
  if (!named) {
    return err(uncompared(source, expr.op, struct, "its operands are not both variable names", `bind each side to a name with let, then compare the names with ${expr.op}.`));
  }

  const built: Built = state === EqState.Fits
    ? { expr: eqCall(expr.left, expr.right) }
    : compareFields(expr.left, expr.right, left.struct, kinds);
  if (built.expr === undefined) {
    return err(uncompared(source, expr.op, struct, built.reason ?? "its fields cannot be compared", `make the fields of ${struct} comparable, or write fn eq(&${struct}.this, other : &${struct}).`));
  }

  const compared = inferKind(source, built.expr, kinds);
  if (!compared.ok) return compared;
  if (compared.value !== undefined && compared.value !== ValueKind.Boolean) {
    return err(
      interpretError(
        InterpretTuffReason.TypeMismatch,
        FILES.check,
        echoInput(source),
        `${expr.op} calls eq, which gives ${aKind(compared.value)}, where a boolean is required`,
        "a comparison is true or false, so the fn that makes it has to return a Bool.",
        `make the body of eq a comparison, such as Point.this.x == other.x.`,
      ),
    );
  }

  const expansion: Expr = expr.op === Operator.NotEqual ? { kind: ExprKind.Not, operand: built.expr } : built.expr;
  recordOperatorExpansion(expr, expansion);

  return ok(ValueKind.Boolean);
}
