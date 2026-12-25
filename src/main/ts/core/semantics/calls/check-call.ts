import { intoProblem } from "../types/type-test.ts";
import { FILES, type InterpretTuffError, echoInput } from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { ExprKind, TypeKind, type CallExpr, type Contract, type MethodDecl } from "../../syntax/base/ast.ts";
import { compatibleKinds, isFnKind, isParamKind, isStructKind, reachedKind, type FnKind } from "../types/base/kinds.ts";
import { containsParam } from "../../syntax/types/same-type.ts";
import { holdsWritable } from "../types/shared-view.ts";
import type { StructType } from "../../syntax/base/ast.ts";
import { MEMBER_KEY, MUTATING_KEY, mutableKey } from "./signature/name-keys.ts";
import { argumentLengthMismatch, typeMismatch, unseenLength, unseenLengthError } from "../arrays/kind-lengths.ts";
import { bindTypes, substitute, type Bindings } from "../../syntax/types/instantiate.ts";
import { PASSABLE_WHY, hostText, hostTextList, refusedPart } from "../../syntax/types/host-types.ts";
import { mutatingWithoutMut, mutatingInShared, unseenSibling, sharedObject, sharedCopy, writableResult, arityMismatch, noMethod, notAFunction, writtenDrop, typeArityMismatch, untypedRecursion, unknownFunction } from "./call-errors.ts";
import { typeOfKind } from "../types/kind-type.ts";
import { modeOfWrites } from "../state/writes.ts";
import { plainCall, takesReceiver } from "./receiver-call.ts";
import { boundProblem, receiverProblem } from "./type-bounds.ts";
import { inferBindings, receiverParam, recordTypeArgs, typeArgsOf } from "./infer-type-args.ts";
import { isUntypedClosure, lambdaParams, typeClosure } from "./lambda-params.ts";
import { unknownName } from "../state/scope.ts";
import { aKind, type Kind } from "../types/base/kinds.ts";
import { checkLiteralFits, kindOfType } from "../types/type-test.ts";
import { SCOPE_MARK, variableKind, type FnSignature, type NameKind, type NameKinds, type InferKind, signatureKey, isKindEntry, isSignature } from "./signature/signature.ts";
import { refinementProblem } from "./refinement/problem.ts";
import { done, goOn, loopResults, eachResult } from "../../diagnostics/result-loops.ts";

import { recursionKey } from "./signature/name-keys.ts";

