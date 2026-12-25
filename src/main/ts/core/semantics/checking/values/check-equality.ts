import { err, ok, type Result } from "../../../diagnostics/result.ts";
import { FILES, InterpretTuffReason, interpretError, echoInput, type InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { ExprKind, type BinaryExpr, type CallExpr, type Expr, type RefExpr, type StructType } from "../../../syntax/base/ast.ts";
import { Operator } from "../../../syntax/base/tokenize.ts";
import { isSignature, signatureKey, type InferKind, type NameKinds } from "../../calls/signature/signature.ts";
import { comparedStruct, recordOperatorExpansion, structEqKey } from "../../state/struct-equality.ts";
import { aKind, isRefKind, isScalarKind, isStructKind, isText, ValueKind, type Kind } from "../../types/base/kinds.ts";
import { kindOfType } from "../../types/type-test.ts";

/** The most fields one comparison may visit, counting the fields of nested structs. */
const MAX_COMPARED_FIELDS = 256;

/**
 * Whether a struct has an eq of its own: one of the exact form for it (fits), or none. A fn named eq that is of no struct's
 * exact form is an error rather than being ignored (wrong).
 */
enum EqState {
  None = "none",
  Fits = "fits",
  Wrong = "wrong",
}

function eqState(kinds: NameKinds, struct: string): EqState {
  if (kinds.has(signatureKey(structEqKey(struct)))) return EqState.Fits;

  const latest = kinds.get(signatureKey("eq"));
  if (latest === undefined) return EqState.None;

  const fitting = isSignature(latest) ? comparedStruct(latest.params, latest.receiver, latest.typeParams) : undefined;
  return fitting === undefined ? EqState.Wrong : EqState.None;
}

/** The call eq(&left, &right) of the struct's own eq, which compares two variables. */
function eqCall(left: string, right: string, struct: string): CallExpr {
  const args: RefExpr[] = [left, right].map((name): RefExpr => ({ kind: ExprKind.Ref, name, indexes: [], writable: false }));

  return { kind: ExprKind.Call, name: structEqKey(struct), typeArgs: [], args };
}

/** Either the expression that compares a struct, or why it cannot be compared. */
interface Built {
  readonly expr?: Expr;
  readonly reason?: string;
}

/** How many fields a comparison may still visit. */
interface Budget {
  remaining: number;
}

/** Compares each field of two struct values with ==, as one && chain. A field must be a number, a boolean, or a struct compared the same way. */
function compareFields(left: Expr, right: Expr, struct: StructType, kinds: NameKinds, budget: Budget, path = ""): Built {
  const terms: Expr[] = [];
  // A private field cannot be read here, and leaving it out would call two different structs equal.
  if (struct.fields.some((each) => each.hidden === true)) return { reason: "it has a private field, which == cannot read" };

  for (const field of struct.fields) {
    budget.remaining -= 1;
    if (budget.remaining < 0) {
      return { reason: `it has too many nested fields to compare, more than ${MAX_COMPARED_FIELDS} in all` };
    }

    const l: Expr = { kind: ExprKind.Field, target: left, name: field.name };
    const r: Expr = { kind: ExprKind.Field, target: right, name: field.name };
    const type = kindOfType(field.type);

    if (isStructKind(type)) {
      // An extern type has no fields, so a walk of them would call any two of its values equal.
      if (type.struct.opaque === true) return { reason: `field ${path}${field.name} is the extern type ${type.struct.name}, whose values only the host knows` };
      if (eqState(kinds, type.struct.name) !== EqState.None) return { reason: `field ${field.name} is a struct with its own eq, which a field cannot call` };

      const inner = compareFields(l, r, type.struct, kinds, budget, `${path}${field.name}.`);
      if (inner.expr === undefined) return inner;

      terms.push(inner.expr);
    } else if ((isScalarKind(type) && type !== ValueKind.Void) || isText(type)) {
      terms.push({ kind: ExprKind.Binary, op: Operator.Equal, left: l, right: r });
    } else {
      return { reason: `field ${field.name} is ${aKind(type)}, which has no ==` };
    }
  }

  if (terms.length === 0) return { expr: { kind: ExprKind.Boolean, value: true } };

  return { expr: terms.reduce((chain, term) => ({ kind: ExprKind.Binary, op: Operator.And, left: chain, right: term })) };
}

/** Whether a kind is a struct, or a reference to one. */
function isStructSide(kind: Kind): boolean {
  const referent = isRefKind(kind) ? kind.referent : undefined;

  return isStructKind(kind) || (referent !== undefined && isStructKind(referent));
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

/** Why the two sides of == or != are not variables of one struct type. */
function mismatched(source: string, op: Operator, left: Kind, right: Kind): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.TypeMismatch,
    FILES.check,
    echoInput(source),
    `${op} is used with ${aKind(left)} and ${aKind(right)}, where both sides must be variables of one struct type`,
    "== and != compare two variables of the same struct type, and these sides are not, or one is a reference.",
    `compare two variables of the same struct type, such as a ${op} b; to compare a reference, compare fields, such as r.x ${op} a.x.`,
  );
}

