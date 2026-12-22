import type { NamespaceStatement } from "../syntax/ast.ts";
import { memberPath } from "../syntax/ast-kinds.ts";
import type { Scope } from "./scope.ts";

/** The scope after a namespace: outer, with each out function of the scope inside it. */
export function exportFunctions(stmt: NamespaceStatement, outer: Scope, inner: Scope): Scope {
  const functions = new Map(outer.functions);
  for (const name of stmt.functions) {
    const declared = inner.functions.get(name);
    if (declared !== undefined) functions.set(memberPath(stmt.name, name), declared);
  }

  // An out module is a value, so its binding is exported under its path, sharing the cell the module holds.
  const bindings = new Map(outer.bindings);
  for (const name of stmt.modules) {
    const binding = inner.bindings.get(name);
    if (binding !== undefined) bindings.set(memberPath(stmt.name, name), binding);
  }

  return { ...outer, functions, bindings };
}