/** The signature this.f() finds: a fn declared after the last scope marker, or any fn at the top level. */
function localFunction(kinds: NameKinds, name: string): NameKind {
  const entries = [...kinds];
  const start = entries.reduce((found, [key], index) => (key === SCOPE_MARK ? index : found), -1);
  return entries.slice(start + 1).find(([key]) => key === signatureKey(name))?.[1];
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
    if (plain !== undefined) {
      // The receiver is the first argument of the plain call, so the count the user wrote leaves it out.
      const signature = kinds.get(signatureKey(expr.name));
      if (isSignature(signature) && signature.params.length !== plain.args.length) {
        return err(arityMismatch(FILES.check, source, expr.name, signature.params.length - 1, expr.args.length));
      }

      return checkCall(source, plain, kinds, inferKind);
    }

    const owner = expr.receiver;
    const method = receiverMethod(source, owner, expr.name, kinds, expr);
    return method.andThen((methodValue) => {
      if (methodValue === undefined) return ok(undefined);

      const held = variableKind(kinds, owner);
      const through = held === undefined ? undefined : reachedKind(held);
      const writable = through === undefined ? kinds.has(mutableKey(owner)) : through.writable;
      if (methodValue.method?.mutates === true && !writable && through?.referent !== undefined && isParamKind(through.referent) && through.referent.object === true) {
        return err(sharedObject(source, owner, expr.name, through.referent.param));
      }

      const reached = through === undefined ? held : through.referent;
      if (methodValue.method?.mutates === true && reached !== undefined && isStructKind(reached) && reached.struct.shared === true) {
        return err(sharedCopy(source, owner, expr.name));
      }
      if (reached !== undefined && isStructKind(reached) && handsOutWritable(reached.struct, expr.name)) return err(writableResult(source, owner, expr.name));
      if (methodValue.method?.mutates === true && !writable) {
        const { receiver } = methodValue.method;
        return err(mutatingWithoutMut(FILES.check, source, owner, expr.name, receiver?.type.kind === TypeKind.Ref && receiver.type.writable));
      }

      return checkSignedCall(source, expr, methodValue, kinds, inferKind);
    });
  }

  const signature = expr.local === true ? localFunction(kinds, expr.name) : kinds.get(signatureKey(expr.name));
  if (!isSignature(signature)) {
    const held = expr.local === true ? undefined : variableKind(kinds, expr.name);
    if (isFnKind(held)) return checkFnValueCall(source, expr, held, kinds, inferKind);
    if (held !== undefined) return err(notAFunction(source, expr.name, held));

    if (kinds.has(recursionKey(expr.name))) return err(untypedRecursion(source, expr.name));

    return err(kinds.has(MEMBER_KEY) ? unseenSibling(source, expr.name) : unknownFunction(FILES.check, source, expr.name));
  }

  if (expr.name === "drop" && takesByValue(signature)) return err(writtenDrop(source));

  if (kinds.has(MEMBER_KEY) && signature.method?.mutates === true && !kinds.has(MUTATING_KEY)) return err(mutatingInShared(source, expr.name));

  return checkSignedCall(source, expr, signature, kinds, inferKind);
}

/** Whether the signature takes a struct or an array by value as its receiver, which makes a fn named drop a drop. */
function takesByValue(signature: FnSignature): boolean {
  const receiver = signature.receiver ? signature.params[0] : undefined;
  return receiver?.kind === TypeKind.Struct || receiver?.kind === TypeKind.Array;
}

/**
 * Whether a method that does not take &mut this gives, in this instance of its struct, a result that may write. Its body was
 * checked with type parameters, which hide the &mut that a type argument brings.
 */
function handsOutWritable(struct: StructType, name: string): boolean {
  const declared = struct.template?.methods?.find((method) => method.name === name);
  const given = struct.methods?.find((method) => method.name === name);
  if (declared === undefined || given === undefined || given.mutates === true || !containsParam(declared.returnType)) return false;

  return holdsWritable(kindOfType(given.returnType));
}

/**
 * NAME.f(...) as the plain call f(&NAME, ...), when the struct that NAME holds has no method f and a fn f takes a
 * reference to that struct first. Undefined when the call is a method, or when the kind of NAME is not known.
 */
export function plainCallOnHeld(expr: CallExpr, kinds: NameKinds): CallExpr | undefined {
  const receiver = expr.receiver;
  const held = receiver === undefined ? undefined : variableKind(kinds, receiver);
  if (receiver === undefined || held === undefined) return undefined;
  if (isStructKind(held) && held.struct.methods?.some((candidate) => candidate.name === expr.name) === true) return undefined;

  const signature = kinds.get(signatureKey(expr.name));
  const first = isSignature(signature) ? receiverParam(expr, signature.typeParams, signature.params, held) : undefined;
  return first !== undefined && takesReceiver(first, held) ? plainCall(expr, receiver, first) : undefined;
}

