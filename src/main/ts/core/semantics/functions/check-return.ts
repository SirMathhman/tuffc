// The checker's pass over return statements. A fn body that may return gathers its returns: a declared result checks each return
// against it, and an inferred result is the join of its final value and what each return gives, as a block's is for its yields.
import { intoProblem } from "../types/type-test.ts";
import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { ExprKind, StatementKind, type Expr, type ReturnStatement } from "../../syntax/base/ast.ts";
import { joinKinds, typeMismatch } from "../arrays/kind-lengths.ts";
import type { InferKind, NameKind, NameKinds } from "../calls/signature/signature.ts";
import { LOOP_KEY } from "../calls/signature/name-keys.ts";
import { isQuery } from "../state/query.ts";
import { aKind, compatibleKinds, joinKind, structUnion, type Kind } from "../types/base/kinds.ts";

/** One return: its value, and the kind of that value, undefined when it is not known before running. */
export interface Returned {
  readonly expr: Expr;
  readonly kind: Kind | undefined;
}

/** Gives the sized type of a plain number expression that a result kind gives, as recordSized in matching/joined.ts does. */
export type SizeRecorder = (expr: Expr, joined: Kind | undefined, branches: readonly Expr[], source: string) => InterpretTuffError | undefined;

/** The returns of one fn body, and whether a return may leave it: a closure and a fn that ends in this may not. */
interface ReturnFrame {
  readonly allowed: boolean;
  readonly returns: Returned[];
}

/** The fn bodies being checked, innermost last. */
const frames: ReturnFrame[] = [];

/** The names a loop body is checked with, which mark it as one a break may leave. */
export function inLoop(kinds: NameKinds): Map<string, NameKind> {
  return new Map(kinds).set(LOOP_KEY, undefined);
}

/** The names that what is no part of the body of the loops around it is checked with: a fn body, or a loop's condition or iterable. */
export function outsideLoop(kinds: NameKinds): Map<string, NameKind> {
  const outside = new Map(kinds);
  outside.delete(LOOP_KEY);

  return outside;
}

/** Checks a break or a continue: the body of a loop must hold it. */
export function checkLoopExit(source: string, word: StatementKind.Break | StatementKind.Continue, kinds: NameKinds): Result<NameKinds, InterpretTuffError> {
  // A query repeats a check that passed, with names that carry no marks, so it accepts what the check accepted.
  if (isQuery() || kinds.has(LOOP_KEY)) return ok(kinds);

  return err(
    interpretError(
      InterpretTuffReason.MalformedExpression,
      FILES.check,
      echoInput(source),
      `"${word}" is not inside the body of a loop`,
      `a ${word} acts on the loop whose body holds it. The condition or iterable of a loop is not its body, and the body of a fn or closure is apart from the loops around it.`,
      `move the ${word} into the body of a while or for loop, such as for (x in [1]) { ${word}; }, or remove it.`,
    ),
  );
}

/** What a fn body gives its check: the value of the check, and the returns it holds. */
export interface InFn<T> {
  readonly value: T;
  readonly returns: readonly Returned[];
}

/** Checks a body in a frame of its own, and gives the returns that leave it. */
export function inFnBody<T>(allowed: boolean, run: () => T): InFn<T> {
  const frame: ReturnFrame = { allowed, returns: [] };
  frames.push(frame);
  try {
    return { value: run(), returns: frame.returns };
  } finally {
    frames.pop();
  }
}

/** Checks a return: its value is checked, and it is added to the fn body that it leaves. */
export function checkReturn(source: string, stmt: ReturnStatement, kinds: NameKinds, inferKind: InferKind): Result<NameKinds, InterpretTuffError> {
  const value = inferKind(source, stmt.value, kinds);
  return value.andThen((valueValue) => {
    if (isQuery()) return ok(kinds);

    const frame = frames[frames.length - 1];
    if (frame === undefined || !frame.allowed) {
      const cause = frame === undefined ? `"return" is not inside a function body` : `"return" is inside a closure or a function that ends in this`;
      return err(
        interpretError(
          InterpretTuffReason.MalformedExpression,
          FILES.check,
          echoInput(source),
          cause,
          "a return leaves the function whose body holds it, and only a named function with a body of values or statements has one that it can leave.",
          "move the return into a named function, such as fn get() => { if (true) return 1; 0 }, or give the closure a value instead.",
        ),
      );
    }

    frame.returns.push({ expr: stmt.value, kind: valueValue });
    return ok(kinds);
  });
}

/** Each return of a declared result must have that type, and a plain number takes the sized type it gives. */
export function checkReturnsDeclared(source: string, returns: readonly Returned[], wanted: Kind, record: SizeRecorder): Result<undefined, InterpretTuffError> {
  for (const item of returns) {
    const taken = intoProblem(source, item.expr, wanted, item.kind, compatibleKinds, () =>
      item.kind === undefined
        ? undefined
        : typeMismatch(
          source,
          `a return gives ${aKind(item.kind)}, but the return type is ${aKind(wanted)}`,
          "a return leaves the function with its value, so the value must have the return type the function declares.",
          `make the returned value ${aKind(wanted)}, or change the return type.`,
        ),
    );
    const problem = taken ?? record(item.expr, wanted, [item.expr], source);
    if (problem !== undefined) return err(problem);
  }

  return ok(undefined);
}

/**
 * The kind of a fn body with no declared result: the join of its final value and each return, which must have one type, as the
 * branches of an if do. A plain number takes the sized type that the others give.
 */
export function joinReturns(source: string, body: Expr, bodyKind: Kind | undefined, returns: readonly Returned[], record: SizeRecorder): Result<Kind | undefined, InterpretTuffError> {
  if (returns.length === 0) return ok(bodyKind);

  let joined: Kind | undefined;
  for (const kind of [...returns.map((item) => item.kind), bodyKind]) {
    if (joined !== undefined && kind !== undefined && (joinKind(joined, kind) ?? structUnion(joined, kind)) === undefined) {
      return err(
        typeMismatch(
          source,
          `the returns and the final value of a function must have the same type, but one is ${aKind(joined)} and another is ${aKind(kind)}`,
          "a function gives one type, so every return and its final value must have one type.",
          "give each return and the final value the same type, such as return 1; and then 2.",
        ),
      );
    }

    joined = joinKinds(joined, kind);
  }

  for (const item of returns) {
    const problem = record(item.expr, joined, [item.expr], source);
    if (problem !== undefined) return err(problem);
  }

  const problem = body.kind === ExprKind.Block ? record(body, joined, [body.result], source) : record(body, joined, [body], source);
  return problem === undefined ? ok(joined) : err(problem);
}
