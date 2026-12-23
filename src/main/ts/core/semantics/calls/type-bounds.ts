// The bounds of a fn's type parameters, which each call checks: Int takes a sized integer type, and USize takes a length.
// A length, such as 3 in computeSum<I32, 3>(), is a type argument for a length parameter, such as L in [T; L].
import { typeArgsOf } from "./infer-type-args.ts";
import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { TypeKind, type CallExpr, type Contract, type TypeBound, type TypeExpr } from "../../syntax/base/ast.ts";
import { COPY_BOUND } from "../../syntax/nodes/ast-kinds.ts";
import { bindTypes, substitute, type Bindings } from "../../syntax/types/instantiate.ts";
import { typeName } from "../../syntax/types/type-name.ts";
import { isObjectType } from "../../syntax/types/object-type.ts";
import { sameType } from "../../syntax/types/same-type.ts";
import { receiverMismatch } from "./call-errors.ts";
import { isCopyBound, type Kind } from "../types/base/kinds.ts";
import { argumentLengthMismatch } from "../arrays/kind-lengths.ts";
import { kindOfType } from "../types/type-test.ts";

/** The largest length, which is the largest USize value. */
const MAX_LENGTH = 18446744073709551615n;

/** The problem with the type arguments of a call to the fn named name, or undefined when they meet every bound. */
export function boundProblem(
  source: string,
  name: string,
  bounds: readonly TypeBound[],
  typeParams: readonly string[],
  typeArgs: readonly TypeExpr[],
  params: readonly TypeExpr[],
): InterpretTuffError | undefined {
  const given = bindTypes(typeParams, typeArgs);
  for (const bound of bounds) {
    const arg = given.get(bound.name);
    // A bound's contract may name the type parameters before it, such as L : List<T>.
    const contract = bound.contract === undefined ? undefined : { ...bound.contract, args: bound.contract.args.map((each) => substitute(each, given)) };
    if (arg !== undefined && !satisfies({ ...bound, contract }, arg)) {
      return problem(
        source,
        `the type argument for "${bound.name}" in the call to "${echoInput(name)}" is ${typeName(arg)}, which is not ${describe(bound.bound, contract)}`,
        `a bound says what a type argument may be, and ${bound.name} has the bound ${bound.bound}.`,
        isObjectType(arg) ? "pass the object itself, such as f(object) rather than f(&object), since a reference to an object does not satisfy its contract." : bound.contract === undefined ? `give "${bound.name}" a type argument that is ${describe(bound.bound)}, such as ${example(bound.bound)}.` : `give "${bound.name}" a struct-fn's type and declare type NAME satisfies ${bound.bound}; for it.`,
      );
    }
  }

  for (const [param, arg] of given) {
    if (arg.kind === TypeKind.Length && !bounds.some((bound) => bound.name === param && bound.bound === "USize")) {
      return problem(
        source,
        `the type argument for "${param}" in the call to "${echoInput(name)}" is the length ${typeName(arg)}, but "${param}" has no USize bound`,
        "a length is given only to a type parameter with the bound USize, since a type parameter with no bound takes a type.",
        `declare the type parameter with the bound USize, such as <${param} : USize>, or give it a type.`,
      );
    }
  }

  if (params.some((param) => hasOpenLength(param, given))) {
    return problem(
      source,
      `a length parameter of "${echoInput(name)}" has no length argument in the call`,
      "a length parameter, such as L in [T; L], stands for a length that the call gives, and this call gives none for it.",
      `give each length parameter a length, such as ${echoInput(name)}<I32, 3>(...), in the order the parameters are declared.`,
    );
  }

  return undefined;
}