/** The method NAME.f of the struct that NAME holds, as a signature. Undefined when the kind of NAME is not known before running. */
function receiverMethod(source: string, receiver: string, name: string, kinds: NameKinds, call: CallExpr): Result<FnSignature | undefined, InterpretTuffError> {
  if (!kinds.has(receiver)) return err(unknownName(FILES.check, source, receiver));

  const held = variableKind(kinds, receiver);
  if (held === undefined) return ok(undefined);

  // A name that holds a reference to a struct has the methods of the struct.
  const through = reachedKind(held);
  const struct = through === undefined ? held : through.referent;
  // A parameter bounded by a contract has the methods of the contract.
  if (struct !== undefined && isParamKind(struct) && struct.contract !== undefined) return contractMethod(source, receiver, name, struct.contract);
  if (struct === undefined || !isStructKind(struct)) {
    const signature = kinds.get(signatureKey(name));
    const wanted = isSignature(signature) && signature.receiver ? signature.params[0] : undefined;
    if (wanted !== undefined && isSignature(signature)) return err(receiverProblem(source, call, signature, held, wanted));

    return err(noMethod(source, receiver, name, held));
  }

  const method = struct.struct.methods?.find((candidate) => candidate.name === name);
  if (method === undefined || method.private === true) return err(unknownFunction(FILES.check, source, `${receiver}.${name}`));

  return ok({ typeParams: [], params: method.params.map((param) => param.type), receiver: false, result: method.returnType, assigns: new Set<string>(), method });
}

/** The method that a contract gives a parameter bounded by it, with the contract's type arguments in place. */
function contractMethod(source: string, receiver: string, name: string, contract: Contract): Result<FnSignature, InterpretTuffError> {
  const wanted = contract.methods.find((method) => method.name === name);
  if (wanted === undefined) return err(unknownFunction(FILES.check, source, `${receiver}.${name}`));

  const bindings = bindTypes(contract.typeParams, contract.args);
  const params = wanted.params.map((param) => ({ name: param.name, type: substitute(param.type, bindings) }));
  const result = substitute(wanted.returnType, bindings);
  const method: MethodDecl = { name, params, returnType: result, body: { kind: ExprKind.Void }, mutates: wanted.mutates };
  return ok({ typeParams: [], params: params.map((param) => param.type), receiver: false, result, assigns: new Set<string>(), method });
}

/**
 * For a call that writes no type arguments, records the ones its arguments give, when they give every one. It returns the
 * argument kinds it read, so the caller does not check them again, which would take exponential time for nested calls.
 */
function inferCall(source: string, expr: CallExpr, signature: FnSignature, kinds: NameKinds, inferKind: InferKind): Result<readonly (Kind | undefined)[] | undefined, InterpretTuffError> {
  if (expr.typeArgs.length > 0 || signature.typeParams.length === 0) return ok(undefined);

  // A closure with unwritten parameter types is read after the other arguments, which may give the types it takes.
  const given: (Kind | undefined)[] = [];
  const read = eachResult(expr.args, (argument) => {
    if (isUntypedClosure(argument)) {
      given.push(undefined);
      return ok(undefined);
    }

    return inferKind(source, argument, kinds).andThen((kind) => {
      given.push(kind);
      return ok(undefined);
    });
  });
  return read.andThen(() => inferClosures(source, expr, signature, kinds, inferKind, given)).andThen(() => {
    const found = inferBindings(signature.typeParams, signature.params, given);
    const args = signature.typeParams.flatMap((name) => found.get(name) ?? []);
    if (args.length === signature.typeParams.length) recordTypeArgs(expr, args);

    return ok(given);
  });
}

