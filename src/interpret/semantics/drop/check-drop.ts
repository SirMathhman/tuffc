// The rules that a fn drop must keep: one parameter, the struct itself; a Void result; and a struct that is not copy.
import { echoInput, type InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { TypeKind, type FnStatement } from "../../syntax/ast.ts";
import { typeMismatch } from "../arrays/kind-lengths.ts";
import { droppedStructOf } from "../struct-equality.ts";
import { aKind, ValueKind, type Kind } from "../types/kinds.ts";

/**
 * The problem with a fn that drops a struct, given the kind its body or declared return type gives. Undefined when the
 * fn is not a drop, or when it keeps the rules.
 */
export function dropProblem(source: string, stmt: FnStatement, result: Kind | undefined): InterpretTuffError | undefined {
  const dropped = droppedStructOf(stmt.name, stmt.params);
  const receiver = stmt.params[0];
  if (dropped === undefined || receiver === undefined) return undefined;

  if (stmt.params.length !== 1) {
    return typeMismatch(
      source,
      `the drop of "${echoInput(dropped)}" has ${stmt.params.length} parameters, but a drop takes only its receiver`,
      "a drop runs by itself at the end of a value's last use, so no other argument can be passed to it.",
      `remove the other parameters, so the drop is fn drop(${receiver.name}) : Void => { ... }.`,
    );
  }

  if (receiver.type.kind === TypeKind.Struct && receiver.type.copy === true) {
    return typeMismatch(
      source,
      `the struct "${echoInput(dropped)}" is copy, so it cannot have a drop`,
      "a copy struct is copied at each use, so its drop would run for each copy and not once for each value.",
      `remove copy from struct ${echoInput(dropped)}, or remove its drop.`,
    );
  }

  if (result !== undefined && result !== ValueKind.Void) {
    return typeMismatch(
      source,
      `the drop of "${echoInput(dropped)}" gives ${aKind(result)}, but a drop gives Void`,
      "a drop runs at the end of a value's last use, and nothing reads its result.",
      `write the drop with : Void, and end its body without a value.`,
    );
  }

  return undefined;
}
