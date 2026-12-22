// An out fn: a method of the struct that the fn of its body returns. Its body is checked here, with the out lets of
// that fn and its own params as the only names it sees, since those are the fields and params a method call gives it.
import { err, ok, type Result } from "../../../diagnostics/result.ts";
import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { TypeKind, type FnParam, type MethodDecl, type OutFnStatement, type TypeExpr } from "../../syntax/ast.ts";
import { aKind, compatibleKinds, ValueKind, type Kind } from "../types/kinds.ts";
import { typeMismatch } from "../arrays/kind-lengths.ts";
import { mutableKey, outFieldKey, MUTATING_KEY } from "../calls/name-keys.ts";
import { BODY_KEY, mutOutKey, bindName, DECLARED_RETURN_KEY, ENCLOSING_KEY, FIRST_PASS_KEY, METHOD_KEY, outFnKey } from "../functions.ts";
import { SCOPE_MARK } from "../calls/signature.ts";
import { isKindEntry, isSignature, type FnSignature, type InferKind, type NameKinds } from "../calls/signature.ts";
import { outFields, outProblem } from "../this-scope.ts";
import { checkReturnsDeclared, inFnBody, joinReturns } from "../check-return.ts";
import { recordSized } from "../matching/joined.ts";
import { typeOfKind } from "../types/kind-type.ts";
import { kindOfType } from "../types/type-test.ts";
import { declaredOutFn, outWriteNotMut, outWriteNotVoid } from "../calls/call-errors.ts";

/**
 * Checks an out fn without running it. Its return type is the type of its body, which must be known before running.
 * The result is the kinds after the statement, with the method's signature under its key.
 */
export function checkOutFn(
  source: string,
  stmt: OutFnStatement,
  kinds: NameKinds,
  inferKind: InferKind,
): Result<NameKinds, InterpretTuffError> {
  // The first check only finds the struct, which the out fns do not change, so their bodies wait for the second check.
  if (kinds.has(FIRST_PASS_KEY)) return ok(kinds);

  const problem = outProblem(source, stmt.name, kinds, true);
  if (problem !== undefined) return err(problem);
  if (kinds.has(DECLARED_RETURN_KEY)) return err(declaredOutFn(source, stmt.name));

  // The body sees only the out lets and params of its fn, so it starts from no names but those, and any other name is unknown.
  let inside: NameKinds = new Map([[BODY_KEY, undefined]]);
  inside = bindName(inside, SCOPE_MARK, undefined);
  inside = bindName(inside, METHOD_KEY, undefined);
  if (stmt.mutates === true) inside = bindName(inside, MUTATING_KEY, undefined);
  for (const [name, kind] of outFields(kinds)) inside = new Map(bindName(inside, name, kind, false, kinds.has(mutOutKey(name)))).set(outFieldKey(name), undefined);
  for (const param of stmt.params) inside = bindName(inside, param.name, kindOfType(param.type));
  if (stmt.receiver !== undefined) inside = bindName(inside, stmt.receiver.name, receiverKind(stmt.receiver, kinds));

  const checked = inFnBody(true, () => inferKind(source, stmt.body, inside));
  const final = checked.value;
  if (!final.ok) return final;

  // A return gives the result too: a Void or reference result checks each return, and any other is the join of them all.
  const written = stmt.returnType;
  const wanted = written?.kind === TypeKind.Ref ? receiverKind({ name: stmt.name, type: written }, kinds) : ValueKind.Void;
  const returns = written === undefined
    ? joinReturns(source, stmt.body, final.value, checked.returns, recordSized)
    : wanted === undefined ? ok(undefined) : checkReturnsDeclared(source, checked.returns, wanted, recordSized);
  if (!returns.ok) return returns;

  const body = written === undefined ? returns.value : final.value;

  // A Void out fn changes the out lets of its struct and gives no value, so its body must give none either.
  if (stmt.returnType?.kind === TypeKind.Void && body !== undefined && body !== ValueKind.Void) {
    return err(typeMismatch(source, `the body of the out fn "${echoInput(stmt.name)}" is ${aKind(body)}, but its return type is Void`, "a Void out fn's body gives no value, and this body gives one.", "end the body with a statement, or remove the Void return type."));
  }

  // A declared reference to the receiver's struct has the kind that the receiver has, so the body is compared with that.
  const declared = stmt.returnType;
  const declaredKind = declared?.kind === TypeKind.Ref ? receiverKind({ name: stmt.name, type: declared }, kinds) : undefined;
  if (declaredKind !== undefined && body !== undefined && !compatibleKinds(declaredKind, body)) {
    return err(typeMismatch(source, `the body of the out fn "${echoInput(stmt.name)}" is ${aKind(body)}, but its return type is ${aKind(declaredKind)}`, "a method returns the type it declares, and the body has another.", "end the body with a reference to the receiver, such as Counter.this, or change the return type."));
  }

  const result: TypeExpr | undefined = declared ?? typeOfKind(body);
  if (result === undefined) {
    return err(
      interpretError(
        InterpretTuffReason.TypeMismatch,
        FILES.check,
        echoInput(source),
        `the body of the out fn "${echoInput(stmt.name)}" has a type that is not known before running`,
        "an out fn has no return type, so its type is the type of its body, and that type must be known before running.",
        `give the body a type that is known before running, such as 100U8 instead of 100, or declare a type for the value it uses.`,
      ),
    );
  }

  if (result.kind === TypeKind.Ref && declared?.kind !== TypeKind.Ref) {
    return err(
      interpretError(
        InterpretTuffReason.TypeMismatch,
        FILES.check,
        echoInput(source),
        `the body of the out fn "${echoInput(stmt.name)}" is a reference, which a method cannot return`,
        "a method's result is a value, since a reference to a field would point at the copy of the struct that the call reads.",
        `give the body the value that the reference points to, instead of a reference to it.`,
      ),
    );
  }

  const method: MethodDecl = { name: stmt.name, receiver: stmt.receiver, params: stmt.params, returnType: result, body: stmt.body, mutates: stmt.mutates };
  const signature: FnSignature = { typeParams: [], params: stmt.params.map((param) => param.type), receiver: false, result, assigns: new Set<string>(), method };

  // Deleted first, so an out fn of the same name in an outer body does not keep its place, which is before this body's mark.
  const next = new Map(kinds);
  next.delete(outFnKey(stmt.name));
  return ok(next.set(outFnKey(stmt.name), signature));
}

/**
 * The problem with assigning an out let in an out fn body: only a Void out fn may change it, and only when it is declared mut.
 * Undefined when the name is not an out let of the body.
 */
export function fieldWriteProblem(source: string, name: string, kinds: NameKinds): InterpretTuffError | undefined {
  if (!kinds.has(METHOD_KEY) || !kinds.has(outFieldKey(name))) return undefined;
  if (!kinds.has(MUTATING_KEY)) return outWriteNotVoid(source, name);

  return kinds.has(mutableKey(name)) ? undefined : outWriteNotMut(source, name);
}

/**
 * The kind of an out fn's receiver: the struct of the enclosing fn, as a reference when the receiver is one. The struct's
 * kind is known only from the first check of the enclosing body, so the kind is unknown before that check.
 */
function receiverKind(receiver: FnParam, kinds: NameKinds): Kind | undefined {
  const held = kinds.get(ENCLOSING_KEY);
  const struct = held === undefined || !isKindEntry(held) ? undefined : held;
  if (receiver.type.kind !== TypeKind.Ref) return struct;

  return struct === undefined ? undefined : { referent: struct, writable: receiver.type.writable };
}
