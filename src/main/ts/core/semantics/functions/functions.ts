import { intoProblem } from "../types/type-test.ts";
import { familyOfDrop, droppedBy, structDropKey } from "../types/drop-keys.ts";
import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { outsideLoop, checkReturnsDeclared, inFnBody, joinReturns, type SizeRecorder } from "./check-return.ts";
import { PATH_SEPARATOR } from "../../syntax/nodes/ast-kinds.ts";
import { ExprKind, StatementKind, TypeKind, type CallExpr, type Expr, type FnParam, type FnStatement, type MethodDecl, type RefExpr, type ReturnTypeExpr, type Statement, type TypeExpr, type LetStatement, type TypeBound } from "../../syntax/base/ast.ts";
import { compatibleKinds, isParamKind, isRefKind, isStructKind } from "../types/base/kinds.ts";
import { labelResult, resolveStruct, setResult } from "../types/this-result.ts";
import { capturedKey, METHOD_KEY, mutableKey, narrowedKey, OUTER_TYPE_PREFIX, outerTypeKey, outFieldKey, plainKey, privateKey, refinedKey, TYPE_PARAM_PREFIX, typeParamKey, recursionKey } from "../calls/signature/name-keys.ts";
import {
  argumentLengthMismatch,
  typeMismatch,
} from "../arrays/kind-lengths.ts";
import { findRun, runStarting } from "./recursion.ts";
import type { EvaluateExpr } from "../arrays/evaluate-array.ts";
import { bindTypes, substitute } from "../../syntax/types/instantiate.ts";
import { parameterBoundProblem } from "../calls/refinement/problem.ts";
import { paramNames } from "../../syntax/types/same-type.ts";
import { typeName } from "../../syntax/types/type-name.ts";
import { mutatingWithoutMut, arityMismatch, methodShadowed, nestedParamMismatch, noMethod, referenceMethod, typeArityMismatch, unknownFunction } from "../calls/call-errors.ts";
import { plainCall, plainCallOnValue, takesReceiver } from "../calls/receiver-call.ts";
import { boundProblem, firstParam, receiverProblem } from "../calls/type-bounds.ts";
import { evaluateMethodCall } from "../calls/method-call.ts";
import { eqStructOf, operatorExpansion, structEqKey } from "../state/struct-equality.ts";
import { dropProblem } from "../drop/check-drop.ts";
import { annotateArgument, childScope, lookup, lookupFunction, lookupLocalFunction, toCell, unknownName, valueOf, type Binding, type Scope } from "../state/scope.ts";
import { aKind, ValueKind, type Kind } from "../types/base/kinds.ts";
import { type Value } from "../types/base/operate.ts";
import { annotate, checkLiteralFits, kindOfType } from "../types/type-test.ts";
import { type FnSignature, type NameKind, isKindEntry, isNameFacts, type NameKinds, type InferKind, signatureKey, signatureOf, variableKind, isSignature, SCOPE_MARK } from "../calls/signature/signature.ts";

/** The names with name bound to kind: a copy of kinds in which the name is the last one declared. */
export function bindName(kinds: NameKinds, name: string, kind: NameKind, out = false, mutable = false): Map<string, NameKind> {
  const next = new Map(kinds);
  next.delete(name);
  next.delete(outKey(name));
  next.delete(mutOutKey(name));
  next.delete(mutableKey(name));
  next.delete(outFieldKey(name));
  next.delete(plainKey(name));
  next.delete(capturedKey(name));
  next.delete(refinedKey(name));
  next.delete(narrowedKey(name));
  // An index known to be below the length of this name is no longer known so, since the name now holds another array.
  for (const [key, entry] of next) {
    if (isNameFacts(entry) && [entry.below, entry.atMost, entry.atLeast, entry.minusAtMost, entry.minusAtLeast].some((names) => names?.includes(name) === true)) {
      const without = (names: readonly string[] | undefined): readonly string[] | undefined => names?.filter((each) => each !== name);
      next.set(key, {
        ...entry,
        below: without(entry.below),
        atMost: without(entry.atMost),
        atLeast: without(entry.atLeast),
        minusAtMost: without(entry.minusAtMost),
        minusAtLeast: without(entry.minusAtLeast),
      });
    }
  }

  next.set(name, kind);

  if (out) next.set(outKey(name), undefined);
  if (out && mutable) next.set(mutOutKey(name), undefined);
  if (mutable) next.set(mutableKey(name), undefined);

  return next;
}

