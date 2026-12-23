import { plainRange, soleMember } from "./base/plain.ts";
import type { ArrayType } from "../../syntax/base/ast.ts";
import type { ArrayKind } from "./base/kinds.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../diagnostics/diagnostic.ts";
import { ExprKind, TypeKind, type Expr, type TypeExpr, type UnionType } from "../../syntax/base/ast.ts";
import { resolveStruct } from "./this-result.ts";
import { containsParam, sameStruct } from "../../syntax/types/same-type.ts";
import { typeName } from "../../syntax/types/type-name.ts";
import { sameChain, storedChain } from "../../syntax/types/owned-chain.ts";
import { acceptsKind, aKind, isFnKind, isUnionKind, kindName, isArrayKind, isRefKind, isScalarKind, isStructKind, literalKind, inRange, ValueKind, type Kind } from "./base/kinds.ts";
import { LET_HOLDER, refinementHolds, runtimeRefinement, type Holder } from "./refinement/refinement.ts";
import { fitKind, isElements, isFnValue, isRefValue, isTyped, type MutableCell, type Value } from "./base/operate.ts";

/**
 * Whether a value has the type named after "is". A suffixed value has only its own sized
 * type. A plain number has a sized type whose range holds it. A boolean has Bool. An array has
 * an array type of the same length whose elements each have the element type. A reference has a
 * reference type when what it points to has exactly the referent type, and a &mut reference also
 * has the & type. Anything else has no match.
 */
export function matchesType(value: Value, type: TypeExpr): boolean {
  // A union matches when exactly one member does: a plain number that fits two members has no one type.
  if (type.kind === TypeKind.Union) return membersHolding(value, type).length === 1;
  if (type.kind === TypeKind.Bool) return isTyped(value) && value.kind === ValueKind.Boolean;
  if (type.kind === TypeKind.Char) return isTyped(value) && value.kind === ValueKind.Char;
  if (type.kind === TypeKind.Void) return isTyped(value) && value.kind === ValueKind.Void;
  if (type.kind === TypeKind.Fn) return isFnValue(value) && acceptsKind(kindOfType(type), value.kind);
  if (type.kind === TypeKind.Sized) {
    if (!isTyped(value)) return false;

    const kind = literalKind(type.suffix);
    const fits = value.kind === kind || (value.kind === ValueKind.Number && inRange(kind, value.value));
    return fits && (type.refinement === undefined || refinementHolds(type.refinement, value.value));
  }
  if (type.kind === TypeKind.Struct) return isElements(value) && isStructKind(value.kind) && sameStruct(value.kind.struct, type);
  if (type.kind === TypeKind.Ref) {
    return isRefValue(value) && (!type.writable || value.kind.writable) && holdsType(value.target, type.referent, type.writable);
  }
  if (!isElements(value) || !isArrayKind(value.kind)) return false;

  // A type parameter is replaced by its argument before any check runs, so it matches no value.
  if (type.kind !== TypeKind.Array || (type.text === true) !== (value.kind.text === true)) return false;

  return (
    (type.slice === true || BigInt(value.elements.length) === type.length) &&
    value.elements.every((element) => matchesType(element, type.element))
  );
}

/**
 * Whether a cell that a reference points to has exactly the type: a plain number does not take a
 * sized type, since a write through the reference would change the cell. Behind a &mut, the
 * mutability of inner references must match too.
 */
function holdsType(cell: MutableCell, type: TypeExpr, invariant: boolean): boolean {
  // A contract object refers to a struct, which the checker has found to satisfy the contract.
  if (type.kind === TypeKind.Param && type.object === true) return isStructKind(cell.kind);
  // A reference's target is never a union: the parser reads a reference to one member only.
  if (type.kind === TypeKind.Union) return false;
  if (type.kind === TypeKind.Bool) return cell.kind === ValueKind.Boolean;
  if (type.kind === TypeKind.Char) return cell.kind === ValueKind.Char;
  if (type.kind === TypeKind.Void) return cell.kind === ValueKind.Void;
  if (type.kind === TypeKind.Sized) {
    const kind = literalKind(type.suffix);
    if (cell.kind === kind) return true;

    // Behind a shared reference a plain number fits the sized type when its value does, as it does by value.
    return !invariant && cell.kind === ValueKind.Number && "value" in cell && inRange(kind, cell.value);
  }
  if (type.kind === TypeKind.Struct) return "elements" in cell && isStructKind(cell.kind) && sameStruct(cell.kind.struct, type);
  if (type.kind === TypeKind.Ref) {
    if (!("target" in cell)) return false;

    const fits = invariant ? cell.kind.writable === type.writable : !type.writable || cell.kind.writable;
    // Only an array behind a shared reference takes plain numbers as sized, as it does by value.
    const arrayOfShared = !type.writable && type.referent.kind === TypeKind.Array;
    return fits && holdsType(cell.target, type.referent, invariant || type.writable || !arrayOfShared);
  }

  if (type.kind !== TypeKind.Array) return false;

  return (
    "elements" in cell &&
    isArrayKind(cell.kind) &&
    (type.text === true) === (cell.kind.text === true) &&
    (type.slice === true || BigInt(cell.elements.length) === type.length) &&
    cell.elements.every((element) => holdsType(element, type.element, invariant))
  );
}

