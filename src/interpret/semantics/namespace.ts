// A namespace: its declarations are checked and run in a scope of their own, and only its out functions leave it, each under
// its path. Its out structs and types are names of the parser only, so nothing of them is left to do here.
import type { InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { ok, type Result } from "../../diagnostics/result.ts";
import { StatementKind, type BlockStatement, type NamespaceStatement, type Statement } from "../syntax/ast.ts";
import { bindName, signatureKey, type NameKinds } from "./functions.ts";
import type { Scope } from "./scope.ts";

/** Checks statements in order, as checkStatements does in check.ts. Passed in so the two modules do not import each other. */
type CheckStatements = (source: string, statements: readonly Statement[], kinds: NameKinds) => Result<NameKinds, InterpretTuffError>;

/**
 * Checks a block statement or a namespace, whose names end with it. The names after it are those before it, plus, for a
 * namespace, each out function under its path.
 */
export function checkScoped(
  source: string,
  stmt: BlockStatement | NamespaceStatement,
  kinds: NameKinds,
  checkStatements: CheckStatements,
): Result<NameKinds, InterpretTuffError> {
  const inner = checkStatements(source, stmt.statements, new Map(kinds));
  if (!inner.ok) return inner;
  if (stmt.kind === StatementKind.Block) return ok(kinds);

  return ok(stmt.functions.reduce((outer, name) => bindName(outer, signatureKey(`${stmt.name}::${name}`), inner.value.get(signatureKey(name))), kinds));
}

/** The scope after a namespace: outer, with each out function of the scope inside it. */
export function exportFunctions(stmt: NamespaceStatement, outer: Scope, inner: Scope): Scope {
  const functions = new Map(outer.functions);
  for (const name of stmt.functions) {
    const declared = inner.functions.get(name);
    if (declared !== undefined) functions.set(`${stmt.name}::${name}`, declared);
  }

  return { ...outer, functions };
}
