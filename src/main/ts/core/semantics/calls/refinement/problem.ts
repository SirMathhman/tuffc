// The static check of a refined let's value, which reads the names the checker holds. The value is checked before the run, so a
// name may only give its refinement when the let that declared it refined it.
import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { ExprKind, StatementKind, TypeKind, type Expr, type FnParam, type Pattern, type SizedType, type Statement, type StructExpr } from "../../../syntax/base/ast.ts";
import { typeName } from "../../../syntax/types/type-name.ts";
import { refinedKey } from "../signature/name-keys.ts";
import { isRefinedLet, type FnSignature, type NameKinds } from "../signature/signature.ts";
import { inRange, literalKind } from "../../types/base/kinds.ts";
import { impliesRefinement } from "../../types/refinement/implies.ts";
import { boundProblem, refinementHolds } from "../../types/refinement/refinement.ts";
import { isQuery } from "../../state/query.ts";
import { narrowRefined } from "./narrow.ts";

/**
 * The static check of the value of a let with a refined annotation, or of a struct field with a refinement. where names the holder,
 * such as "the let" or 'the field "x"', in the messages. A literal is checked against the refinement, and so is a name that a let
 * refined: its refinement must imply the wanted one. Each leaf of an if, block, or match is checked the same way, except that a name
 * inside a block is refused, since it may shadow an outer name. Any other value is refused.
 */
export function refinementProblem(source: string, type: SizedType, value: Expr, kinds: NameKinds, where: string, scoped = false): InterpretTuffError | undefined {
  // A query of a kind reads the kinds the check holds, which keep no refinements. The check of this value has already run.
  if (isQuery() || type.refinement === undefined) return undefined;

  const bound = boundProblem(source, type);
  if (bound !== undefined) return bound;

  if (value.kind === ExprKind.Literal) {
    if (refinementHolds(type.refinement, value.value)) return undefined;

    return interpretError(
      InterpretTuffReason.TypeMismatch,
      FILES.check,
      echoInput(source),
      `${value.value} is not allowed by ${typeName(type)} for ${where}`,
      "a refinement keeps only the values that satisfy it, and this literal does not.",
      `give ${where} a value that satisfies ${typeName(type)}, or change the refinement.`,
    );
  }
  if (value.kind === ExprKind.Identifier) return identifierProblem(source, type, value.name, kinds, where, scoped);
  // Each branch of an if sees the condition that holds in it, so its names may be refined by that condition.
  if (value.kind === ExprKind.If) return refinementProblem(source, type, value.thenBranch, narrowRefined(kinds, value.condition, true), where, scoped) ?? refinementProblem(source, type, value.elseBranch, narrowRefined(kinds, value.condition, false), where, scoped);
  if (value.kind === ExprKind.Block) return yieldProblem(source, type, value.statements, kinds, where) ?? refinementProblem(source, type, value.result, kinds, where, true);
  // A case that binds names gives them the values of its pattern, so a refinement of the same name does not reach it.
  if (value.kind === ExprKind.Match) return value.arms.map((arm) => refinementProblem(source, type, arm.value, arm.shape === undefined ? kinds : unrefined(kinds, arm.shape), where, scoped)).find((problem) => problem !== undefined);

  return interpretError(
    InterpretTuffReason.TypeMismatch,
    FILES.check,
    echoInput(source),
    `the value of ${where} is not a number literal or a refined name, so it cannot be checked against ${typeName(type)} before the run`,
    "a refinement checks a literal, or a name that holds a refinement, before the run. Other values are not checked yet.",
    `write a number literal, or a name refined with ${typeName(type)}, as the value.`,
  );
}

/** The kinds with the names a pattern binds no longer refined, since they hold the pattern's values. */
function unrefined(kinds: NameKinds, pattern: Pattern): NameKinds {
  const next = new Map(kinds);
  for (const part of pattern.parts) {
    if (part.name !== undefined) next.delete(refinedKey(part.name));
  }

  return next;
}

/**
 * The problem with the yields that leave a block, which give its value as well as its result. Each yield's value is checked as
 * a leaf of the block. Statements inside a nested fn or expression block are not walked, since their yields leave those blocks.
 */
function yieldProblem(source: string, type: SizedType, statements: readonly Statement[], kinds: NameKinds, where: string): InterpretTuffError | undefined {
  for (const stmt of statements) {
    if (stmt.kind === StatementKind.Yield) {
      if (refinementProblem(source, type, stmt.value, kinds, where, true) !== undefined) return yieldError(source, type, where);
    }

    const inner = yieldProblem(source, type, bodyOf(stmt), kinds, where);
    if (inner !== undefined) return inner;
  }

  return undefined;
}

