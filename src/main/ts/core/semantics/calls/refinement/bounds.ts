// The static proofs that an arithmetic operation on sized integers stays within the range of their type: + - * always, and / only
// for the one quotient that is out of range, MIN / -1. What is known of the operands, which literals, refinements and initializers
// give, may prove each side. For + and -, a condition such as a <= T::MAX - b or a <= T::MAX + b may prove a side too. Arithmetic
// is checked, so a condition that was evaluated is true of the numbers.
import { SAFE, type Range } from "../../types/base/plain.ts";
import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { err, type Result } from "../../../diagnostics/result.ts";
import { ExprKind, type BinaryExpr } from "../../../syntax/base/ast.ts";
import { Operator } from "../../../syntax/base/tokenize.ts";
import { refinedKey } from "../signature/name-keys.ts";
import { isNameFacts, type InferKind, type NameKinds } from "../signature/signature.ts";
import { RANGES, suffixOf, ValueKind, type Kind } from "../../types/base/kinds.ts";
import { isQuery } from "../../state/query.ts";
import { operandKind } from "./facts.ts";
import { divisorKind } from "./divisor.ts";
import { combined, plainSpan, rangeOf } from "./range.ts";

/** A fact a condition may tell about two names: the field of NameFacts that records it. The sum of the names, or their difference. */
enum Side {
  AtMost = "atMost",
  AtLeast = "atLeast",
  DiffAtMost = "minusAtMost",
  DiffAtLeast = "minusAtLeast",
}

/** The operators with a proof, and the words that name each in the error. */
const PROVEN: ReadonlyMap<Operator, string> = new Map([
  [Operator.Plus, "addition"],
  [Operator.Minus, "subtraction"],
  [Operator.Times, "multiplication"],
  [Operator.Divide, "division"],
]);

/** Which sides of the range a condition has told that the operands keep. */
interface Sides {
  readonly upper: boolean;
  readonly lower: boolean;
}

/** Whether a condition has told that the two operands keep a side of the range, for the operator. */
function relatedSides(expr: BinaryExpr, kinds: NameKinds): Sides {
  const { left, right, op } = expr;
  const none: Sides = { upper: false, lower: false };
  if (left.kind !== ExprKind.Identifier || right.kind !== ExprKind.Identifier) return none;
  if (op !== Operator.Plus && op !== Operator.Minus) return none;

  const [upper, lower] = op === Operator.Plus ? [Side.AtMost, Side.AtLeast] : [Side.DiffAtMost, Side.DiffAtLeast];
  const holds = (side: Side, name: string, other: string): boolean => {
    const entry = kinds.get(refinedKey(name));

    return isNameFacts(entry) && entry[side]?.includes(other) === true;
  };
  // A sum does not depend on the order of its names, but a difference does.
  const sides = (side: Side): boolean => holds(side, left.name, right.name) || (op === Operator.Plus && holds(side, right.name, left.name));

  return { upper: sides(upper), lower: sides(lower) };
}

/** The text of the guard that proves an operation, which names the operands a and b. */
function guardFor(op: Operator, type: string, signed: boolean): string {
  if (op === Operator.Times) return `a literal or a name bounded on both sides, such as if (a >= 0${type} && a < 10${type} && b >= 0${type} && b < 10${type}) { a * b }`;
  if (op === Operator.Divide) return `if (a > ${type}::MIN) { a / b }, or a divisor that is a literal other than -1, or a name known to be positive`;
  if (op === Operator.Minus) return `if (b <= 0${type} && a <= ${type}::MAX + b) { a - b }, or if (b >= 0${type} && a >= ${type}::MIN + b) { a - b }`;
  if (!signed) return `if (a <= ${type}::MAX - b) { a + b }`;

  return `if (b >= 0${type} && a <= ${type}::MAX - b) { a + b }, or if (b <= 0${type} && a >= ${type}::MIN - b) { a + b }`;
}