/**
 * Checks == or != whose operands are structs. The comparison is either a call of the struct's own eq, or its fields compared
 * one by one, and != is the ! of that. The expression is recorded for the later passes. Undefined when neither side is a struct.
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
  if (left === undefined || right === undefined) return undefined;
  if (!isStructSide(left) && !isStructSide(right)) return undefined;
  if (!isStructKind(left) || !isStructKind(right) || left.struct.name !== right.struct.name) {
    return err(mismatched(source, expr.op, left, right));
  }

  const struct = left.struct.name;
  const { left: l, right: r } = expr;
  if (l.kind !== ExprKind.Identifier || r.kind !== ExprKind.Identifier) {
    return err(uncompared(source, expr.op, struct, "its operands are not both variable names", `bind each side to a name with let, then compare the names with ${expr.op}.`));
  }

  const state = eqState(kinds, struct);
  if (state === EqState.Wrong) {
    return err(uncompared(source, expr.op, struct, `the fn eq in scope is not fn eq(&${struct}.this, other : &${struct})`, `give fn eq the form (&${struct}.this, other : &${struct}), or rename it.`));
  }

  if (left.struct.opaque === true && state !== EqState.Fits) {
    return err(uncompared(source, expr.op, struct, "it is an extern type, whose values only the host knows", `write fn eq(&${struct}.this, other : &${struct}), which may call an extern fn.`));
  }

  const built: Built = state === EqState.Fits
    ? { expr: eqCall(l.name, r.name, struct) }
    : compareFields(l, r, left.struct, kinds, { remaining: MAX_COMPARED_FIELDS });
  if (built.expr === undefined) {
    return err(uncompared(source, expr.op, struct, built.reason ?? "its fields cannot be compared", `make the fields of ${struct} comparable, or write fn eq(&${struct}.this, other : &${struct}).`));
  }

  const comparison = built.expr;
  return inferKind(source, comparison, kinds).andThen((compared) => {
    if (compared !== undefined && compared !== ValueKind.Boolean) {
      return err(
        interpretError(
          InterpretTuffReason.TypeMismatch,
          FILES.check,
          echoInput(source),
          `${expr.op} calls eq, which gives ${aKind(compared)}, where a boolean is required`,
          "a comparison is true or false, so the fn that makes it has to return a Bool.",
          "make the body of eq a comparison, such as Point.this.x == other.x.",
        ),
      );
    }

    const expansion: Expr = expr.op === Operator.NotEqual ? { kind: ExprKind.Not, operand: comparison } : comparison;
    recordOperatorExpansion(expr, expansion);

    return ok(ValueKind.Boolean);
  });
}