/** The key that marks a name as an out let. It has a space, so no name equals it. */
export function outKey(name: string): string {
  return `out ${name}`;
}

/** The prefix of the key of an out fn. It has a space, so no name equals it. */
export const OUT_FN_PREFIX = "out fn ";

/** The key of an out fn, whose signature holds its method. */
export function outFnKey(name: string): string {
  return `${OUT_FN_PREFIX}${name}`;
}

/** The key that marks an out let as mut, so its field of the returned struct is mutable. It has a space, so no name equals it. */
export function mutOutKey(name: string): string {
  return `out mut ${name}`;
}

/** Set in the names of a body that has out fns with a receiver: the kind of the struct the fn returns, found by a first check. It starts with a space. */
export const ENCLOSING_KEY = " enclosing";

/** Set in the names of the first check of a body, which finds the struct. Out fns are skipped then, since they need it. */
export const FIRST_PASS_KEY = " first pass";

/** Set in the names of a fn with a declared return type, whose out fns have no struct. It starts with a space. */
export const DECLARED_RETURN_KEY = " declared return";

export { METHOD_KEY };

/** The kind of a name. Every name must be declared, since a branch that never runs is still checked. */
export function resolveName(source: string, kinds: NameKinds, name: string): Result<Kind | undefined, InterpretTuffError> {
  if (!kinds.has(name)) return err(unknownName(FILES.check, source, name));

  return ok(variableKind(kinds, name));
}

/** The existing name a statement writes to or borrows, if it has one. */
export function writtenName(stmt: Statement): string | undefined {
  if (
    stmt.kind === StatementKind.Assign ||
    stmt.kind === StatementKind.AssignElement
  ) {
    return stmt.name;
  }

  return undefined;
}

/** The names in the body of a struct-fn: the struct it returns, whose private fields its methods may reach. */
function enclosed(inside: NameKinds, stmt: FnStatement, found: Kind | undefined): NameKinds {
  if (stmt.returnType.kind !== TypeKind.Struct || found === undefined || !isStructKind(found)) return bindName(inside, ENCLOSING_KEY, found);

  // A method's receiver has the struct's own id, so a value of it keeps its identity wherever it goes.
  const { id } = stmt.returnType.template ?? stmt.returnType;
  return bindName(inside, ENCLOSING_KEY, { struct: { ...found.struct, id } }).set(privateKey(id), undefined);
}

/**
 * Gives the placeholder of a fn without a return type the struct of its body's out names. The name then stands for
 * that struct, in every later type.
 */
function setThisResult(source: string, stmt: FnStatement, body: Kind | undefined): InterpretTuffError | undefined {
  const placeholder = stmt.returnType;
  if (placeholder.kind !== TypeKind.Struct) return undefined;
  if (body === undefined || !isStructKind(body)) {
    return interpretError(
      InterpretTuffReason.TypeMismatch,
      FILES.check,
      echoInput(source),
      `the struct that "${echoInput(stmt.name)}" returns has a field whose type is not known before running`,
      "a fn without a return type returns the struct of its out names, so each out name needs a type known before running.",
      `give the out name a type, such as out let x : I32 = 100;, or declare the fn with a return type.`,
    );
  }

  // A generic struct-fn returns an instance of its template, which is what the fields belong to.
  const target = placeholder.template ?? placeholder;
  setResult(target, { kind: TypeKind.Struct, name: target.name, id: target.id, params: target.params, args: [], fields: body.struct.fields, methods: body.struct.methods, satisfied: target.satisfied, module: target.module });
  return undefined;
}

