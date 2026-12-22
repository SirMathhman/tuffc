import { FILES, InterpretTuffReason, interpretError, echoInput, type InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { ExprKind, type Expr } from "../syntax/ast.ts";
import { variableKind, type NameKinds } from "./functions.ts";
import { kindOfType } from "./types/type-test.ts";
import { isScalarKind, isUnionKind, type Kind } from "./types/kinds.ts";

/** The key that marks a name as narrowed in a branch. The space keeps it from being a name. */
const NARROWED_PREFIX = " narrowed ";

/**
 * The kinds inside one branch of an if. In the then-branch of `x is T`, a union name x has the
 * type T; in the else-branch it has the members left over. The name is marked as narrowed, so
 * an assignment to it inside the branch is rejected.
 */
export function narrowBranch(kinds: NameKinds, condition: Expr, isThen: boolean): NameKinds {
  if (condition.kind !== ExprKind.Is || condition.operand.kind !== ExprKind.Identifier || condition.operand.alias) return kinds;

  const name = condition.operand.name;
  const current = variableKind(kinds, name);
  if (current === undefined || !isUnionKind(current)) return kinds;

  const tested = kindOfType(condition.type);
  if (!isScalarKind(tested) || !current.members.includes(tested)) return kinds;

  const rest = current.members.filter((member) => member !== tested);
  const [only] = rest;
  const narrowed: Kind = isThen ? tested : rest.length === 1 && only !== undefined ? only : { members: rest };

  return new Map(kinds).set(name, narrowed).set(NARROWED_PREFIX + name, current);
}

/** The error for an assignment to a name that an enclosing is test narrowed, or undefined when the name is not narrowed. */
export function narrowedAssignment(source: string, name: string, kinds: NameKinds): InterpretTuffError | undefined {
  if (!kinds.has(NARROWED_PREFIX + name)) return undefined;

  return interpretError(
    InterpretTuffReason.ImmutableAssignment,
    FILES.check,
    echoInput(source),
    `"${echoInput(name)}" is narrowed by an is test in this branch, so it cannot be assigned here`,
    "a narrowed name has the one type its test gave it, and an assignment could change it to another member of its union.",
    `assign "${echoInput(name)}" before the if, where it still has its union type.`,
  );
}
