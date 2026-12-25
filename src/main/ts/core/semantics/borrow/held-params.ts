// The type parameters whose values a fn leaves in a closure it returns. Such a closure owns the value and runs no drop for it,
// so a call that gives one of these parameters a type with a drop is refused.
import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import type { CallExpr } from "../../syntax/base/ast.ts";
import { paramNames } from "../../syntax/types/same-type.ts";
import { typeArgsOf } from "../calls/infer-type-args.ts";
import { kindOfType } from "../types/type-test.ts";
import { typeOfKind } from "../types/kind-type.ts";
import type { Kind } from "../types/base/kinds.ts";
import { hasDrop, reachableFamilies } from "./drops/drop-effects.ts";
import { EventKind, type FlowEvent } from "./state/borrow-conflicts.ts";
import { withEvent, type Flow } from "./state/flow.ts";

/** The flow after a returned closure takes a value of this kind: each type parameter in the kind is recorded as held. */
export function holdKind(flow: Flow, kind: Kind | undefined): Flow {
  const type = typeOfKind(kind);
  return holdNames(flow, type === undefined ? [] : paramNames(type));
}

function holdNames(flow: Flow, names: readonly string[]): Flow {
  return names.reduce((next, family) => withEvent(next, { kind: EventKind.Holds, family }), flow);
}

/** The parameters among typeParams that these events of a body record as held. */
export function heldParams(events: readonly FlowEvent[], typeParams: readonly string[]): readonly string[] {
  const held = new Set(events.flatMap((event) => (event.kind === EventKind.Holds ? [event.family] : [])));
  return typeParams.filter((name) => held.has(name));
}

/**
 * The flow after a call of a fn that holds these of its type parameters, or an error for a type argument with a drop. A type
 * argument that names a parameter of the caller makes the caller hold that one too.
 */
export function holdAtCall(source: string, flow: Flow, call: CallExpr, typeParams: readonly string[], holds: readonly string[]): Result<Flow, InterpretTuffError> {
  let current = flow;
  for (const name of holds) {
    const given = typeArgsOf(call)[typeParams.indexOf(name)];
    if (given === undefined) continue;

    if (reachableFamilies(kindOfType(given)).some((family) => hasDrop(current, family))) {
      return err(
        interpretError(
          InterpretTuffReason.MoveRejected,
          FILES.moves,
          echoInput(source),
          `the call of "${echoInput(call.name)}" gives the type parameter ${echoInput(name)} a type with a drop, and the fn returns a closure that owns a value of it`,
          "a returned closure owns what it uses, and nothing runs the drop of a value that a closure owns yet.",
          `call "${echoInput(call.name)}" with a type that has no drop.`,
        ),
      );
    }

    current = holdNames(current, paramNames(given));
  }

  return ok(current);
}
