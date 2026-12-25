// An out fn: a method of the struct that the fn of its body returns. Its body is checked here, with the out lets of
// that fn and its own params as the only names it sees, since those are the fields and params a method call gives it.
import { intoProblem } from "../types/type-test.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { StatementKind, TypeKind, type FnParam, type FnStatement, type MethodDecl, type OutFnStatement, type Statement, type TypeExpr } from "../../syntax/base/ast.ts";
import { holdsSharedView, sharedKind } from "../types/shared-view.ts";
import { isObjectType } from "../../syntax/types/object-type.ts";
import { aKind, compatibleKinds, ValueKind, type Kind } from "../types/base/kinds.ts";
import { typeMismatch } from "../arrays/kind-lengths.ts";
import { capturedKey, mutableKey, outFieldKey, MEMBER_KEY, MUTATING_KEY, PRIVATE_PREFIX, recursionKey } from "../calls/signature/name-keys.ts";
import { mutOutKey, bindName, bindParams, DECLARED_RETURN_KEY, ENCLOSING_KEY, FIRST_PASS_KEY, METHOD_KEY, outFnKey, OUT_FN_PREFIX, checkFn } from "../functions/functions.ts";
import { SCOPE_MARK, signatureKey } from "../calls/signature/signature.ts";
import { isKindEntry, isSignature, type FnSignature, type InferKind, type NameKind, type NameKinds } from "../calls/signature/signature.ts";
import { outFields, outProblem } from "../functions/this-scope.ts";
import { checkReturnsDeclared, inFnBody, joinReturns, outsideLoop } from "../functions/check-return.ts";
import { recordSized } from "../control/joined.ts";
import { typeOfKind } from "../types/kind-type.ts";
import { checkLiteralFits, kindOfType } from "../types/type-test.ts";
import { methodRunStarting } from "../functions/recursion.ts";
import { moduleTouches, moduleUseProblem, visibleModules, withModules } from "../functions/module-calls.ts";
import type { ModuleTouch } from "../../syntax/nodes/fn-ast.ts";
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

  // A method declared ahead is in the names already, which does not make it declared twice.
  const declaredBefore = new Map(kinds);
  if (kinds.has(aheadKey(stmt.name))) declaredBefore.delete(outFnKey(stmt.name));

  const problem = outProblem(source, stmt.name, declaredBefore, true);
  if (problem !== undefined) return err(problem);
  if (kinds.has(DECLARED_RETURN_KEY)) return err(declaredOutFn(source, stmt.name));

  // The body sees only the out lets and params of its fn, so it starts from no names but those, and any other name is unknown.
  let inside: NameKinds = new Map();
  inside = bindName(inside, SCOPE_MARK, undefined);
  inside = bindName(inside, MEMBER_KEY, undefined);
  // A method that builds a struct is checked as a struct-fn, whose body may export names of its own.
  if (stmt.thisResult !== true) inside = bindName(inside, METHOD_KEY, undefined);

  // A method reaches the private fields of its own struct, and of the structs whose methods it is nested in.
  inside = new Map([...inside, ...[...kinds].filter(([key]) => key.startsWith(PRIVATE_PREFIX))]);
  if (stmt.mutates === true) inside = bindName(inside, MUTATING_KEY, undefined);
  for (const [name, kind] of outFields(kinds)) {
    const mutable = kinds.has(mutOutKey(name)) || (kinds.has(capturedKey(name)) && kinds.has(mutableKey(name)));
    const seen = stmt.mutates !== true && isKindEntry(kind) && kind !== undefined ? sharedKind(kind) : kind;
    inside = new Map(bindName(inside, name, seen, false, mutable)).set(outFieldKey(name), undefined);
  }

  // A module declared before is seen too, as the receiver of a call. A name of the method's own takes its place.
  const own = new Set([...stmt.params.map((param) => param.name), ...outFields(kinds).map(([name]) => name), stmt.receiver?.name ?? ""]);
  const modules = visibleModules(kinds, own);
  const misused = moduleUseProblem(source, stmt.name, stmt.body, modules);
  if (misused !== undefined) return err(misused);

  const touches = moduleTouches([stmt.body], kinds, modules);
  inside = withSiblings(withModules(inside, modules), kinds);
  inside = new Map([...inside, ...[...kinds].filter(([key]) => key.startsWith(recursionKey("")))]);
  return bindParams(source, inside, stmt.params).andThen((paramKinds) => {
    inside = paramKinds;
    if (stmt.receiver !== undefined) inside = bindName(inside, stmt.receiver.name, receiverKind(stmt.receiver, kinds));

    if (stmt.thisResult === true) return checkStructOutFn(source, stmt, kinds, inside, inferKind);

    const checked = inFnBody(true, () => inferKind(source, stmt.body, outsideLoop(inside)));
    return checked.value.andThen((final) => {
      // A return gives the result too: a declared result checks each return, and an inferred one is the join of them all.
      const declared = stmt.returnType;
      const self = declared?.kind === TypeKind.Ref && declared.writable && declared.referent.kind === TypeKind.Struct;
      // A contract object is a value, though it is written as a reference: the borrow checker keeps what it borrows.
      if (declared?.kind === TypeKind.Ref && !self && !isObjectType(declared)) return err(referenceResult(source, stmt.name));

      const wanted = declared === undefined ? undefined : self ? receiverKind({ name: stmt.name, type: declared }, kinds) : kindOfType(declared);
      return (declared === undefined
        ? joinReturns(source, stmt.body, final, checked.returns, recordSized)
        : wanted === undefined ? ok(undefined) : checkReturnsDeclared(source, checked.returns, wanted, recordSized)).andThen((returns) => {
          const body = declared === undefined ? returns : final;
          if (stmt.mutates !== true && body !== undefined && holdsSharedView(body)) return err(sharedResult(source, stmt.name));

          // A Void out fn changes the out lets of its struct and gives no value, so its body must give none either.
          if (declared?.kind === TypeKind.Void && body !== undefined && body !== ValueKind.Void) {
            return err(typeMismatch(source, `the body of the out fn "${echoInput(stmt.name)}" is ${aKind(body)}, but its return type is Void`, "a Void out fn's body gives no value, and this body gives one.", "end the body with a statement, or remove the Void return type."));
          }

          // A declared reference to the receiver's struct has the kind that the receiver has, so the body is compared with that.
          const taken = intoProblem(source, stmt.body, wanted, body, compatibleKinds, () =>
            wanted === undefined || body === undefined
              ? undefined
              : typeMismatch(source, `the body of the out fn "${echoInput(stmt.name)}" is ${aKind(body)}, but its return type is ${aKind(wanted)}`, "a method returns the type it declares, and the body has another.", self ? "end the body with a reference to the receiver, such as Counter.this, or change the return type." : "change the body or the return type, so they have one type."),
          );
          if (taken !== undefined) return err(taken);

          const fits = declared !== undefined && !self && declared.kind !== TypeKind.Void ? checkLiteralFits(source, stmt.body, declared) : ok(undefined);
          return fits.andThen(() => {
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

            if (result.kind === TypeKind.Ref && declared === undefined) return err(referenceResult(source, stmt.name));

            return ok(withMethod(kinds, stmt, result, touches));
          });
        });
    });
  });
}

