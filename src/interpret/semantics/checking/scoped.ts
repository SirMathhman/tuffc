// A namespace: its declarations are checked and run in a scope of their own, and only its out functions leave it, each under
// its path. Its out structs and types are names of the parser only, so nothing of them is left to do here.
import type { InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { ok, type Result } from "../../../diagnostics/result.ts";
import { memberPath } from "../../syntax/ast-kinds.ts";
import { StatementKind, type BlockStatement, type NamespaceStatement, type Statement } from "../../syntax/ast.ts";
import { bindName } from "../functions.ts";
import { signatureKey, type NameKinds } from "../calls/signature.ts";
import { mutableKey } from "../name-keys.ts";
import type { Scope } from "../scope.ts";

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

  const functions = stmt.functions.reduce((outer, name) => bindName(outer, signatureKey(memberPath(stmt.name, name)), inner.value.get(signatureKey(name))), kinds);
  // An out module keeps its kind and its mut, so a method that changes it is checked as it is for the module of the top level.
  const modules = stmt.modules.reduce((outer, name) => {
    const bound = bindName(outer, memberPath(stmt.name, name), inner.value.get(name));
    return inner.value.has(mutableKey(name)) ? new Map(bound).set(mutableKey(memberPath(stmt.name, name)), undefined) : bound;
  }, functions);
  return ok(modules);
}