/** The problem with a type whose drop names a value, such as a closure, and not a declared fn. Undefined otherwise. */
function dropOfValue(source: string, stmt: FnStatement, kinds: NameKinds): InterpretTuffError | undefined {
  const statement = stmt.drops !== undefined && stmt.body.kind === ExprKind.Block ? stmt.body.statements[0] : undefined;
  const call = statement?.kind === StatementKind.Expression ? statement.value : undefined;
  if (call?.kind !== ExprKind.Call || !kinds.has(call.name) || isSignature(kinds.get(signatureKey(call.name)))) return undefined;

  return typeMismatch(
    source,
    `the drop "${echoInput(call.name)}" of an owned type is a value, not a declared fn`,
    "a declared fn takes over the value it ends, which a closure or another function value does not.",
    `declare it as a fn, such as fn ${echoInput(call.name)}(value : Base) : Void => { ... };`,
  );
}

/** The problem with an eq declared for an owned type, which takes the eq of its struct. Undefined for any other fn. */
function eqOfOwnedType(source: string, stmt: FnStatement): InterpretTuffError | undefined {
  const receiver = stmt.params[0];
  const type = receiver?.type.kind === TypeKind.Ref ? receiver.type.referent : receiver?.type;
  if (stmt.name !== "eq" || receiver?.name.endsWith(".this") !== true || type?.kind !== TypeKind.Struct || type.owned === undefined) return undefined;

  return typeMismatch(
    source,
    `the eq of "${echoInput(typeName(type))}" is declared on an owned type`,
    "an owned type overrides only drop, and takes the eq of its struct, so this eq would replace the struct's own.",
    `declare the eq on the struct, such as fn eq(&${echoInput(type.name)}.this, other : &${echoInput(type.name)}).`,
  );
}

/**
 * The names the parameters of a fn hold in its body. A refined parameter's name holds its refinement, as a refined let's name does.
 * A refinement whose bound lies outside its type's range is refused here, since no argument could satisfy it.
 */
export function bindParams(source: string, kinds: NameKinds, params: readonly FnParam[]): Result<Map<string, NameKind>, InterpretTuffError> {
  let bound = new Map(kinds);
  for (const param of params) {
    const range = parameterBoundProblem(source, param);
    if (range !== undefined) return err(range);

    bound = bindName(bound, param.name, kindOfType(param.type));
    // Each call checks its argument against the refinement, so the body may rely on it.
    if (param.type.kind === TypeKind.Sized && param.type.refinement !== undefined) bound.set(refinedKey(param.name), { refined: [param.type.refinement] });
  }

  return ok(bound);
}

/**
 * The names at a statement of a list: when a run of fns starts there, the fns that are called ahead of their place have their
 * signatures already.
 */
export function declareAhead(statements: readonly Statement[], index: number, kinds: NameKinds): NameKinds {
  findRun(statements, index);
  const first = statements[index];
  const run = first === undefined ? undefined : runStarting(first);
  if (run === undefined || (run.ahead.length === 0 && run.untyped.length === 0)) return kinds;

  let next: NameKinds = kinds;
  // A signature holds what its callees assign, so it is made again until that has passed through each fn of the run.
  for (let pass = 0; pass < run.members.length && run.ahead.length > 0; pass += 1) {
    for (const stmt of run.ahead) next = bindName(next, signatureKey(stmt.name), signatureOf(stmt, next));
  }

  return run.untyped.reduce((marked, name) => bindName(marked, recursionKey(name), undefined), next);
}

/**
 * Checks a declaration: the body is checked with the parameters in scope, and it must give
 * the return type. The result is the names that the statements after the declaration see.
 */