/**
 * The names at a statement of a list: when a run of out fns starts there, the methods that are called ahead of their place are
 * declared already. The first check of a body skips out fns, so it declares none.
 */
export function declareMethodsAhead(statement: Statement, kinds: NameKinds): NameKinds {
  const run = methodRunStarting(statement);
  if (run === undefined || kinds.has(FIRST_PASS_KEY)) return kinds;

  const keys = [...kinds.keys()];
  const own = new Set(keys.slice(keys.lastIndexOf(SCOPE_MARK) + 1));
  // A name this body has already is declared twice, which the check of the statement that does so reports.
  // A call of a method of the run may reach what any of them reaches.
  const reached = moduleTouches(run.ahead.map((stmt) => stmt.body), kinds, visibleModules(kinds)).map((touch) => ({ ...touch, direct: false }));
  const declared = run.ahead.reduce((next, stmt) => (stmt.returnType === undefined || own.has(outFnKey(stmt.name)) ? next : withMethod(next, stmt, stmt.returnType, reached).set(aheadKey(stmt.name), undefined)), kinds);
  return run.untyped.reduce((marked, name) => bindName(marked, recursionKey(name), undefined), declared);
}

/** The key that marks a method declared ahead of its statement. It has a space, so no name equals it. */
function aheadKey(name: string): string {
  return `ahead ${name}`;
}

