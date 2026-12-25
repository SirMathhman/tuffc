// The rules that a fn drop must keep: one parameter, the struct itself; a Void result; and a struct that is not copy.
import { ownedName } from "../../syntax/types/owned-chain.ts";
import { droppedBy } from "../types/drop-keys.ts";
import { echoInput, type InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { TypeKind, type FnStatement } from "../../syntax/base/ast.ts";
import { typeMismatch } from "../arrays/kind-lengths.ts";
import { aKind, ValueKind, type Kind } from "../types/base/kinds.ts";

/** The owned type that a fn named drop takes by value as its receiver, by name. Undefined for any other fn. */
function ownedReceiver(stmt: FnStatement): string | undefined {
  const receiver = stmt.params[0];
  if (stmt.name !== "drop" || receiver === undefined || !receiver.name.endsWith(".this")) return undefined;

  const type = receiver.type;
  const owned = type.kind === TypeKind.Struct || type.kind === TypeKind.Array ? type.owned?.[0] : undefined;
  return owned === undefined ? undefined : ownedName(owned);
}

/**
 * The problem with a fn that drops a struct, given the kind its body or declared return type gives. Undefined when the
 * fn is not a drop, or when it keeps the rules.
 */
export function dropProblem(source: string, stmt: FnStatement, result: Kind | undefined): InterpretTuffError | undefined {
  const receiver = stmt.params[0];
  if (receiver === undefined) return undefined;

  const written = stmt.drops === undefined ? ownedReceiver(stmt) : undefined;
  if (written !== undefined) {
    return typeMismatch(
      source,
      `"fn drop(${echoInput(receiver.name)})" declares a drop for the owned type "${echoInput(written)}"`,
      "an owned type is dropped by the fn that its declaration names, so a second drop would leave it unclear which one runs.",
      `remove this fn, and name the fn that drops it in the type, such as type ${echoInput(written)} = Base drop f;.`,
    );
  }

  const entry = droppedBy(stmt);
  if (entry === undefined) return undefined;

  const dropped = ownedName(entry);

  if (stmt.params.length !== 1) {
    return typeMismatch(
      source,
      `the drop of "${echoInput(dropped)}" has ${stmt.params.length} parameters, but a drop takes only its receiver`,
      "a drop runs by itself at the end of a value's last use, so no other argument can be passed to it.",
      `remove the other parameters, so the drop is fn drop(${receiver.name}) : Void => { ... }.`,
    );
  }

  if (receiver.type.kind === TypeKind.Struct && receiver.type.opaque === true) {
    return typeMismatch(
      source,
      `the extern type "${echoInput(dropped)}" cannot have a drop yet`,
      "a drop ends a value that the program builds, and only the host builds and ends a value of an extern type.",
      `remove this fn, and end the value with an extern fn that takes a ${echoInput(dropped)}.`,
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
