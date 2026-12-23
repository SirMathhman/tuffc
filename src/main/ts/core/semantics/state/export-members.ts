// What a namespace exports to the scope around it: each out fn and each out module, under its path. The checker, the borrow
// walk, and the run all copy members by this one list, so a member added to it reaches each of them.
import { memberPath } from "../../syntax/nodes/ast-kinds.ts";
import type { NamespaceStatement } from "../../syntax/base/ast.ts";
import type { Scope } from "./scope.ts";

/** One member that a namespace exports: its name inside the namespace, its path outside, and whether it is a fn or a module value. */
export interface ExportedMember {
  readonly name: string;
  readonly path: string;
  readonly isFn: boolean;
}

/** The members that a namespace exports: its out fns, then its out modules. */
export function exportedMembers(stmt: NamespaceStatement): readonly ExportedMember[] {
  return [
    ...stmt.functions.map((name) => ({ name, path: memberPath(stmt.name, name), isFn: true })),
    ...stmt.modules.map((name) => ({ name, path: memberPath(stmt.name, name), isFn: false })),
  ];
}

/** The scope after a namespace: outer, with each exported member of the scope inside it under its path. */
export function exportMembers(stmt: NamespaceStatement, outer: Scope, inner: Scope): Scope {
  const functions = new Map(outer.functions);
  const bindings = new Map(outer.bindings);
  for (const member of exportedMembers(stmt)) {
    if (member.isFn) {
      const declared = inner.functions.get(member.name);
      if (declared !== undefined) functions.set(member.path, declared);
    } else {
      // An out module is a value, so its binding is shared, with the cell the module holds.
      const binding = inner.bindings.get(member.name);
      if (binding !== undefined) bindings.set(member.path, binding);
    }
  }

  return { ...outer, functions, bindings };
}
