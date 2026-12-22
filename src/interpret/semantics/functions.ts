import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { ExprKind, StatementKind, TypeKind, type CallExpr, type Expr, type FnParam, type FnStatement, type MethodDecl, type RefExpr, type ReturnTypeExpr, type Statement, type TypeExpr } from "../syntax/ast.ts";
import { compatibleKinds, isRefKind, isStructKind } from "./types/kinds.ts";
import { labelResult, setResult } from "./types/this-result.ts";
import {
  typeMismatch,
} from "./arrays/kind-lengths.ts";
import type { EvaluateExpr } from "./arrays/evaluate-array.ts";
import { bindTypes, substitute } from "../syntax/types/instantiate.ts";
import { paramNames } from "../syntax/types/same-type.ts";
import { arityMismatch, nestedParamMismatch, referenceMethod, typeArityMismatch, unknownFunction } from "./call-errors.ts";
import { plainCall, plainCallOnValue, receiverRef, takesReceiver } from "./receiver-call.ts";
import { childScope, lookup, lookupFunction, lookupLocalFunction, spendStep, toCell, unknownName, valueOf, type Binding, type Scope } from "./scope.ts";
import { aKind, type Kind } from "./types/kinds.ts";
import { type Value } from "./types/operate.ts";
import { annotate, checkLiteralFits, kindOfType } from "./types/type-test.ts";

/** What the checker knows about a declared function before the program runs. */
export interface FnSignature {
  /** The type parameters, such as T; a call gives one type argument for each, in order. */
  readonly typeParams: readonly string[];
  readonly params: readonly TypeExpr[];
  readonly result: ReturnTypeExpr;
  /** A superset of the names the body writes, directly or through the functions it calls. */
  readonly assigns: ReadonlySet<string>;
  /** Set for an out fn: the method, with its body, that a call NAME.f(...) runs. */
  readonly method?: MethodDecl;
  /** The kind of the body, for a method whose return type is inferred. Undefined when it is not known before running. */
  readonly inferred?: Kind;
}

/** What the checker holds for a name: the kind of a variable, or the signature of a function. */
export type NameKind = Kind | undefined | FnSignature;

/** The names the checker sees at one point. */
export type NameKinds = ReadonlyMap<string, NameKind>;

/** Infers the kind of an expression, as inferKind does in check.ts. Passed in so the two modules do not import each other. */
export type InferKind = (source: string, expr: Expr, kinds: NameKinds) => Result<Kind | undefined, InterpretTuffError>;

/** Set in the names of a fn's scope, before its parameters. A bare this takes the names after the last one. */
export const SCOPE_MARK = " scope";

