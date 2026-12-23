// A namespace: its declarations are checked and run in a scope of their own, and only its out functions leave it, each under
// its path. Its out structs and types are names of the parser only, so nothing of them is left to do here.
import type { InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { ok, type Result } from "../../diagnostics/result.ts";
import { StatementKind, type BlockStatement, type NamespaceStatement, type Statement } from "../../syntax/base/ast.ts";
import { bindName } from "../functions/functions.ts";
import { signatureKey, type NameKinds } from "../calls/signature/signature.ts";
import { mutableKey } from "../calls/signature/name-keys.ts";
import { exportedMembers } from "../state/export-members.ts";
import type { Scope } from "../state/scope.ts";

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

  // An out module keeps its kind and its mut, so a method that changes it is checked as it is for the module of the top level.
  const exported = exportedMembers(stmt).reduce((outer, member) => {
    if (member.isFn) return bindName(outer, signatureKey(member.path), inner.value.get(signatureKey(member.name)));

    const bound = bindName(outer, member.path, inner.value.get(member.name));
    return inner.value.has(mutableKey(member.name)) ? new Map(bound).set(mutableKey(member.path), undefined) : bound;
  }, kinds);
  return ok(exported);
}
