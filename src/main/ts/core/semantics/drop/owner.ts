// The owner of a struct value with a drop, and the drop that runs for it.
import { TypeKind } from "../../syntax/base/ast.ts";
import type { Bindings } from "../../syntax/types/instantiate.ts";
import type { InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { ok, type Result } from "../../diagnostics/result.ts";
import type { EvaluateExpr } from "../arrays/evaluate-array.ts";
import { isAggregateCell, lookupFunction, valueOf, type Binding, type DropOwner, type FunctionDef, type Scope } from "../state/scope.ts";
import type { MutableCell } from "../types/base/values.ts";
import { dropNames, structDropKey } from "../types/drop-keys.ts";
import { sameKind, ownedChainOf, withOwnedChain, type Kind } from "../types/base/kinds.ts";
import { isElements, type Value } from "../types/base/operate.ts";
import { kindOfType } from "../types/type-test.ts";
import { eachResult } from "../../diagnostics/result-loops.ts";

/** Runs a fn's body with evaluated arguments, as runFn in calls/evaluate-call.ts does. Passed in so this module does not import the calls. */
export type RunFunction = (
  source: string,
  def: FunctionDef,
  args: readonly Value[],
  typeArgs: Bindings,
  evaluateExpr: EvaluateExpr,
  ownsArguments: boolean,
) => Result<Value, InterpretTuffError>;

/** The drop for a value of this kind: of its owned type, or else the drop that the scope sees for its struct. */
function visibleDrop(scope: Scope, kind: Kind): FunctionDef | undefined {
  const owned = ownedChainOf(kind)?.[0];
  if (owned !== undefined) return scope.run.drops.get(owned);

  for (const name of dropNames(kind)) {
    const drop = lookupFunction(scope, structDropKey(name));
    const receiver = drop?.params[0];
    if (drop === undefined || drop.params.length !== 1 || receiver === undefined || !receiver.name.endsWith(".this")) continue;
    if (sameKind(kindOfType(receiver.type), kind)) return drop;
  }

  return undefined;
}

/** The owner that a let or a parameter gives its value: every struct and array has one, and undefined for any other value. */
export function dropOwnerOf(scope: Scope, value: Value): DropOwner | undefined {
  return isElements(value) ? { moved: false, scope } : undefined;
}

/**
 * Drops the value that a name owns, unless a move has taken the value out of the name: its own drop, if it has one, and then
 * what it holds.
 */
export function invokeDrop(source: string, binding: Binding, evaluateExpr: EvaluateExpr, run: RunFunction): Result<undefined, InterpretTuffError> {
  const owner = binding.owner;
  if (owner === undefined || owner.moved) return ok(undefined);

  owner.moved = true;
  return dropCell(source, binding.cell, owner.scope, { evaluateExpr, run }, owner.shallow !== true);
}

/** What running a drop needs from the evaluator. */
export interface DropRunner {
  readonly evaluateExpr: EvaluateExpr;
  readonly run: RunFunction;
}

/**
 * Drops what a cell holds, unless a move has taken it: the value's own drop first, then its fields, last declared first, or its
 * elements, last first. The drop of an owned type takes the value as its base type, and the fn it names drops what the value
 * holds. Without own, only what the value holds is dropped.
 */
export function dropCell(source: string, cell: MutableCell, scope: Scope, runner: DropRunner, own = true): Result<undefined, InterpretTuffError> {
  if (!isAggregateCell(cell) || cell.gone === true) return ok(undefined);

  const drop = own ? visibleDrop(scope, cell.kind) : undefined;
  if (drop !== undefined) {
    const value = valueOf(cell);
    if (!isElements(value)) return ok(undefined);

    const chain = ownedChainOf(value.kind);
    const base = chain?.slice(1);
    const received: Value = base === undefined ? value : { kind: withOwnedChain(value.kind, base.length > 0 ? base : undefined), elements: value.elements };
    const ran = runner.run(source, drop, [received], drop.scope.typeArgs, runner.evaluateExpr, false);
    if (!ran.ok) return ran;
    if (chain !== undefined) return ok(undefined);
  }

  return eachResult([...cell.elements].reverse(), (element) => {
    return dropCell(source, element, scope, runner).map(() => undefined);
  }).map(() => undefined);
}
