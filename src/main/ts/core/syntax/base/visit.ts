// The children of each node of syntax, for a pass that looks through a tree. Every kind is listed, so a new one fails to
// type-check here until its children are given.
import { ExprKind, StatementKind, type Expr, type Statement } from "./ast.ts";

/** What a walk does at each node. inClosure is true below a closure. A statement's kind and an expression's may be spelled alike. */
export interface Visitor {
  readonly expr: (expr: Expr, inClosure: boolean) => void;
  readonly statement?: (statement: Statement, inClosure: boolean) => void;
}

/** The expressions and statements directly below an expression. */
interface Children {
  readonly exprs: readonly (Expr | undefined)[];
  readonly statements?: readonly Statement[];
}

const NONE: Children = { exprs: [] };

function exprChildren(expr: Expr): Children {
  switch (expr.kind) {
    case ExprKind.Host:
    case ExprKind.Literal:
    case ExprKind.Void:
    case ExprKind.Boolean:
    case ExprKind.Text:
    case ExprKind.Identifier:
    case ExprKind.ThisScope:
      return NONE;
    case ExprKind.Is:
    case ExprKind.IsPattern:
    case ExprKind.Deref:
    case ExprKind.Not:
      return { exprs: [expr.operand] };
    case ExprKind.Ref:
      return { exprs: [...expr.indexes, expr.range?.start, expr.range?.end] };
    case ExprKind.Binary:
      return { exprs: [expr.left, expr.right] };
    case ExprKind.Block:
      return { statements: expr.statements, exprs: [expr.result] };
    case ExprKind.If:
      return { exprs: [expr.condition, expr.thenBranch, expr.elseBranch] };
    case ExprKind.Array:
      return { exprs: expr.elements };
    case ExprKind.Index:
      return { exprs: [expr.target, expr.index] };
    case ExprKind.Match:
      return { exprs: [expr.scrutinee, ...expr.arms.flatMap((arm) => [arm.pattern, arm.value])] };
    case ExprKind.Call:
      return { exprs: expr.args };
    case ExprKind.Struct:
      return { exprs: expr.fields.map((field) => field.value) };
    case ExprKind.Field:
      return { exprs: [expr.target] };
    case ExprKind.ContractObject:
      return { exprs: [expr.value] };
    case ExprKind.Lambda:
      return { exprs: [expr.body] };
  }
}

function statementChildren(statement: Statement): Children {
  switch (statement.kind) {
    case StatementKind.Satisfies:
    case StatementKind.Break:
    case StatementKind.Continue:
      return NONE;
    case StatementKind.Let:
    case StatementKind.LetPattern:
    case StatementKind.Assign:
    case StatementKind.Expression:
    case StatementKind.Yield:
    case StatementKind.Return:
      return { exprs: [statement.value] };
    case StatementKind.Block:
    case StatementKind.Namespace:
      return { statements: statement.statements, exprs: [] };
    case StatementKind.AssignDeref:
      return { exprs: [statement.target, statement.value] };
    case StatementKind.If:
      return { statements: [...statement.thenBranch, ...(statement.elseBranch ?? [])], exprs: [statement.condition] };
    case StatementKind.While:
      return { statements: statement.body, exprs: [statement.condition] };
    case StatementKind.For:
      return { statements: statement.body, exprs: [statement.iterable] };
    case StatementKind.AssignElement:
      return { exprs: [...statement.path.map((step) => ("index" in step ? step.index : undefined)), statement.value] };
    case StatementKind.Fn:
    case StatementKind.OutFn:
      return { exprs: [statement.body] };
  }
}

function visitChildren({ exprs, statements }: Children, visitor: Visitor, inClosure: boolean): void {
  for (const statement of statements ?? []) {
    visitor.statement?.(statement, inClosure);
    visitChildren(statementChildren(statement), visitor, inClosure);
  }
  for (const expr of exprs) {
    if (expr !== undefined) visitExpr(expr, visitor, inClosure);
  }
}

/** Visits the expression, and then each node below it. */
export function visitExpr(expr: Expr, visitor: Visitor, inClosure = false): void {
  visitor.expr(expr, inClosure);
  visitChildren(exprChildren(expr), visitor, inClosure || expr.kind === ExprKind.Lambda);
}
