// A closure, checked without running it: its kind is its parameter kinds, its result, and its mode.
import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../../diagnostics/result.ts";
import type { LambdaExpr } from "../../syntax/ast.ts";
import { inFnBody } from "../check-return.ts";
import { BODY_KEY, bindName } from "../functions.ts";
import { isKindEntry, isSignature, signatureKey, type InferKind, type NameKinds } from "../calls/signature.ts";
import { kindOfType } from "../types/type-test.ts";
import { aKind, compatibleKinds, type FnKind } from "../types/kinds.ts";
import { typeMismatch } from "../arrays/kind-lengths.ts";
import { modeOfWrites, writesThrough } from "../writes.ts";
import { CLOSURE_KEY } from "../calls/name-keys.ts";
import { lambdaParams } from "../calls/lambda-params.ts";

function untypedParameter(source: string, expr: LambdaExpr): InterpretTuffError {
  const name = expr.params.find((param) => param.type === undefined)?.name ?? "";
  return interpretError(
    InterpretTuffReason.TypeMismatch,
    FILES.check,
    echoInput(source),
    `the closure parameter "${echoInput(name)}" has no type, and nothing gives it one`,
    "a parameter without a type takes it from the function type of the parameter the closure is passed to. This closure is not passed to one whose types are known here, or does not take as many parameters as that type, counting each _ as one.",
    "write the type, such as (x : I32) => x + 1, or pass the closure to a parameter with a function type of as many parameters.",
  );
}

/** Checks a closure: its parameters are in scope in its body, and the names it sees from outside are the names of kinds. */
export function checkLambda(source: string, expr: LambdaExpr, kinds: NameKinds, inferKind: InferKind): Result<FnKind, InterpretTuffError> {
  const typed = lambdaParams(expr);
  if (typed === undefined) return err(untypedParameter(source, expr));

  const params = typed.map((param) => kindOfType(param.type));
  const named = typed.reduce<NameKinds>((names, param, index) => bindName(names, param.name, params[index]), kinds);
  // As in a fn body, a name that is not declared is unknown, rather than a name with no kind.
  const inner = bindName(named, CLOSURE_KEY, undefined);
  inner.set(BODY_KEY, undefined);
  // A return may not leave a closure, so its body is checked in a frame that refuses one.
  const checked = inFnBody(false, () => inferKind(source, expr.body, inner));
  const body = checked.value;
  if (!body.ok) return body;

  const declared = expr.result === undefined ? undefined : kindOfType(expr.result);
  if (declared !== undefined && body.value !== undefined && !compatibleKinds(declared, body.value)) {
    return err(
      typeMismatch(
        source,
        `the body of a closure is ${aKind(body.value)}, but its result type is ${aKind(declared)}`,
        "a closure gives the type it declares, and its body has another.",
        `give the body ${aKind(declared)}, or change the result type written after the parameters.`,
      ),
    );
  }

  const names = expr.params.map((param) => param.name);
  const writes = writesThrough(expr.body, (callee) => {
    const entry = kinds.get(signatureKey(callee));
    return isSignature(entry) ? entry.assigns : undefined;
  });
  const mode = modeOfWrites(writes, names, (name) => kinds.has(name) && isKindEntry(kinds.get(name)));
  return ok({ params, result: declared ?? body.value, mode });
}
