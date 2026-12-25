// The move check's walks of let patterns, and of values that no name takes. A value taken apart or left over ends where it is, so the
// drops of its parts run there.
import { FILES, type InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { ok, type Result } from "../../diagnostics/result.ts";
import { ExprKind, type Expr, type LetPatternStatement } from "../../syntax/base/ast.ts";
import { isPlace } from "../../syntax/base/access.ts";
import { borrowedSubject, boundNames } from "../control/patterns.ts";
import { movesOnRead } from "../types/base/kinds.ts";
import { asViews, declare, type Flow } from "./state/flow.ts";
import { loansOfKind } from "./state/loans.ts";
import { endValues, ownFamilies, reachableFamilies, restFamilies, takeParts } from "./drops/drop-effects.ts";
import { walkRef } from "./walk-borrows.ts";
import { walkBorrowed } from "./walk-branches.ts";
import type { LoopWalk } from "./walk-loops.ts";

/** Walks an expression whose value is not used. A value that no place holds is taken by the statement, and ends with it. */
export function walkDiscarded(walk: LoopWalk, source: string, expr: Expr, flow: Flow): Result<Flow, InterpretTuffError> {
  if (isPlace(expr)) return walk.expr(source, expr, flow, false);

  const value = walk.expr(source, expr, flow, true);
  return value.andThen((valueValue) => endValues(source, valueValue, reachableFamilies(walk.kindOf(source, expr, valueValue))));
}

/**
 * The subject of a let of a pattern. A module is never moved: a borrowing or &mut pattern borrows it, with a writable loan for &mut,
 * and a by-name pattern only reads the fields it copies and the methods it binds, so it borrows it too. Other values are moved.
 */
function walkPatternSubject(walk: LoopWalk, source: string, stmt: LetPatternStatement, flow: Flow): Result<Flow, InterpretTuffError> {
  if (stmt.pattern.writable === true && stmt.value.kind === ExprKind.Identifier) {
    return walkRef(source, { ...borrowedSubject(stmt.value.name), writable: true }, flow, walk.expr);
  }
  if (stmt.pattern.borrowed === true || stmt.pattern.module === true) return walkBorrowed(walk, source, stmt.value, flow);

  return walk.expr(source, stmt.value, flow, stmt.test !== true);
}

/** A let of a pattern moves its value whole, except a pattern test's let, which only reads it, and a module, which is never moved. Then it binds each name. */
export function walkLetPattern(walk: LoopWalk, source: string, stmt: LetPatternStatement, flow: Flow): Result<Flow, InterpretTuffError> {
  const value = walkPatternSubject(walk, source, stmt, flow);
  return value.andThen((valueValue) => {
    // A pattern test only reads its subject, and a module keeps its fields, so their names are views.
    const views = stmt.test === true || stmt.pattern.module === true;
    return boundNames(FILES.check, source, stmt.pattern, walk.kindOf(source, stmt.value, flow), stmt.lenient === true).andThen((bound) => {
      const moves = stmt.pattern.borrowed !== true && stmt.pattern.module !== true && stmt.test !== true && bound.some((name) => movesOnRead(name.kind));
      const taken = moves ? takeParts(source, valueValue, ownFamilies(walk.kindOf(source, stmt.value, flow))) : ok(valueValue);
      return taken.andThen((takenValue) => {
        // What no name takes ends here.
        const subject = walk.kindOf(source, stmt.value, flow);
        const takes = !views && stmt.pattern.borrowed !== true;
        return (takes ? endValues(source, takenValue, restFamilies(subject, stmt.pattern)) : taken).andThen((rest) => {
          const declared = bound.reduce((next, name) => declare(next, name.name, name.kind, loansOfKind(name.kind, valueValue.result)), rest);
          return ok(views ? asViews(declared, bound.map((name) => name.name)) : declared);
        });
      });
    });
  });
}