/** The names with name bound to kind: a copy of kinds in which the name is the last one declared. */
export function bindName(kinds: NameKinds, name: string, kind: NameKind, out = false, mutable = false): Map<string, NameKind> {
  const next = new Map(kinds);
  next.delete(name);
  next.delete(outKey(name));
  next.delete(mutOutKey(name));
  next.set(name, kind);

  if (out) next.set(outKey(name), undefined);
  if (out && mutable) next.set(mutOutKey(name), undefined);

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

/** A function signature is stored under this key, which no variable name can equal. */
export function signatureKey(name: string): string {
  return `fn ${name}`;
}

/**
 * The signature of a declared function. Its assigns set adds the names that the functions it
 * calls assign, which are declared before it, so the set covers calls made through other calls.
 */
export function signatureOf(stmt: FnStatement, kinds: NameKinds, inferred?: Kind): FnSignature {
  const written = new Set<string>();
  const callees = new Set<string>();
  collectWrites(stmt.body, written, callees);
  for (const callee of callees) {
    const entry = kinds.get(signatureKey(callee));
    if (isSignature(entry)) {
      for (const name of entry.assigns) written.add(name);
    }
  }

  return { typeParams: stmt.typeParams, params: stmt.params.map((param) => param.type), result: stmt.returnType, assigns: written, inferred };
}

/**
 * Finds the names a tree writes and the functions it calls, at any depth. It visits every
 * property, so no statement or expression kind can be left out.
 */
function collectWrites(node: unknown, written: Set<string>, callees: Set<string>): void {
  if (Array.isArray(node)) {
    for (const child of node) collectWrites(child, written, callees);

    return;
  }
  if (typeof node !== "object" || node === null) return;

  if ("kind" in node && "name" in node && typeof node.name === "string") {
    if (node.kind === StatementKind.Assign || node.kind === StatementKind.AssignElement) written.add(node.name);
    if (node.kind === ExprKind.Call) callees.add(node.name);
  }

  for (const child of Object.values(node)) collectWrites(child, written, callees);
}

export function isSignature(entry: NameKind): entry is FnSignature {
  return typeof entry === "object" && "params" in entry;
}

/** Set in the names of a function body. It starts with a space, so no name or signature key equals it. */
export const BODY_KEY = " body";

/**
 * The kind of a name. In a function body every name must be declared, since the body may
 * never run. Elsewhere an unknown name is reported when the program runs.
 */
export function resolveName(source: string, kinds: NameKinds, name: string): Result<Kind | undefined, InterpretTuffError> {
  if (kinds.has(BODY_KEY) && !kinds.has(name)) return err(unknownName(FILES.check, source, name));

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

/** The kind of a variable, or undefined when it is not known before running. */
export function variableKind(kinds: NameKinds, name: string): Kind | undefined {
  const entry = kinds.get(name);
  return isSignature(entry) ? undefined : entry;
}

/** The signature this.f() finds: a fn declared after the last scope marker, or any fn at the top level. */
function localFunction(kinds: NameKinds, name: string): NameKind {
  const entries = [...kinds];
  const start = entries.reduce((found, [key], index) => (key === SCOPE_MARK ? index : found), -1);
  return entries.slice(start + 1).find(([key]) => key === signatureKey(name))?.[1];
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

  setResult(placeholder, { kind: TypeKind.Struct, name: stmt.name, id: placeholder.id, params: [], args: [], fields: body.struct.fields, methods: body.struct.methods });
  return undefined;
}

/**
 * Checks a call without running it: the function is declared, the count of arguments
 * matches, and each argument fits its parameter. The result is the declared return type.
 */
export function checkCall(
  source: string,
  expr: CallExpr,
  kinds: NameKinds,
  inferKind: InferKind,
): Result<Kind | undefined, InterpretTuffError> {
  if (expr.receiver !== undefined) {
    const plain = plainCallOnHeld(expr, kinds);
    if (plain !== undefined) return checkCall(source, plain, kinds, inferKind);

    const method = receiverMethod(source, expr.receiver, expr.name, kinds);
    if (!method.ok) return method;
    if (method.value === undefined) return ok(undefined);

    return checkSignedCall(source, expr, method.value, kinds, inferKind);
  }

  const signature = expr.local === true ? localFunction(kinds, expr.name) : kinds.get(signatureKey(expr.name));
  if (!isSignature(signature)) return err(unknownFunction(FILES.check, source, expr.name));

  return checkSignedCall(source, expr, signature, kinds, inferKind);
}

/**
 * NAME.f(...) as the plain call f(&NAME, ...), when the struct that NAME holds has no method f and a fn f takes a
 * reference to that struct first. Undefined when the call is a method, or when the kind of NAME is not known.
 */
function plainCallOnHeld(expr: CallExpr, kinds: NameKinds): CallExpr | undefined {
  const receiver = expr.receiver;
  const held = receiver === undefined ? undefined : variableKind(kinds, receiver);
  if (receiver === undefined || held === undefined || !isStructKind(held)) return undefined;
  if (held.struct.methods?.some((candidate) => candidate.name === expr.name) === true) return undefined;

  const signature = kinds.get(signatureKey(expr.name));
  return isSignature(signature) && takesReceiver(signatureParam(signature), held.struct.name) ? plainCall(expr, receiver) : undefined;
}

/** The first parameter type of a signature, as a param for takesReceiver. */
function signatureParam(signature: FnSignature): FnParam | undefined {
  const type = signature.params[0];
  return type === undefined ? undefined : { name: "", type };
}

/** The method NAME.f of the struct that NAME holds, as a signature. Undefined when the kind of NAME is not known before running. */
function receiverMethod(source: string, receiver: string, name: string, kinds: NameKinds): Result<FnSignature | undefined, InterpretTuffError> {
  if (!kinds.has(receiver)) return err(unknownName(FILES.check, source, receiver));

  const held = variableKind(kinds, receiver);
  if (held === undefined) return ok(undefined);
  if (!isStructKind(held)) {
    return err(
      typeMismatch(
        source,
        `"${echoInput(receiver)}" is ${aKind(held)}, which has no method named "${echoInput(name)}"`,
        "only a struct has methods, and the methods of a struct are the out fns of the fn that returns it.",
        `call the method on the struct that a fn with out fns returns, or call a plain fn as ${echoInput(name)}(...).`,
      ),
    );
  }

  const method = held.struct.methods?.find((candidate) => candidate.name === name);
  if (method === undefined) return err(unknownFunction(FILES.check, source, `${receiver}.${name}`));

  return ok({ typeParams: [], params: method.params.map((param) => param.type), result: method.returnType, assigns: new Set<string>(), method });
}

/** Checks the arguments of a call against its signature, and gives the call's result kind. */
function checkSignedCall(
  source: string,
  expr: CallExpr,
  signature: FnSignature,
  kinds: NameKinds,
  inferKind: InferKind,
): Result<Kind | undefined, InterpretTuffError> {
  if (expr.typeArgs.length !== signature.typeParams.length) {
    return err(typeArityMismatch(FILES.check, source, expr.name, signature.typeParams.length, expr.typeArgs.length));
  }
  if (expr.args.length !== signature.params.length) {
    return err(arityMismatch(FILES.check, source, expr.name, signature.params.length, expr.args.length));
  }

  // Each parameter and the result are seen with the call's type arguments in place of the type parameters.
  const typeArgs = bindTypes(signature.typeParams, expr.typeArgs);
  for (const [index, parameter] of signature.params.entries()) {
    const argument = expr.args[index];
    if (argument === undefined) continue;

    const type = substitute(parameter, typeArgs);
    const kind = inferKind(source, argument, kinds);
    if (!kind.ok) return kind;

    const wanted = kindOfType(type);
    if (kind.value !== undefined && !compatibleKinds(wanted, kind.value)) {
      return err(
        typeMismatch(
          source,
          `argument ${index + 1} of "${echoInput(expr.name)}" is ${aKind(kind.value)}, but the parameter is ${aKind(wanted)}`,
          "an argument goes to a parameter of a fixed type, and this argument has another type.",
          `pass ${aKind(wanted)} as argument ${index + 1}, or change the parameter's type.`,
        ),
      );
    }

    const fits = checkLiteralFits(source, argument, type);
    if (!fits.ok) return fits;
  }

  if (signature.result.kind === TypeKind.Inferred) return ok(signature.inferred);

  return ok(kindOfType(substitute(signature.result, typeArgs)));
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
): Result<NameKinds, InterpretTuffError> {
  let inside = bindName(kinds, SCOPE_MARK, undefined);
  for (const param of stmt.params) inside = bindName(inside, param.name, kindOfType(param.type));

  const declaredTypes: readonly TypeExpr[] = stmt.returnType.kind === TypeKind.Inferred ? [] : [stmt.returnType];
  const outer = [...declaredTypes, ...stmt.params.map((param) => param.type)]
    .flatMap(paramNames)
    .find((name) => !stmt.typeParams.includes(name));
  if (outer !== undefined) return err(nestedParamMismatch(source, stmt.name, outer));

  inside.set(BODY_KEY, undefined);

  const body = inferKind(source, stmt.body, inside);
  if (!body.ok) return body;

  if (stmt.thisResult === true) {
    const problem = setThisResult(source, stmt, body.value);
    if (problem !== undefined) return err(problem);
  }

  // A method without a return type has the type of its body, so only a declared return type is checked against the body.
  const declared = stmt.returnType.kind !== TypeKind.Inferred;
  if (!declared && body.value !== undefined && isRefKind(body.value)) return err(referenceMethod(source, stmt.name));

  const wanted = declared ? kindOfType(stmt.returnType) : undefined;
  // A fn whose body ends in this returns the struct built from that body, so the return type matches by construction.
  if (declared && stmt.thisResult !== true && body.value !== undefined && wanted !== undefined && !compatibleKinds(wanted, body.value)) {
    return err(
      typeMismatch(
        source,
        `the body of "${echoInput(stmt.name)}" is ${aKind(body.value)}, but the return type is ${aKind(wanted)}`,
        "a function's body must have the type its return type declares, and it has another.",
        `make the body ${aKind(wanted)}, or change the return type.`,
      ),
    );
  }

  if (declared) {
    const fits = checkLiteralFits(source, stmt.body, stmt.returnType);
    if (!fits.ok) return fits;
  }

  // A generic body may have the kind of a type parameter, which is not a kind a call can have, so its result stays unknown.
  const inferred = declared || stmt.typeParams.length > 0 ? undefined : body.value;
  return ok(bindName(kinds, signatureKey(stmt.name), signatureOf(stmt, kinds, inferred)));
}

/**
 * The scope after a declaration. The function keeps the scope from before the declaration,
 * so its body sees the names declared earlier and never itself.
 */
export function declareFunction(stmt: FnStatement, scope: Scope): Scope {
  const functions = new Map(scope.functions).set(stmt.name, {
    typeParams: stmt.typeParams,
    params: stmt.params,
    returnType: stmt.returnType,
    body: stmt.body,
    scope,
    thisResult: stmt.thisResult === true,
  });
  return { ...scope, functions };
}

/**
 * Runs a call. The arguments are evaluated in order in the caller's scope, then the body
 * runs in a new scope inside the function's own scope. Each call spends one step.
 */
export function evaluateCall(
  source: string,
  expr: CallExpr,
  scope: Scope,
  evaluateExpr: EvaluateExpr,
): Result<Value, InterpretTuffError> {
  if (expr.receiver !== undefined) return evaluateReceiverCall(source, expr, expr.receiver, scope, evaluateExpr);

  const spent = spendStep(source, scope);
  if (spent !== undefined) return err(spent);

  const declared = expr.local === true ? lookupLocalFunction(scope, expr.name) : lookupFunction(scope, expr.name);
  if (declared === undefined) return err(unknownFunction(FILES.evaluate, source, expr.name));
  if (expr.args.length !== declared.params.length) {
    return err(arityMismatch(FILES.evaluate, source, expr.name, declared.params.length, expr.args.length));
  }

  // The type arguments are resolved in the caller's scope, since they may name its own type parameters.
  const typeArgs = bindTypes(declared.typeParams, expr.typeArgs.map((arg) => substitute(arg, scope.typeArgs)));
  const bindings = new Map<string, Binding>();
  for (const [index, param] of declared.params.entries()) {
    const argument = expr.args[index];
    if (argument === undefined) continue;

    const value = evaluateExpr(source, argument, scope);
    if (!value.ok) return value;

    const type = substitute(param.type, typeArgs);
    const given = annotate(source, type, value.value);
    if (!given.ok) return given;

    bindings.set(param.name, { mutable: false, cell: toCell(given.value, kindOfType(type)) });
  }

  const body = evaluateExpr(source, declared.body, { ...childScope(declared.scope), bindings, typeArgs, fnScope: true });
  if (!body.ok) return body;

  // A method without a return type has the type of its body, which is not checked against a declared type at run time.
  if (declared.returnType.kind === TypeKind.Inferred) return ok(body.value);

  const result = declared.thisResult === true ? labelResult(body.value, declared.returnType) : body.value;
  return annotate(source, substitute(declared.returnType, typeArgs), result);
}

/**
 * Runs NAME.f(...). When the struct that NAME holds has no method f, and a fn f takes a reference to that struct first,
 * the call is the plain call f(&NAME, ...). Otherwise it is a method of the struct.
 */
function evaluateReceiverCall(
  source: string,
  expr: CallExpr,
  receiver: string,
  scope: Scope,
  evaluateExpr: EvaluateExpr,
): Result<Value, InterpretTuffError> {
  const plain = plainCallOnValue(expr, receiver, scope);
  if (plain !== undefined) return evaluateCall(source, plain, scope, evaluateExpr);

  return evaluateMethodCall(source, expr, receiver, scope, evaluateExpr);
}

/**
 * Runs a method call NAME.f(...). The body of f sees the fields of the struct that NAME holds and its own params, and
 * nothing else, so it is run with those as its bindings. The struct itself is not changed.
 */
function evaluateMethodCall(
  source: string,
  expr: CallExpr,
  receiver: string,
  scope: Scope,
  evaluateExpr: EvaluateExpr,
): Result<Value, InterpretTuffError> {
  const spent = spendStep(source, scope);
  if (spent !== undefined) return err(spent);

  const binding = lookup(scope, receiver);
  if (binding === undefined) return err(unknownName(FILES.evaluate, source, receiver));

  const held = valueOf(binding.cell);
  if (!("elements" in held) || !isStructKind(held.kind)) return err(unknownFunction(FILES.evaluate, source, `${receiver}.${expr.name}`));

  const method = held.kind.struct.methods?.find((candidate) => candidate.name === expr.name);
  if (method === undefined) return err(unknownFunction(FILES.evaluate, source, `${receiver}.${expr.name}`));
  if (expr.args.length !== method.params.length) {
    return err(arityMismatch(FILES.evaluate, source, expr.name, method.params.length, expr.args.length));
  }

  const bindings = new Map<string, Binding>();
  for (const [index, field] of held.kind.struct.fields.entries()) {
    const element = held.elements[index];
    if (element !== undefined) bindings.set(field.name, { mutable: false, cell: toCell(element, kindOfType(field.type)) });
  }
  for (const [index, param] of method.params.entries()) {
    const argument = expr.args[index];
    if (argument === undefined) continue;

    const value = evaluateExpr(source, argument, scope);
    if (!value.ok) return value;

    const given = annotate(source, param.type, value.value);
    if (!given.ok) return given;

    bindings.set(param.name, { mutable: false, cell: toCell(given.value, kindOfType(param.type)) });
  }

  // The body has no parent scope, so it reads only the receiver's fields and its params, never the caller's names.
  const methodScope: Scope = { parent: undefined, bindings, functions: new Map(), typeArgs: scope.typeArgs, budget: scope.budget, fnScope: true };
  const body = evaluateExpr(source, method.body, methodScope);
  if (!body.ok) return body;

  return annotate(source, method.returnType, body.value);
}
