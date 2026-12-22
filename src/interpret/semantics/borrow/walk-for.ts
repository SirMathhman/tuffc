import type { InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import type { Result } from "../../../diagnostics/result.ts";
import { ExprKind, type Expr, type ForStatement, type Statement } from "../../syntax/ast.ts";
import { isArrayKind, type Kind } from "../types/kinds.ts";
import { EventKind } from "./borrow-conflicts.ts";
import { NO_LOANS } from "./loans.ts";
import { declare, leave, merge, settled, withEvent, withResult, type Flow } from "./flow.ts";
import { walkRef, type Walk } from "./walk-borrows.ts";

/** The walks of the move check that a for loop uses. They are passed in, so this module does not import the move check. */
export interface ForWalk {
  readonly expr: Walk;
  readonly statements: (source: string, statements: readonly Statement[], flow: Flow) => Result<Flow, InterpretTuffError>;
  readonly close: (source: string, outer: Flow, inner: Flow) => Result<Flow, InterpretTuffError>;
  readonly kindOf: (source: string, expr: Expr, flow: Flow) => Kind | undefined;
}

/** The name the loop's own holder has. It has a space, so no name in the source can clash with it. */
const LOOP = "the loop";

/**
 * Walks a for loop. The array is borrowed for the whole loop: each run of the body ends with a use of the loop's
 * holder, which borrows the array, so a write or move of the array in the body is a conflict. The body runs once
 * per element, so it is walked again until the names declared before the loop stop changing, as a while loop is.
 */
export function walkFor(source: string, stmt: ForStatement, flow: Flow, walk: ForWalk): Result<Flow, InterpretTuffError> {
  const iterable = stmt.iterable.kind === ExprKind.Identifier
    ? walkRef(source, { kind: ExprKind.Ref, name: stmt.iterable.name, indexes: [], writable: false }, flow, walk.expr)
    : walk.expr(source, stmt.iterable, flow, false);
  if (!iterable.ok) return iterable;

  const holder = iterable.value.next;
  const borrowing = declare(iterable.value, LOOP, undefined, iterable.value.result);

  const arrayKind = walk.kindOf(source, stmt.iterable, flow);
  const elementKind = arrayKind !== undefined && isArrayKind(arrayKind) ? arrayKind.element : undefined;

  const run = (entry: Flow): Result<Flow, InterpretTuffError> => {
    const bound = declare(entry, stmt.name, elementKind, NO_LOANS);
    const inner = walk.statements(source, stmt.body, bound);
    if (!inner.ok) return inner;

    const used = withEvent(withResult(inner.value, NO_LOANS), { kind: EventKind.Use, id: holder });
    return walk.close(source, entry, used);
  };

  const first = run(borrowing);
  if (!first.ok) return first;

  let entry = merge(borrowing, borrowing, first.value);
  while (true) {
    const again = run(entry);
    if (!again.ok) return again;

    const next = merge(entry, entry, leave(entry, again.value));
    if (settled(entry, next, borrowing.next)) return walk.close(source, flow, withResult(next, NO_LOANS));

    entry = next;
  }
}
