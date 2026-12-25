import { expect, test } from "bun:test";
import { InterpretTuffReason } from "../../../../main/ts/core/diagnostics/diagnostic.ts";
import { ExprKind, type DerefExpr } from "../../../../main/ts/core/syntax/base/ast.ts";
import { evaluate } from "../../../../main/ts/core/semantics/evaluate.ts";
import { rootScope, toCell, type Binding, type Scope } from "../../../../main/ts/core/semantics/state/scope.ts";
import { outcomeOf } from "../../outcome.ts";

// Reviewer-provided (architectural review of e2c4ec3): the checker refuses a * on a number before the run, so a run that
// reaches the evaluator's own guard is a fault of tuffc. The checker is skipped here by evaluating the tree directly.
test("the evaluator reports a fault, not a user error, for a * on a number that the checker would refuse (reviewer-provided)", () => {
  const value = outcomeOf(evaluate("", { kind: ExprKind.Literal, value: 1n, suffix: "" }, rootScope()));
  if (!value.ok) throw new Error("the literal should evaluate");

  const x: Binding = { mutable: false, cell: toCell(value.value) };
  const scope: Scope = { ...rootScope(), bindings: new Map([["x", x]]) };
  const deref: DerefExpr = { kind: ExprKind.Deref, operand: { kind: ExprKind.Identifier, name: "x" }, levels: 1 };

  expect(outcomeOf(evaluate("*x", deref, scope))).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.InternalError } });
});