/** The element and the text mark of the kind of an array type, which each kind of length adds to. */
function marked(type: ArrayType): ArrayKind {
  return { element: kindOfType(type.element), text: type.text };
}

/** The kind of a declared type. An array type keeps its length. */
export function kindOfType(type: TypeExpr): Kind {
  if (type.kind === TypeKind.Union) return { members: type.members.map(kindOfType) };
  if (type.kind === TypeKind.Bool) return ValueKind.Boolean;
  if (type.kind === TypeKind.Char) return ValueKind.Char;
  if (type.kind === TypeKind.Void) return ValueKind.Void;
  if (type.kind === TypeKind.Sized) return literalKind(type.suffix);
  if (type.kind === TypeKind.Fn) return { params: type.params.map(kindOfType), result: kindOfType(type.result), mode: type.mode };
  if (type.kind === TypeKind.Struct) return { struct: resolveStruct(type) };
  if (type.kind === TypeKind.Ref) return { referent: kindOfType(type.referent), writable: type.writable };

  // A type parameter is opaque while a generic body is checked. At run time, it is replaced first.
  if (type.kind === TypeKind.Param) return { param: type.name, bound: type.bound, contract: type.contract, object: type.object };
  // A length is an argument for a length parameter, never the type of a value. The checker rejects it where a type is needed.
  if (type.kind === TypeKind.Length) return ValueKind.Number;

  // A length parameter is not known until its type argument is given, so the kind names it instead of a length.
  if (type.slice === true) return { ...marked(type), slice: true };
  if (type.lengthParam !== undefined) return { ...marked(type), lengthParam: type.lengthParam, owned: type.owned };

  return { ...marked(type), length: Number(type.length), owned: type.owned };
}

/** The value with each number given the declared sized type. The caller has checked that it matches. */
function retag(value: Value, type: TypeExpr): Value {
  // A plain number takes the one member of the union that holds it.
  if (type.kind === TypeKind.Union) {
    const holding = membersHolding(value, type);
    const [only] = holding;
    return holding.length === 1 && only !== undefined ? retag(value, only) : value;
  }
  if (type.kind === TypeKind.Sized) {
    return isTyped(value) ? { kind: literalKind(type.suffix), value: value.value } : value;
  }
  // A &mut reference taken as & cannot be written through.
  if (type.kind === TypeKind.Ref) {
    // A reference declared to a slice has the slice's kind, whatever length the array it was given has.
    const sliced = type.referent.kind === TypeKind.Array && type.referent.slice === true && isRefValue(value) && isRefKind(value.kind)
      ? { ...marked(type.referent), slice: true }
      : undefined;
    return isRefValue(value) && isRefKind(value.kind)
      ? { kind: { referent: sliced ?? value.kind.referent, writable: type.writable }, target: value.target }
      : value;
  }
  // A struct's fields took their declared types when it was built, and a type parameter never gets here.
  if (type.kind === TypeKind.Struct && isElements(value) && isStructKind(value.kind)) {
    const chain = storedChain(type.owned, value.kind.struct.owned);
    return sameChain(chain, value.kind.struct.owned) ? value : { kind: { struct: { ...value.kind.struct, owned: chain } }, elements: value.elements };
  }
  if (type.kind !== TypeKind.Array || !isElements(value) || !isArrayKind(value.kind)) return value;

  const chain = storedChain(type.owned, value.kind.owned);
  // A value that is already this owned type keeps its kind, which may hold the drop it was given.
  if (chain !== undefined && sameChain(chain, value.kind.owned)) return value;

  return {
    kind: { ...marked(type), slice: type.slice, owned: chain },
    elements: value.elements.map((element) => retag(element, type.element)),
  };
}

/**
 * The value an annotated let stores. It must match the declared type, and a plain number
 * takes a sized type when its value fits. Otherwise the let is an error.
 */