/** Reads the closures with unwritten parameter types, adding the kind of each to given. */
function inferClosures(source: string, expr: CallExpr, signature: FnSignature, kinds: NameKinds, inferKind: InferKind, given: (Kind | undefined)[]): Result<void, InterpretTuffError> {
  // Reading one closure can give the types another takes, so the rest are tried again while one is read.
  const waiting = new Map([...expr.args.entries()].filter(([index, argument]) => isUntypedClosure(argument) && signature.params[index] !== undefined));
  return loopResults<undefined, undefined, InterpretTuffError>(undefined, () => {
    let read = false;
    return eachResult(waiting, ([index, argument]) => {
      const parameter = signature.params[index];
      if (parameter === undefined || argument.kind !== ExprKind.Lambda) return ok(undefined);

      const bound = inferBindings(signature.typeParams, signature.params, given);
      typeClosure(argument, substitute(parameter, bound), new Set(signature.typeParams.filter((name) => !bound.has(name))));
      if (lambdaParams(argument) === undefined) return ok(undefined);

      return inferKind(source, argument, kinds).andThen((kind) => {
        given[index] = kind;
        waiting.delete(index);
        read = true;
        return ok(undefined);
      });
    }).map(() => (read ? goOn(undefined) : done(undefined)));
  }).andThen(() =>
    // Nothing gives these their types, and reading one says so.
    eachResult(waiting, ([index, argument]) => inferKind(source, argument, kinds).andThen((kind) => {
      given[index] = kind;
      return ok(undefined);
    })));
}

/** The error for a call of a generic extern fn whose type arguments give a parameter or result a type that a host cannot pass. */
function unpassableArgument(source: string, name: string, signature: FnSignature, typeArgs: Bindings): InterpretTuffError | undefined {
  // A &Str parameter is converted where it is written, so only the other types are what the arguments make them.
  const declared = [...signature.params.filter((param) => !hostText(param) && !hostTextList(param)), signature.result];
  const part = declared.flatMap((type) => (type.kind === TypeKind.Inferred || type.kind === TypeKind.Ref ? [] : (refusedPart(substitute(type, typeArgs)) ?? [])))[0];
  if (part === undefined) return undefined;

  return typeMismatch(source, `the call of the extern fn "${echoInput(name)}" passes the type ${part}, which a host cannot pass`, PASSABLE_WHY, `call ${echoInput(name)} with a type argument that is a number, a boolean, an extern type, or a struct or array of these.`);
}

/** Checks the arguments of a call against its signature, and gives the call's result kind. */
function checkSignedCall(
  source: string,
  expr: CallExpr,
  signature: FnSignature,
  kinds: NameKinds,
  inferKind: InferKind,
): Result<Kind | undefined, InterpretTuffError> {
  if (expr.args.length !== signature.params.length) {
    return err(arityMismatch(FILES.check, source, expr.name, signature.params.length, expr.args.length));
  }

  return inferCall(source, expr, signature, kinds, inferKind).andThen((inferred) => checkArguments(source, expr, signature, kinds, inferKind, inferred));
}

/** Checks each argument of a call once the type arguments are known. inferred holds the argument kinds already read. */
function checkArguments(
  source: string,
  expr: CallExpr,
  signature: FnSignature,
  kinds: NameKinds,
  inferKind: InferKind,
  inferred: readonly (Kind | undefined)[] | undefined,
): Result<Kind | undefined, InterpretTuffError> {
  const given = typeArgsOf(expr);
  if (given.length !== signature.typeParams.length) {
    return err(typeArityMismatch(FILES.check, source, expr.name, signature.typeParams.length, given.length));
  }

  const bounds = boundProblem(source, expr.name, signature.typeBounds ?? [], signature.typeParams, given, signature.params);
  if (bounds !== undefined) return err(bounds);

  // Each parameter and the result are seen with the call's type arguments in place of the type parameters.
  const typeArgs = bindTypes(signature.typeParams, given);
  const unpassable = signature.host === true ? unpassableArgument(source, expr.name, signature, typeArgs) : undefined;
  if (unpassable !== undefined) return err(unpassable);

  return eachResult(signature.params.entries(), ([index, parameter]) => {
    const argument = expr.args[index];
    if (argument === undefined) return ok(undefined);

    const type = substitute(parameter, typeArgs);
    if (inferred === undefined) typeClosure(argument, type, new Set());

    return (inferred === undefined ? inferKind(source, argument, kinds) : ok(inferred[index])).andThen((kind) => {
      const wanted = kindOfType(type);
      const lengths = kind === undefined ? undefined : argumentLengthMismatch(source, `argument ${index + 1} of "${echoInput(expr.name)}"`, wanted, kind);
      if (lengths !== undefined) return err(lengths);

      if (kind !== undefined && unseenLength(wanted, kind)) return err(unseenLengthError(source, `argument ${index + 1} of "${echoInput(expr.name)}"`, wanted));

      const taken = intoProblem(source, argument, wanted, kind, compatibleKinds, () => {
        if (kind === undefined) return undefined;

        return typeMismatch(
          source,
          `argument ${index + 1} of "${echoInput(expr.name)}" is ${aKind(kind)}, but the parameter is ${aKind(wanted)}`,
          "an argument goes to a parameter of a fixed type, and this argument has another type.",
          `pass ${aKind(wanted)} as argument ${index + 1}, or change the parameter's type.`,
        );
      });
      if (taken !== undefined) return err(taken);

      return checkLiteralFits(source, argument, type).andThen(() => {
        // A refined parameter takes only the arguments that satisfy its refinement, which this call checks, as a refined let does.
        const refined = type.kind === TypeKind.Sized ? refinementProblem(source, type, argument, kinds, `argument ${index + 1} of "${echoInput(expr.name)}"`) : undefined;
        return refined === undefined ? ok(undefined) : err(refined);
      });
    });
  }).map(() => (signature.result.kind === TypeKind.Inferred ? signature.inferred : kindOfType(substitute(signature.result, typeArgs))));
}