export function checkFn(
  source: string,
  stmt: FnStatement,
  kinds: NameKinds,
  inferKind: InferKind,
  recordSized: SizeRecorder,
): Result<NameKinds, InterpretTuffError> {
  // In the first check of an enclosing body, a nested fn without a return type is not checked: it gets an unknown result,
  // as before its second check. Checking it there as well would double the work at each level of nesting.
  // Its method values, whose names are paths, are not checked then either, since they call methods the struct does not yet have.
  if ((stmt.thisResult === true || stmt.name.includes(PATH_SEPARATOR)) && kinds.has(FIRST_PASS_KEY)) {
    const unknown: FnSignature = { typeParams: stmt.typeParams, params: stmt.params.map((param) => param.type), receiver: false, result: { kind: TypeKind.Inferred }, assigns: new Set<string>() };
    return ok(bindName(kinds, signatureKey(stmt.name), unknown));
  }

  const receiver = stmt.params[0];
  const receiverType = receiver?.type.kind === TypeKind.Ref ? receiver.type.referent : receiver?.type;
  const notDeclared = dropOfValue(source, stmt, kinds);
  if (notDeclared !== undefined) return err(notDeclared);

  const overridden = eqOfOwnedType(source, stmt);
  if (overridden !== undefined) return err(overridden);

  if (receiver?.name.endsWith(".this") && receiverType?.kind === TypeKind.Struct) {
    const struct = resolveStruct(receiverType);
    if (struct.methods?.some((method) => method.name === stmt.name) === true) return err(methodShadowed(source, stmt.name, struct.name));
  }

  return bindParams(source, bindName(kinds, SCOPE_MARK, undefined), stmt.params).andThen((paramKinds) => {
    const inside = withTypeParams(paramKinds, kinds, stmt.typeParams);

    const declaredTypes: readonly TypeExpr[] = stmt.returnType.kind === TypeKind.Inferred ? [] : [stmt.returnType];
    const outer = [...declaredTypes, ...stmt.params.map((param) => param.type)]
      .flatMap(paramNames)
      .find((name) => !stmt.typeParams.includes(name));
    if (outer !== undefined) return err(nestedParamMismatch(source, stmt.name, outer));

    if (stmt.thisResult === true) inside.delete(DECLARED_RETURN_KEY);
    else inside.set(DECLARED_RETURN_KEY, undefined);

    // A fn without a return type is checked twice: the first check finds the struct it returns, so the second can give its out
    // fns' receivers the fields of every out let, including those declared after them.
    const second = stmt.thisResult === true ? inferKind(source, stmt.body, bindName(inside, FIRST_PASS_KEY, undefined)).map((first) => enclosed(inside, stmt, first)) : ok(inside);

    const checked = inFnBody(stmt.thisResult !== true, () => second.andThen((scope) => inferKind(source, stmt.body, outsideLoop(scope))));
    const body = checked.value;
    return body.andThen((bodyValue) => {
      if (stmt.thisResult === true) {
        const problem = setThisResult(source, stmt, bodyValue);
        if (problem !== undefined) return err(problem);
      }

      // A method without a return type has the type of its body, so only a declared return type is checked against the body.
      const declared = stmt.returnType.kind !== TypeKind.Inferred;
      // A return gives the result too: a declared result checks each return against it, and an inferred one joins them with the body.
      return (declared ? checkReturnsDeclared(source, checked.returns, kindOfType(stmt.returnType), recordSized) : joinReturns(source, stmt.body, bodyValue, checked.returns, recordSized)).andThen((returnKinds) => {
        const bodyKind = declared ? bodyValue : returnKinds;
        if (!declared && bodyKind !== undefined && isRefKind(bodyKind)) return err(referenceMethod(source, stmt.name));

        const wanted = declared ? kindOfType(stmt.returnType) : undefined;
        const dropError = dropProblem(source, stmt, declared ? wanted : bodyKind);
        if (dropError !== undefined) return err(dropError);

        // A fn whose body ends in this returns the struct built from that body, so the return type matches by construction.
        const taken = declared && stmt.thisResult !== true ? intoProblem(source, stmt.body, wanted, bodyKind, compatibleKinds, () => returnMismatch(source, stmt, wanted, bodyKind)) : undefined;
        if (taken !== undefined) return err(taken);

        const { returnType } = stmt;
        const fits = declared && returnType.kind !== TypeKind.Inferred ? checkLiteralFits(source, stmt.body, returnType) : ok(undefined);
        return fits.andThen(() => {
          // A generic body may have the kind of a type parameter, which is not a kind a call can have, so its result stays unknown.
          const inferred = declared || stmt.typeParams.length > 0 ? undefined : bodyKind;
          const signature = signatureOf(stmt, kinds, inferred);
          const struct = eqStructOf(stmt.name, stmt.params, stmt.typeParams);
          const dropped = droppedBy(stmt);
          const bound = bindName(kinds, signatureKey(stmt.name), signature);
          const withEq = struct === undefined ? bound : bindName(bound, signatureKey(structEqKey(struct)), signature);
          return ok(dropped === undefined ? withEq : bindDrop(withEq, stmt, dropped, signature));
        });
      });
    });
  });
}