export function annotate(source: string, written: TypeExpr, value: Value, holder: Holder = LET_HOLDER): Result<Value, InterpretTuffError> {
  const type = written.kind === TypeKind.Struct ? resolveStruct(written) : written;
  // The type tests answer false for a type parameter, so one that reaches here is reported, not matched.
  if (containsParam(type)) {
    return err(
      interpretError(
        InterpretTuffReason.MalformedExpression,
        FILES.evaluate,
        echoInput(source),
        `a type parameter reached a check, in the annotation of the let, which names the type ${typeName(type)}`,
        "every use of a generic struct or function replaces its parameters before a check, but a let inside a nested function's body names a parameter of an enclosing function, which that body cannot see.",
        "declare the let's type outside the nested function, or pass the value of that type as a parameter.",
      ),
    );
  }

  const broken = type.kind === TypeKind.Sized ? runtimeRefinement(source, type, value, holder) : undefined;
  if (broken !== undefined) return err(broken);
  if (matchesType(value, type)) return ok(retag(value, type));

  if (type.kind === TypeKind.Union) return err(unionMismatch(source, value, type));

  // An array of the right length reports its first element that does not fit.
  if (isElements(value) && isArrayKind(value.kind) && type.kind === TypeKind.Array && BigInt(value.elements.length) === type.length) {
    const failure = value.elements.map((element) => annotate(source, type.element, element)).find((part) => !part.ok);
    if (failure !== undefined) return failure;
  }

  if (isTyped(value) && value.kind === ValueKind.Number && type.kind === TypeKind.Sized) {
    return err(
      interpretError(
        InterpretTuffReason.Overflow,
        FILES.evaluate,
        echoInput(source),
        `${value.value} is outside the range of ${type.suffix}`,
        "a value must fit the range of its sized type, and this one is outside it.",
        `write a value that fits ${type.suffix}, or annotate the let with a type that holds it.`,
      ),
    );
  }

  return err(
    interpretError(
      InterpretTuffReason.TypeMismatch,
      FILES.evaluate,
      echoInput(source),
      `the value does not have the annotated type ${typeName(type)}`,
      "the annotated type is a promise about the value, and the value does not keep it.",
      `give the value the type ${typeName(type)}, or change the annotation to match the value.`,
    ),
  );
}

/**
 * Range-checks the plain number literals that can be the value of an annotated let, including
 * those in branches that do not run. Literals inside arithmetic are not checked here; the runtime
 * check covers them.
 */
/** The sized kind that a plain literal takes from the annotation it fits, so a large literal is the 64-bit value it names. */
const typedLiterals = new WeakMap<Expr, ValueKind>();

/** The sized kind that an annotation gave a plain literal, or undefined when no annotation did. */
export function typedLiteralKind(expr: Expr): ValueKind | undefined {
  return typedLiterals.get(expr);
}

export function checkLiteralFits(source: string, expr: Expr, type: TypeExpr): Result<undefined, InterpretTuffError> {
  // A plain number that is not a literal is checked by its range, as a whole.
  if (expr.kind !== ExprKind.Literal && type.kind === TypeKind.Union && plainRange(expr) !== undefined) {
    const problem = intoProblem(source, expr, kindOfType(type), undefined, () => true, () => undefined);
    return problem === undefined ? ok(undefined) : err(problem);
  }
  if (expr.kind === ExprKind.Literal) {
    // A plain number in a union must fit exactly one member, as checked when it is stored.
    if (expr.suffix === "" && type.kind === TypeKind.Union) {
      const plain: Value = { kind: ValueKind.Number, value: expr.value };
      if (!matchesType(plain, type)) return err(unionMismatch(source, plain, type));

      return ok(undefined);
    }
    if (expr.suffix !== "" || type.kind !== TypeKind.Sized) return ok(undefined);

    const kind = literalKind(type.suffix);
    const fit = fitKind(kind, expr.value, source);
    if (!fit.ok) return fit;

    typedLiterals.set(expr, kind);
    return ok(undefined);
  }
  if (expr.kind === ExprKind.Array && type.kind === TypeKind.Array) {
    for (const element of expr.elements) {
      const checked = checkLiteralFits(source, element, type.element);
      if (!checked.ok) return checked;
    }

    return ok(undefined);
  }
  if (expr.kind === ExprKind.If) {
    const then = checkLiteralFits(source, expr.thenBranch, type);
    if (!then.ok) return then;

    return checkLiteralFits(source, expr.elseBranch, type);
  }
  if (expr.kind === ExprKind.Block) return checkLiteralFits(source, expr.result, type);
  if (expr.kind === ExprKind.Match) {
    for (const arm of expr.arms) {
      const checked = checkLiteralFits(source, arm.value, type);
      if (!checked.ok) return checked;
    }

    return ok(undefined);
  }

  return ok(undefined);
}