/**
 * The kind of a declared fn used as a value, such as add in let f = add;. Undefined when no such fn is in scope, or it is
 * generic, since its type arguments are not known from the name, or it is a receiver.
 */
export function fnValueKind(kinds: NameKinds, name: string): FnKind | undefined {
  if (kinds.has(name)) return undefined;

  const signature = kinds.get(signatureKey(name));
  if (!isSignature(signature) || signature.typeParams.length > 0 || signature.receiver) return undefined;

  const result = signature.result.kind === TypeKind.Inferred ? signature.inferred : kindOfType(signature.result);
  const mode = modeOfWrites(signature.assigns, [], (name) => kinds.has(name) && isKindEntry(kinds.get(name)));
  return { params: signature.params.map((param) => kindOfType(param)), result, mode };
}

/** Checks a call of a function value held by a name, against the parameter kinds of its type. The result is the type's result. */
function checkFnValueCall(
  source: string,
  expr: CallExpr,
  held: FnKind,
  kinds: NameKinds,
  inferKind: InferKind,
): Result<Kind | undefined, InterpretTuffError> {
  if (expr.args.length !== held.params.length) return err(arityMismatch(FILES.check, source, expr.name, held.params.length, expr.args.length));

  return eachResult(expr.args.entries(), ([index, argument]) => {
    // A closure with unwritten parameter types takes them from the parameter of the function value.
    const type = typeOfKind(held.params[index]);
    if (type !== undefined) typeClosure(argument, type, new Set());

    return inferKind(source, argument, kinds).andThen((kind) => {
      const wanted = held.params[index];
      if (wanted !== undefined && kind !== undefined && unseenLength(wanted, kind)) return err(unseenLengthError(source, `argument ${index + 1} of "${echoInput(expr.name)}"`, wanted));

      const taken = intoProblem(source, argument, wanted, kind, compatibleKinds, () =>
        wanted === undefined || kind === undefined
          ? undefined
          : typeMismatch(
            source,
            `argument ${index + 1} of "${echoInput(expr.name)}" is ${aKind(kind)}, but the parameter is ${aKind(wanted)}`,
            "an argument goes to a parameter of a fixed type, and this argument has another type.",
            `pass ${aKind(wanted)} as argument ${index + 1}, or change the function's type.`,
          ),
      );
      return taken === undefined ? ok(undefined) : err(taken);
    });
  }).map(() => held.result);
}
