// The move check's walk of a closure: what it borrows from around it, what a returned one owns, and what its body does.
import { FILES, InterpretTuffReason, interpretError, type InterpretTuffError, echoInput } from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { ExprKind, type Expr, type LambdaExpr } from "../../syntax/base/ast.ts";
import { lambdaParams } from "../calls/lambda-params.ts";
import { signatureKey } from "../calls/signature/signature.ts";
import { captures } from "../functions/fn-mode.ts";
import { isReturned, markReturned } from "../functions/returned-closures.ts";
import { writesThrough } from "../state/writes.ts";
import { kindOfType } from "../types/type-test.ts";
import { endValue, reachableFamilies, takenWithDrop, takenFamilies, takesOutside } from "./drops/drop-effects.ts";
import { holdKind } from "./held-params.ts";
import { calledMethod, moduleEntry, modulesOf } from "./methods/method-loans.ts";
import { visitExpr } from "../../syntax/base/visit.ts";
import { EventKind } from "./state/borrow-conflicts.ts";
import { type Entry, type Flow, accessAt, asViews, declare, withEffects, withEvent, withResult, FN_VALUE, takenBefore } from "./state/flow.ts";
import { NO_LOANS, unionLoans, type Loans } from "./state/loans.ts";
import { walkBody, type Walk } from "./state/walk-yield.ts";
import { eachResult, whenResult } from "../../diagnostics/result-loops.ts";

/** The walks of the move check that a closure uses. They are passed in, so this module does not import the move check. */
export interface LambdaWalks {
  readonly walk: Walk;
  readonly walkFnName: (source: string, name: string, flow: Flow) => Result<Flow, InterpretTuffError>;
  readonly accessProblem: (source: string, name: string, entry: Entry, flow: Flow) => InterpretTuffError | undefined;
}

/**
 * Walks a closure where it is written. Each name it sees from outside is accessed now, as a reference to it would be, and
 * the closure keeps a loan on each one until its last use. A name that was moved is an error here.
 */
export function walkLambda(source: string, expr: LambdaExpr, flow: Flow, parts: LambdaWalks): Result<Flow, InterpretTuffError> {
  const writes = writesThrough(expr.body, (callee) => flow.scope.get(signatureKey(callee))?.signature?.assigns);
  let current = flow;
  const loans: Loans[] = [];
  // A returned closure takes the names of the body it is returned from. They move into it once its body is walked.
  const taken: string[] = [];
  for (const [name, writable] of withModules(captures(expr.params.map((param) => param.name), expr.body, writes), expr.body, flow)) {
    const entry = current.scope.get(name);
    if (entry === undefined) {
      // A returned closure that calls a local declared fn carries out what that fn borrows, as the fn used as a value would.
      const declared = current.scope.get(signatureKey(name));
      const failed = whenResult(isReturned(expr) && declared !== undefined && declared.id >= (flow.fnStart ?? 0), () => {
        return parts.walkFnName(source, name, current).andThen((named) => {
          current = named;
          loans.push(current.result);
          return ok(undefined);
        });
      }).match(() => undefined, (error) => error);
      if (failed !== undefined) return err(failed);

      continue;
    }

    const problem = parts.accessProblem(source, name, entry, current);
    if (problem !== undefined) return err(problem);

    if (isReturned(expr) && entry.id >= (flow.fnStart ?? 0)) {
      if (takenWithDrop(flow, [{ id: entry.id, surely: true }]) !== undefined) return err(heldDrop(source, name));

      taken.push(name);
      continue;
    }

    current = withEvent(current, { kind: EventKind.Use, id: entry.id });
    current = withEvent(current, accessAt(current, name, entry.id, writable, false, false));
    loans.push(new Map([[entry.id, writable]]));
  }

  return walkClosureBody(source, expr, current, parts.walk).andThen((checked) => {
    current = checked;
    return eachResult(taken, (name) => {
      return parts.walk(source, { kind: ExprKind.Identifier, name, alias: false }, current, true).andThen((moved) => {
        current = holdKind(moved, current.scope.get(name)?.kind);
        loans.push(moved.result);
        return ok(undefined);
      });
    }).andThen(() => {
      // A parameter that takes a struct by value drops it in each call, so the closure does what that drop does.
      return eachResult((lambdaParams(expr) ?? []).flatMap((param) => reachableFamilies(kindOfType(param.type))), (family) => {
        return endValue(source, current, family).andThen((dropped) => {
          current = dropped;
          loans.push(current.result);
          return ok(undefined);
        });
      }).map(() => withResult(current, unionLoans(loans)));
    });
  });
}

/** The names a closure captures, with each module that a method it calls reaches, which it then holds too. */
function withModules(captured: ReadonlyMap<string, boolean>, body: Expr, flow: Flow): ReadonlyMap<string, boolean> {
  const all = new Map(captured);
  visitExpr(body, {
    expr: (node) => {
      if (node.kind !== ExprKind.Call || node.receiver === undefined) return;

      const called = calledMethod(node, flow);
      for (const touch of called === undefined ? [] : modulesOf(called.method)) {
        const name = moduleEntry(flow, touch.id)?.[0];
        if (name !== undefined) all.set(name, touch.write || all.get(name) === true);
      }
    },
  });

  return all;
}

/**
 * Walks the body of a closure, which may run any number of times. What it sees from outside is a view, so it cannot move a
 * value with a drop. What it does to values is kept for the calls of function values, since a drop may be declared later.
 */
function walkClosureBody(source: string, expr: LambdaExpr, flow: Flow, walk: Walk): Result<Flow, InterpretTuffError> {
  const mark = flow.next;
  markReturned(expr.body);
  let inside = asViews(flow, [...flow.scope.keys()]);
  for (const param of lambdaParams(expr) ?? []) inside = declare(inside, param.name, kindOfType(param.type), NO_LOANS);

  return walkBody(source, expr.body, { ...inside, fnStart: mark }, walk).andThen((body) => {
    const families = (kind: EventKind): readonly string[] =>
      body.events.slice(flow.events.length).flatMap((event) => (event.kind === kind && "family" in event ? [event.family] : []));
    // A closure may run any number of times, so what it takes from outside gets a second owner.
    const taken = takenBefore(body.events.slice(flow.events.length), mark);
    const name = takenWithDrop(flow, taken);
    if (name !== undefined) return err(takesOutside(source, "a closure", name));

    const effects = { drops: families(EventKind.Ends), copies: [...families(EventKind.Copies), ...takenFamilies(flow, taken)], parts: families(EventKind.Parts) };

    return ok(withEffects(flow, FN_VALUE, effects));
  });
}

/** The error for a returned closure that uses a name whose value has a drop, which it cannot own yet. */
function heldDrop(source: string, name: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.MoveRejected,
    FILES.moves,
    echoInput(source),
    `a returned closure uses ${echoInput(name)}, whose value has a drop`,
    "a returned closure owns what it uses, and nothing runs the drop of a value that a closure owns yet.",
    `return a part of ${echoInput(name)} that has no drop, or pass the value to the function that the closure is given.`,
  );
}