/** The names after the method of an out fn, whose result is given, is added. */
function withMethod(kinds: NameKinds, stmt: OutFnStatement, result: TypeExpr, modules: readonly ModuleTouch[] = []): Map<string, NameKind> {
  const method: MethodDecl = { name: stmt.name, receiver: stmt.receiver, params: stmt.params, returnType: result, body: stmt.body, mutates: stmt.mutates, private: stmt.private, thisResult: stmt.thisResult, modules };
  const signature: FnSignature = { typeParams: [], params: stmt.params.map((param) => param.type), receiver: false, result, assigns: new Set<string>(), method };

  // Deleted first, so an out fn of the same name in an outer body does not keep its place, which is before this body's mark.
  const next = new Map(kinds);
  next.delete(outFnKey(stmt.name));
  next.delete(aheadKey(stmt.name));
  return next.set(outFnKey(stmt.name), signature);
}

/** An out fn whose body ends in this: it builds a struct, as a struct-fn does, from the fields of this one and its parameters. */
function checkStructOutFn(source: string, stmt: OutFnStatement, kinds: NameKinds, inside: NameKinds, inferKind: InferKind): Result<NameKinds, InterpretTuffError> {
  const result = stmt.returnType;
  if (result?.kind !== TypeKind.Struct) return ok(kinds);

  const built: FnStatement = { kind: StatementKind.Fn, name: stmt.name, typeParams: [], params: stmt.params, returnType: result, body: stmt.body, thisResult: true };
  const checked = checkFn(source, built, inside, inferKind, recordSized);
  return checked.map(() => withMethod(kinds, stmt, result));
}

/** The names with a call signature for each method declared before this one, which its body calls by name. */
function withSiblings(inside: NameKinds, kinds: NameKinds): Map<string, NameKind> {
  const entries = [...kinds];
  const start = entries.reduce((found, [key], index) => (key === SCOPE_MARK ? index : found), -1);
  const next = new Map(inside);
  for (const [key, kind] of entries.slice(start + 1)) {
    if (key.startsWith(OUT_FN_PREFIX) && isSignature(kind) && kind.method !== undefined) next.set(signatureKey(kind.method.name), kind);
  }

  return next;
}

/** The error for a method without &mut this that hands out a struct holding a &mut, which it only sees as &. */
function sharedResult(source: string, name: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.ImmutableAssignment,
    FILES.check,
    echoInput(source),
    `the out fn "${echoInput(name)}" hands out a value that holds a &mut it reaches only through a shared path`,
    "a method that does not take &mut this sees every &mut its struct holds as &, and a copy of the value would give the &mut back to the caller.",
    `take &mut this in "${echoInput(name)}", or give the part of the value that holds no &mut.`,
  );
}

/** The error for a method whose result is a reference. */
function referenceResult(source: string, name: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.TypeMismatch,
    FILES.check,
    echoInput(source),
    `the body of the out fn "${echoInput(name)}" is a reference, which a method cannot return`,
    "a method's result is a value, since a reference to a field would point at the copy of the struct that the call reads.",
    `give the body the value that the reference points to, instead of a reference to it.`,
  );
}

/**
 * The problem with assigning an out let in an out fn body: only a Void out fn may change it, and only when it is declared mut.
 * Undefined when the name is not an out let of the body.
 */
export function fieldWriteProblem(source: string, name: string, kinds: NameKinds): InterpretTuffError | undefined {
  if (!kinds.has(MEMBER_KEY) || !kinds.has(outFieldKey(name))) return undefined;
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