/** The names with a drop declared: under its own name, and in what the drops of its family write. */
function bindDrop(kinds: NameKinds, stmt: FnStatement, dropped: string, signature: FnSignature): NameKinds {
  const named = bindName(kinds, signatureKey(structDropKey(dropped)), signature);
  const family = familyOfDrop(stmt);
  if (family === undefined) return named;

  const key = signatureKey(family);
  const earlier = named.get(key);
  const assigns = new Set([...(isSignature(earlier) ? earlier.assigns : []), ...signature.assigns]);
  return bindName(named, key, { ...signature, assigns });
}

/**
 * Marks the type parameters of a generic fn, and those of the generic bodies around it, which a fn declared inside them cannot
 * see. A let in the fn may then not name one of those.
 */
function withTypeParams(inside: Map<string, NameKind>, kinds: NameKinds, typeParams: readonly string[]): Map<string, NameKind> {
  const visible = [...kinds.keys()].filter((key) => key.startsWith(TYPE_PARAM_PREFIX)).map((key) => key.slice(TYPE_PARAM_PREFIX.length));
  const outer = [...kinds.keys()].filter((key) => key.startsWith(OUTER_TYPE_PREFIX)).map((key) => key.slice(OUTER_TYPE_PREFIX.length));
  const enclosing = [...visible, ...outer].filter((name) => !typeParams.includes(name));
  const marked = enclosing.reduce((next, name) => bindName(next, outerTypeKey(name), undefined), inside);

  return typeParams.reduce((next, name) => bindName(next, typeParamKey(name), undefined), marked);
}

/** The error for a fn body of another kind than its return type, which is a mismatch of lengths where only those differ. */
function returnMismatch(source: string, stmt: FnStatement, wanted: Kind | undefined, bodyKind: Kind | undefined): InterpretTuffError | undefined {
  if (wanted === undefined || bodyKind === undefined) return undefined;

  return (
    argumentLengthMismatch(source, `the body of "${echoInput(stmt.name)}"`, wanted, bodyKind, "the return type") ??
    typeMismatch(
      source,
      `the body of "${echoInput(stmt.name)}" is ${aKind(bodyKind)}, but the return type is ${wanted === ValueKind.Void ? "Void" : aKind(wanted)}`,
      "a function's body must have the type its return type declares, and it has another.",
      isParamKind(wanted) && bodyKind === ValueKind.Number
        ? `a plain number is not ${wanted.param}, so give the body a value of ${wanted.param}, such as let mut r = 0; r = <a ${wanted.param} value>; r`
        : `make the body ${aKind(wanted)}, or change the return type.`,
    )
  );
}
