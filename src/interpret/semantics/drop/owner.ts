// The owner of a struct value with a drop, and the drop that runs for it.
import { TypeKind } from "../../syntax/ast.ts";
import type { Bindings } from "../../syntax/types/instantiate.ts";
import type { InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { ok, type Result } from "../../../diagnostics/result.ts";
import type { EvaluateExpr } from "../arrays/evaluate-array.ts";
import { lookupFunction, valueOf, type Binding, type DropOwner, type FunctionDef, type Scope } from "../scope.ts";
import { structDropKey } from "../struct-equality.ts";
import { isStructKind, sameKind } from "../types/kinds.ts";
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

/**
 * The owner that a let or a parameter gives its value: the struct value, when a fn drop takes the struct by value, and
 * undefined for any other value.
 */
export function dropOwnerOf(scope: Scope, value: Value): DropOwner | undefined {
  if (!isElements(value) || !isStructKind(value.kind)) return undefined;

  const drop = lookupFunction(scope, structDropKey(value.kind.struct.name));
  const receiver = drop?.params[0];
  if (drop === undefined || drop.params.length !== 1 || receiver === undefined) return undefined;
  if (!receiver.name.endsWith(".this") || receiver.type.kind !== TypeKind.Struct) return undefined;

  return sameKind(kindOfType(receiver.type), value.kind) ? { moved: false, drop } : undefined;
}

/** Runs the drop of the struct value that a name owns, unless a move has taken the value out of the name. */
export function invokeDrop(source: string, binding: Binding, evaluateExpr: EvaluateExpr, run: RunFunction): Result<Value | undefined, InterpretTuffError> {
  const owner = binding.owner;
  if (owner === undefined || owner.moved) return ok(undefined);

  owner.moved = true;
  return run(source, owner.drop, [valueOf(binding.cell)], owner.drop.scope.typeArgs, evaluateExpr, false);
}
