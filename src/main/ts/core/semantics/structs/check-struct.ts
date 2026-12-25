// The static rules for struct literals and field reads.
import { intoProblem } from "../types/type-test.ts";
import type { InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { FILES, echoInput } from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { ExprKind, type Expr, type FieldDecl, type StructExpr } from "../../syntax/base/ast.ts";
import { compatibleKinds } from "../types/base/kinds.ts";
import {
  typeMismatch,
} from "../arrays/kind-lengths.ts";
import type { InferKind, NameKinds } from "../calls/signature/signature.ts";
import { privateKey } from "../calls/signature/name-keys.ts";
import { aKind, isArrayKind, isRefKind, isStructKind, ValueKind, type Kind } from "../types/base/kinds.ts";
import { checkLiteralFits, kindOfType } from "../types/type-test.ts";
import { findField, privateField } from "../arrays/field-cell.ts";
import { eachResult } from "../../diagnostics/result-loops.ts";

/** Checks that a value can be stored in a field, when its kind is known. A plain number takes a sized field's type. */
export function checkFieldValue(
  source: string,
  field: FieldDecl,
  value: Expr,
  kind: Kind | undefined,
): Result<undefined, InterpretTuffError> {
  const wanted = kindOfType(field.type);
  const taken = intoProblem(source, value, wanted, kind, compatibleKinds, () =>
    kind === undefined
      ? undefined
      :
      typeMismatch(
        source,
        `the field "${echoInput(field.name)}" holds ${aKind(wanted)}, but the value given is ${aKind(kind)}`,
        "each field has a declared type, and the value given has another.",
        `give the field ${aKind(wanted)}, or change its declared type.`,
      ),
  );
  if (taken !== undefined) return err(taken);

  const fixed = fixedProblem(source, field, value);
  if (fixed !== undefined) return err(fixed);

  return checkLiteralFits(source, value, field.type);
}

/** Refuses a value of a field that takes one value, unless that value is written. */
function fixedProblem(source: string, field: FieldDecl, value: Expr): InterpretTuffError | undefined {
  if (field.must === undefined || (value.kind === ExprKind.Boolean && value.value === field.must)) return undefined;

  return typeMismatch(
    source,
    `the field "${echoInput(field.name)}" must be ${field.must}, but the value given is not written as ${field.must}`,
    `the field has the type ${field.must}, so it holds no other value.`,
    `write ${field.name} : ${field.must}.`,
  );
}

/** Checks each field of a struct literal against its declared type. */
export function checkStructLiteral(
  source: string,
  expr: StructExpr,
  kinds: NameKinds,
  inferKind: InferKind,
): Result<Kind, InterpretTuffError> {
  return eachResult(expr.fields, ({ name, value }) => {
    return inferKind(source, value, kinds).andThen((kind) => {
      const field = expr.type.fields.find((declared) => declared.name === name);
      return (field === undefined ? ok(undefined) : checkFieldValue(source, field, value, kind)).map(() => undefined);
    });
  }).map(() => ({ struct: expr.type }));
}

/** Whether the code with these names may reach the private fields of a value of this kind: it is in a method of its struct. */
export function reachesPrivate(kind: Kind, kinds: NameKinds): boolean {
  if (isRefKind(kind)) return kind.referent !== undefined && reachesPrivate(kind.referent, kinds);

  return isStructKind(kind) && kinds.has(privateKey(kind.struct.id));
}

/** The kind of target.name, when the target's kind is known. */
export function fieldKind(source: string, target: Kind | undefined, name: string, kinds: NameKinds): Result<Kind | undefined, InterpretTuffError> {
  if (target === undefined) return ok(undefined);
  if (name === "length" && isArrayKind(target)) return ok(ValueKind.USize);

  return findField(FILES.check, source, target, name).andThen((found) => {
    if (found.field.hidden === true && !reachesPrivate(target, kinds)) return err(privateField(FILES.check, source, name));

    return ok(kindOfType(found.field.type));
  });
}