/** The error for an operation not proven to stay within its type. */
function unprovenError(source: string, op: Operator, kind: ValueKind, bound: string, signed: boolean): InterpretTuffError {
  const type = suffixOf(kind);
  const name = PROVEN.get(op) ?? "operation";

  return interpretError(
    InterpretTuffReason.Overflow,
    FILES.check,
    echoInput(source),
    `a ${type} ${name} is not proven to stay within ${bound} before the run`,
    `a ${name} may leave the range of its type, so the checker must see that both operands keep the result inside it.`,
    `write it inside a condition on names that are not mut, such as ${guardFor(op, type, signed)}.`,
  );
}

/** The proof of a division: the quotient leaves the range only for MIN / -1 in a signed type. */
function divideProblem(source: string, expr: BinaryExpr, kind: ValueKind, whole: Range, kinds: NameKinds): InterpretTuffError | undefined {
  if (whole.lo === 0n) return undefined;

  const a = rangeOf(expr.left, kinds, whole);
  const b = rangeOf(expr.right, kinds, whole);
  if (a.lo > whole.lo || b.lo > -1n || b.hi < -1n) return undefined;

  return unprovenError(source, Operator.Divide, kind, `${suffixOf(kind)}::MIN / -1`, true);
}

/** The error for plain arithmetic whose every result is outside the safe integer range. One that may be inside it is checked by the run. */
function outOfSafeRange(source: string, expr: BinaryExpr): InterpretTuffError | undefined {
  const span = PROVEN.has(expr.op) ? plainSpan(expr) : undefined;
  if (span === undefined || (span.lo <= SAFE.hi && span.hi >= SAFE.lo)) return undefined;

  return interpretError(
    InterpretTuffReason.TooLarge,
    FILES.check,
    echoInput(source),
    `a plain ${PROVEN.get(expr.op) ?? "operation"} gives a result outside the safe integer range of ±${Number.MAX_SAFE_INTEGER}`,
    "a plain number is computed exactly only within the safe integer range, and the checker sees that this result is outside it.",
    "keep every intermediate result within the range, or give a large number a sized suffix, such as USize.",
  );
}

/** The error for an operation that is not proven to stay within its type. A query of kinds gives no error, since the check has already decided. */
function arithmeticProblem(source: string, expr: BinaryExpr, left: Kind | undefined, right: Kind | undefined, kinds: NameKinds): InterpretTuffError | undefined {
  if (!isQuery() && left === ValueKind.Number && right === ValueKind.Number) return outOfSafeRange(source, expr);

  const kind = operandKind(left, right);
  const bounds = kind === undefined ? undefined : RANGES.get(kind);
  if (isQuery() || kind === undefined || bounds === undefined || !PROVEN.has(expr.op)) return undefined;

  const whole = { lo: bounds[0], hi: bounds[1] };
  if (expr.op === Operator.Divide) return divideProblem(source, expr, kind, whole, kinds);

  const a = rangeOf(expr.left, kinds, whole);
  const b = rangeOf(expr.right, kinds, whole);
  const span = combined(expr.op, a, b) ?? whole;
  const fact = relatedSides(expr, kinds);
  const under = span.hi <= whole.hi || fact.upper;
  const over = span.lo >= whole.lo || fact.lower;
  if (under && over) return undefined;

  const type = suffixOf(kind);
  const bound = under ? `${type}::MIN` : over ? `${type}::MAX` : `${type}::MIN and ${type}::MAX`;
  return unprovenError(source, expr.op, kind, bound, whole.lo !== 0n);
}

/** The kind of the right operand of a binary operator, after the proofs that / and the arithmetic operators need. */
export function provenRightKind(source: string, expr: BinaryExpr, left: Kind | undefined, kinds: NameKinds, inferKind: InferKind): Result<Kind | undefined, InterpretTuffError> {
  const right = divisorKind(source, expr, kinds, inferKind);
  return right.andThen((rightValue) => {
    const unproven = arithmeticProblem(source, expr, left, rightValue, kinds);
    return unproven === undefined ? right : err(unproven);
  });
}
