import { FILES, InterpretTuffReason, interpretError, echoInput, type InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { ExprKind, TypeKind, type CallExpr, type Expr } from "../../syntax/base/ast.ts";
import { variableKind } from "../calls/signature/signature.ts";
import { isSignature, signatureKey, type NameKinds } from "../calls/signature/signature.ts";
import { narrowedKey } from "../calls/signature/name-keys.ts";
import { kindOfType } from "../types/type-test.ts";
import { isUnionKind, sameKind, type Kind } from "../types/base/kinds.ts";
import { narrowRefined } from "../calls/refinement/narrow.ts";

/**
 * The kinds inside one branch of an if. In the then-branch of `x is T`, a union name x has the
 * type T; in the else-branch it has the members left over. The name is marked as narrowed, so
 * an assignment to it inside the branch is rejected.
 */
export function narrowBranch(kinds: NameKinds, condition: Expr, isThen: boolean): NameKinds {
  // The union is narrowed first, so a refinement then applies to the type it leaves. Mutability is read before that narrowing.
  return narrowRefined(narrowUnion(kinds, condition, isThen), condition, isThen, kinds);
}

/** The kinds inside one branch of an if, for a union name that the condition tests. */
function narrowUnion(kinds: NameKinds, condition: Expr, isThen: boolean): NameKinds {
  // A refinement excludes some values of its type, not all of them, so the else-branch keeps the type.
  if (!isThen && condition.kind === ExprKind.Is && condition.type.kind === TypeKind.Sized && condition.type.refinement !== undefined) return kinds;

  if (condition.kind !== ExprKind.Is || condition.operand.kind !== ExprKind.Identifier || condition.operand.alias) return kinds;

  const name = condition.operand.name;
  const current = variableKind(kinds, name);
  if (current === undefined || !isUnionKind(current)) return kinds;

  const tested = kindOfType(condition.type);
  if (!current.members.some((member) => sameKind(member, tested))) return kinds;

  const rest = current.members.filter((member) => !sameKind(member, tested));
  const [only] = rest;
  const narrowed: Kind = isThen ? tested : rest.length === 1 && only !== undefined ? only : { members: rest };

  // The name keeps its marks and its place: only its kind changes. Its declared type is kept under narrowedKey, for a bare this.
  const next = new Map(kinds).set(name, narrowed);
  if (!next.has(narrowedKey(name))) next.set(narrowedKey(name), current);

  return next;
}

/**
 * The error for a call inside a branch that narrows a name the called function may assign, or
 * undefined when the call writes no narrowed name. The call is rejected whether or not its
 * result is used, since the function's body runs either way.
 */
export function narrowedCall(source: string, expr: CallExpr, kinds: NameKinds): InterpretTuffError | undefined {
  const callee = kinds.get(signatureKey(expr.name));
  if (!isSignature(callee)) return undefined;

  const written = [...(callee.outerAssigns ?? callee.assigns)].find((name) => kinds.has(narrowedKey(name)));
  if (written === undefined) return undefined;

  return interpretError(
    InterpretTuffReason.ImmutableAssignment,
    FILES.check,
    echoInput(source),
    `"${echoInput(written)}" is narrowed by an is test in this branch, and a call made here assigns it`,
    "a call runs the body of the function, and that body assigns the narrowed name, which would change it to another member of its union.",
    `move the call out of the branch, or copy "${echoInput(written)}" into a new binding before the if.`,
  );
}

/** The error for an assignment to a name that an enclosing is test narrowed, or undefined when the name is not narrowed. */
export function narrowedAssignment(source: string, name: string, kinds: NameKinds): InterpretTuffError | undefined {
  if (!kinds.has(narrowedKey(name))) return undefined;

  return interpretError(
    InterpretTuffReason.ImmutableAssignment,
    FILES.check,
    echoInput(source),
    `"${echoInput(name)}" is narrowed by an is test in this branch, so it cannot be assigned here`,
    "a narrowed name has the one type its test gave it, and an assignment could change it to another member of its union.",
    `assign "${echoInput(name)}" before the if, where it still has its union type.`,
  );
}
