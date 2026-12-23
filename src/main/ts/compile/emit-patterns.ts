// Emits match and the lets of patterns. The runtime library matches the value and binds the names of the pattern, and each
// name is taken from the library's scope into a slot before the code that reads it runs.
import { ok } from "../core/diagnostics/result.ts";
import type { EvaluateExpr } from "../core/semantics/arrays/evaluate-array.ts";
import { sizedValue } from "../core/semantics/matching/joined.ts";
import { evaluateMatch } from "../core/semantics/matching/match.ts";
import { runLetPattern } from "../core/semantics/matching/patterns.ts";
import { ValueKind } from "../core/semantics/types/kinds.ts";
import { ExprKind, type Expr, type LetPatternStatement, type MatchExpr, type Pattern } from "../core/syntax/ast.ts";
import { emitLibrary } from "./emit-library.ts";
import { methodEvaluator } from "./calls/emit-methods.ts";
import type { Emitter } from "./emitter.ts";
import type { EmitExpression, Names, Variable } from "./names.ts";

/** A new slot for each name the pattern binds. */
function patternVariables(emitter: Emitter, pattern: Pattern): ReadonlyMap<string, Variable> {
  return new Map(pattern.parts.flatMap((part): [string, Variable][] => (part.name === undefined ? [] : [[part.name, { slot: emitter.slots.push(undefined) - 1, mutable: part.mutable }]])));
}

/** The name the library looks up when it borrows from the subject of a pattern. */
function subjectReads(subject: Expr): readonly string[] {
  return subject.kind === ExprKind.Identifier ? [subject.name] : [];
}

export function emitMatch(emitter: Emitter, names: Names, expr: MatchExpr, expression: EmitExpression): string | undefined {
  const { source } = emitter;
  const binds = new Map(expr.arms.flatMap((arm): [Expr, ReadonlyMap<string, Variable>][] => (arm.shape === undefined ? [] : [[arm.value, patternVariables(emitter, arm.shape)]])));
  const parts = [expr.scrutinee, ...expr.arms.map((arm) => arm.value)];
  const run = (evaluate: EvaluateExpr, scope: Parameters<EvaluateExpr>[2]) => sizedValue(source, expr, evaluateMatch(source, expr, scope, evaluate));

  return emitLibrary(emitter, names, { parts, binds, reads: subjectReads(expr.scrutinee), run }, expression);
}

/** Emits let PATTERN = value, and gives the names after it. */
export function emitLetPattern(emitter: Emitter, names: Names, stmt: LetPatternStatement, expression: EmitExpression): Names | undefined {
  const { source } = emitter;
  const bound = patternVariables(emitter, stmt.pattern);
  const run = (evaluate: EvaluateExpr, scope: Parameters<EvaluateExpr>[2]) => {
    // The names a module pattern takes include its methods, which run when they are called.
    const ran = runLetPattern(source, stmt, scope, stmt.pattern.module === true ? methodEvaluator(emitter, names, [stmt.value], evaluate) : evaluate);
    if (!ran.ok) return ran;

    for (const [name, { slot }] of bound) {
      emitter.slots[slot] = ran.value.bindings.get(name)?.cell;
      emitter.owners[slot] = ran.value.bindings.get(name)?.owner;
    }

    return ok({ kind: ValueKind.Void, value: 0n });
  };
  const emitted = emitLibrary(emitter, names, { parts: [stmt.value], reads: subjectReads(stmt.value), run }, expression);

  return emitted === undefined ? undefined : { ...names, variables: new Map([...names.variables, ...bound]) };
}
