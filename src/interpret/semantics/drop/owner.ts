// The owner of a struct value with a drop, and the drop that runs for it.
import { TypeKind } from "../../syntax/ast.ts";
import type { Bindings } from "../../syntax/types/instantiate.ts";
import type { InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { ok, type Result } from "../../../diagnostics/result.ts";
import type { EvaluateExpr } from "../arrays/evaluate-array.ts";
import { lookupFunction, valueOf, type Binding, type DropOwner, type FunctionDef, type Scope } from "../scope.ts";
import { dropNames, structDropKey } from "../struct-equality.ts";
import { sameKind, ownedChainOf, withOwnedChain, type Kind } from "../types/kinds.ts";
import { isElements, type Value } from "../types/operate.ts";
import { kindOfType } from "../types/type-test.ts";

/** Runs a fn's body with evaluated arguments, as runFn in calls/evaluate-call.ts does. Passed in so this module does not import the calls. */
export type RunFunction = (
  source: string,
  def: FunctionDef,
  args: readonly Value[],
  typeArgs: Bindings,
  evaluateExpr: EvaluateExpr,
  ownsArguments: boolean,
) => Result<Value, InterpretTuffError>;

/** The drop given to each value of an owned type, kept with its kind so that it goes wherever the value is moved. */
const given = new WeakMap<object, FunctionDef>();

/** The nearest drop that the scope sees for a value of this kind: of the most specific owned type that has one, then of the struct. */
function visibleDrop(scope: Scope, kind: Kind): FunctionDef | undefined {
  for (const name of dropNames(kind)) {
    const drop = lookupFunction(scope, structDropKey(name));
    const receiver = drop?.params[0];
    if (drop === undefined || drop.params.length !== 1 || receiver === undefined || !receiver.name.endsWith(".this")) continue;
    if (sameKind(kindOfType(receiver.type), kind)) return drop;
  }

  return undefined;
}

/**
 * The value with the drop that scope sees for its owned type kept with it. A value of an owned type keeps its drop when it moves
 * into a fn declared before that drop. A value that is no owned type is given back as it is.
 */
export function keepDrop(scope: Scope, value: Value): Value {
  if (!isElements(value) || ownedChainOf(value.kind) === undefined || given.has(value.kind)) return value;

  const drop = visibleDrop(scope, value.kind);
  if (drop === undefined) return value;

  const kind = withOwnedChain(value.kind, ownedChainOf(value.kind));
  given.set(kind, drop);
  return { kind, elements: value.elements };
}

/** The owner that a let or a parameter gives its value: every struct and array has one, and undefined for any other value. */
export function dropOwnerOf(scope: Scope, value: Value): DropOwner | undefined {
  return isElements(value) ? { moved: false, scope } : undefined;
}

/**
 * Runs the drop of the value that a name owns, unless it has none or a move has taken the value out of the name. The drop
 * gets the value without the drop that was kept with it, so inside it the value takes only the drops declared before.
 */
export function invokeDrop(source: string, binding: Binding, evaluateExpr: EvaluateExpr, run: RunFunction): Result<Value | undefined, InterpretTuffError> {
  const owner = binding.owner;
  if (owner === undefined || owner.moved) return ok(undefined);

  const value = valueOf(binding.cell);
  if (!isElements(value)) return ok(undefined);

  const drop = given.get(value.kind) ?? visibleDrop(owner.scope, value.kind);
  if (drop === undefined) return ok(undefined);

  owner.moved = true;
  const received: Value = { kind: withOwnedChain(value.kind, ownedChainOf(value.kind)), elements: value.elements };
  return run(source, drop, [received], drop.scope.typeArgs, evaluateExpr, false);
}