/** The statements that a statement's yields may sit in, which a yield inside them still leaves the block. */
function bodyOf(stmt: Statement): readonly Statement[] {
  if (stmt.kind === StatementKind.If) return [...stmt.thenBranch, ...(stmt.elseBranch ?? [])];
  if (stmt.kind === StatementKind.Block) return stmt.statements;
  if (stmt.kind === StatementKind.While || stmt.kind === StatementKind.For) return stmt.body;

  return [];
}

/** The error for a yield whose value the refined let cannot check before the run. */
function yieldError(source: string, type: SizedType, where: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.TypeMismatch,
    FILES.check,
    echoInput(source),
    `a yield in the block gives a value that ${where} cannot check against ${typeName(type)} before the run`,
    `a block gives the value of each yield to ${where}, so each yield's value is checked as the result of the block is.`,
    `give each yield a literal that satisfies ${typeName(type)}, or a name refined with it.`,
  );
}

/** The problem with a name as the value of a refined let: it must be refined by a let, and that refinement must imply the wanted one. */
function identifierProblem(source: string, type: SizedType, name: string, kinds: NameKinds, where: string, scoped: boolean): InterpretTuffError | undefined {
  if (type.refinement === undefined) return undefined;
  if (scoped) {
    return interpretError(
      InterpretTuffReason.TypeMismatch,
      FILES.check,
      echoInput(source),
      `"${echoInput(name)}" is a name in a block, so the value of ${where} cannot be checked against ${typeName(type)} before the run`,
      "a name in a block may be declared there and shadow an outer name, so its refinement cannot be read from outside the block.",
      `give ${where} a literal, or a name declared outside the block with ${typeName(type)}.`,
    );
  }

  const held = kinds.get(refinedKey(name));
  if (!isRefinedLet(held) || held.refined.length === 0) {
    return interpretError(
      InterpretTuffReason.TypeMismatch,
      FILES.check,
      echoInput(source),
      `"${echoInput(name)}" is not refined, so its value cannot be checked against ${typeName(type)} before the run`,
      "a name holds a refinement only when a let declares it with one, and a plain number could be any value of its type.",
      `declare "${echoInput(name)}" with the refinement, or with a refinement that implies ${typeName(type)}.`,
    );
  }

  const wanted = type.refinement;
  if (held.refined.some((given) => impliesRefinement(given, wanted, type.suffix))) return undefined;

  return interpretError(
    InterpretTuffReason.TypeMismatch,
    FILES.check,
    echoInput(source),
    `"${echoInput(name)}" is refined by a different refinement, which does not imply ${typeName(type)}`,
    "a refinement keeps only values that satisfy it, and the name may hold a value that the new refinement excludes.",
    `write a literal for ${where}, or declare "${echoInput(name)}" with a refinement that implies ${typeName(type)}.`,
  );
}


/** The problem with a refined parameter whose bound lies outside the range of its type, or undefined when none does. */
export function parameterBoundProblem(source: string, param: FnParam): InterpretTuffError | undefined {
  return param.type.kind === TypeKind.Sized ? boundProblem(source, param.type) : undefined;
}

/** Whether a fn has a refined parameter, whose argument each call checks against the refinement. */
export function hasRefinedParam(signature: FnSignature): boolean {
  return signature.params.some((param) => param.kind === TypeKind.Sized && param.refinement !== undefined);
}

/** The error for a fn with a refined parameter used as a value, since a call through the value would not check its argument. */
export function refinedFnValue(source: string, name: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.TypeMismatch,
    FILES.check,
    echoInput(source),
    `"${echoInput(name)}" has a refined parameter, so it cannot be used as a function value yet`,
    "a function value is called without checking its arguments against the refinements, so a call through the value could break one.",
    `call "${echoInput(name)}" by its name, or remove the refinement from its parameter.`,
  );
}

/** The problem with a struct literal's refined fields: each value must satisfy the refinement of its field, as a refined let's value does. */
export function refinedFieldsProblem(source: string, expr: StructExpr, kinds: NameKinds): InterpretTuffError | undefined {
  for (const { name, value } of expr.fields) {
    const field = expr.type.fields.find((declared) => declared.name === name);
    if (field === undefined || field.type.kind !== TypeKind.Sized) continue;

    const problem = refinementProblem(source, field.type, value, kinds, `the field "${name}"`);
    if (problem !== undefined) return problem;
  }

  return undefined;
}