/** The members of a union that the value has. A union matches only when exactly one of them does. */
function membersHolding(value: Value, type: UnionType): readonly TypeExpr[] {
  return type.members.filter((member) => matchesType(value, member));
}

/** The error for a value that a union cannot take: it has no member, or a plain number fits more than one. */
function unionMismatch(source: string, value: Value, type: UnionType): InterpretTuffError {
  const holding = membersHolding(value, type);
  if (isTyped(value) && value.kind === ValueKind.Number && holding.length > 1) {
    return interpretError(
      InterpretTuffReason.TypeMismatch,
      FILES.evaluate,
      echoInput(source),
      `the plain number ${value.value} fits ${holding.length} members of ${typeName(type)}, so it has no single type`,
      "a plain number takes a member of a union only when exactly one member holds it.",
      `write the number with the suffix of its member, such as ${value.value}${typeName(holding[0] ?? type)}.`,
    );
  }

  return interpretError(
    InterpretTuffReason.TypeMismatch,
    FILES.evaluate,
    echoInput(source),
    `the value does not have any member of the union ${typeName(type)}`,
    "a union holds only values of its members, and the value is none of them.",
    `give the value one of the members of ${typeName(type)}, or change the annotation.`,
  );
}

/**
 * The error for a value that goes to a place of the wanted kind: the mismatch of the place, when the kinds do not fit, and else the
 * error for a plain number that no single member of a union takes. Every place that takes a value calls this.
 */
export function intoProblem(source: string, expr: Expr | undefined, wanted: Kind | undefined, given: Kind | undefined, fits: (wanted: Kind, given: Kind) => boolean, mismatch: () => InterpretTuffError | undefined): InterpretTuffError | undefined {
  if (wanted === undefined) return undefined;

  const problem = given === undefined || fits(wanted, given) ? undefined : mismatch();
  return problem ?? (expr === undefined ? undefined : memberProblem(source, expr, wanted, given));
}

/**
 * The error for a plain number that goes to a union with no single member that takes it, such as a number of unknown value going to
 * U8 | U16. The compiled code picks no member at run time. An array literal is checked element by element. Any other array or fn
 * that holds plain numbers where a union is wanted is refused, since the compiled code cannot wrap them.
 */
function memberProblem(source: string, expr: Expr, wanted: Kind, given: Kind | undefined): InterpretTuffError | undefined {
  if (expr.kind === ExprKind.Array && expr.repeat === undefined && isArrayKind(wanted)) {
    const element = given !== undefined && isArrayKind(given) ? given.element : undefined;
    return expr.elements.map((part) => memberProblem(source, part, wanted.element, element)).find((problem) => problem !== undefined);
  }
  if (!isUnionKind(wanted)) return given !== undefined && holdsUnwrapped(wanted, given) ? unwrappedError(source, wanted) : undefined;

  const range = plainRange(expr);
  if (range === undefined || soleMember(range, wanted.members) !== undefined) return undefined;

  const holding = wanted.members.filter((member) => soleMember(range, [member]) !== undefined).length;
  const cause = range.lo === range.hi
    ? `the plain number ${range.lo} fits ${holding} members of ${kindName(wanted)}, so it has no single type`
    : `a plain number between ${range.lo} and ${range.hi} goes to ${aKind(wanted)}, and no single member is known to take it`;
  return interpretError(
    InterpretTuffReason.TypeMismatch,
    FILES.check,
    echoInput(source),
    cause,
    "a plain number takes a member of a union only when the checker sees that exactly one member holds it.",
    "write the number with the suffix of its member, such as 1U8, or keep it in a let without mut whose value the checker sees.",
  );
}

/** Whether a kind has a plain number inside an array, reference or fn result where the wanted kind has a union. */
function holdsUnwrapped(wanted: Kind, given: Kind): boolean {
  if (isUnionKind(wanted)) return given === ValueKind.Number;
  if (isArrayKind(wanted) && isArrayKind(given)) return holdsUnwrapped(wanted.element, given.element);
  if (isRefKind(wanted) && isRefKind(given)) return wanted.referent !== undefined && given.referent !== undefined && holdsUnwrapped(wanted.referent, given.referent);

  return isFnKind(wanted) && isFnKind(given) && wanted.result !== undefined && given.result !== undefined && holdsUnwrapped(wanted.result, given.result);
}

function unwrappedError(source: string, wanted: Kind): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.TypeMismatch,
    FILES.check,
    echoInput(source),
    `a value that holds plain numbers goes to ${aKind(wanted)}, which holds them as members of a union`,
    "a plain number takes a member of a union where it is written, and the numbers inside this value are already plain.",
    "write the array literal where the union is wanted, or give each number the suffix of its member, such as 1U8.",
  );
}