/** Whether a struct or a type parameter meets a contract: it declares it, with the same type arguments. */
export function meets(contract: Contract, arg: TypeExpr): boolean {
  const same = (given: Contract, bindings: Bindings): boolean => given.id === contract.id && given.args.every((each, index) => {
    const wanted = contract.args[index];
    return wanted !== undefined && sameType(substitute(each, bindings), wanted);
  });
  if (arg.kind === TypeKind.Param) return arg.contract !== undefined && same(arg.contract, new Map());
  if (arg.kind !== TypeKind.Struct) return false;

  const bindings = bindTypes(arg.template?.params ?? [], arg.args);
  return arg.satisfied?.some((given) => same(given, bindings)) === true;
}

/** Whether a type argument meets the bound. */
function satisfies({ bound, contract }: TypeBound, arg: TypeExpr): boolean {
  if (contract !== undefined) return meets(contract, arg);
  // A parameter of the calling fn passes on its own bound, so the bound must be the same.
  if (arg.kind === TypeKind.Param) return arg.bound === bound || (bound === COPY_BOUND && isCopyBound(arg.bound));
  if (bound === "Int") return arg.kind === TypeKind.Sized;
  if (bound === COPY_BOUND) return arg.kind === TypeKind.Sized || arg.kind === TypeKind.Bool || arg.kind === TypeKind.Char || arg.kind === TypeKind.Ref || (arg.kind === TypeKind.Struct && arg.copy === true);

  return arg.kind === TypeKind.Length && arg.length <= MAX_LENGTH;
}

function describe(bound: string, contract?: Contract): string {
  if (contract !== undefined) return `a type that satisfies ${contract.name}${contract.args.length === 0 ? "" : `<${contract.args.map(typeName).join(", ")}>`}`;
  if (bound === COPY_BOUND) return "a copy type, such as a number, a boolean, a reference, or a copy struct";

  return bound === "Int" ? "a sized integer type" : "a length within USize";
}

function example(bound: string): string {
  if (bound === COPY_BOUND) return "I32";

  return bound === "Int" ? "I32" : "3";
}

/** Whether a type has a length parameter that the call's type arguments give no length for. */
function hasOpenLength(type: TypeExpr, given: Bindings): boolean {
  if (type.kind === TypeKind.Array) return (type.lengthParam !== undefined && !given.has(type.lengthParam)) || hasOpenLength(type.element, given);
  if (type.kind === TypeKind.Ref) return hasOpenLength(type.referent, given);

  return false;
}

function problem(source: string, cause: string, why: string, fix: string): InterpretTuffError {
  return interpretError(InterpretTuffReason.TypeMismatch, FILES.check, echoInput(source), cause, why, fix);
}

/** The first parameter of a fn with the type arguments of a call in place of its type parameters. */
export function firstParam(typeParams: readonly string[], params: readonly TypeExpr[], typeArgs: readonly TypeExpr[]): TypeExpr | undefined {
  const first = params[0];
  const bindings: Bindings = bindTypes(typeParams, typeArgs);
  return first === undefined ? undefined : substitute(first, bindings);
}

/** The type parameters, bounds and parameters of a fn, which a receiver mismatch needs to report. */
export interface GenericFn {
  readonly typeParams: readonly string[];
  readonly typeBounds?: readonly TypeBound[];
  readonly params: readonly TypeExpr[];
}

/**
 * The error for a receiver that the method call does not match. A bound problem in the type arguments comes first,
 * and the receiver's type is then given with those type arguments, such as &array of I32 for computeSum<I32, 3>().
 */
export function receiverProblem(source: string, call: CallExpr, fn: GenericFn, held: Kind, wanted: TypeExpr): InterpretTuffError {
  const bound = fn.typeBounds === undefined ? undefined : boundProblem(source, call.name, fn.typeBounds, fn.typeParams, typeArgsOf(call), fn.params);
  if (bound !== undefined) return bound;

  const given = bindTypes(fn.typeParams, typeArgsOf(call));
  const takes = substitute(wanted, given);
  const lengths = argumentLengthMismatch(source, `"${call.receiver ?? ""}" for "${call.name}"`, kindOfType(takes), held, "the receiver");
  if (lengths !== undefined) return lengths;

  return receiverMismatch(source, call.receiver ?? "", call.name, held, takes);
}
