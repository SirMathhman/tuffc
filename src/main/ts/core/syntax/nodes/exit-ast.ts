import type { StatementKind } from "./ast-kinds.ts";

// The nodes of the statements that leave what holds them. Each that gives a value takes the type of an expression node.

/** "yield EXPR;": leaves the braced block that holds it with the value of EXPR. */
export interface YieldStatementOf<Value> {
  readonly kind: StatementKind.Yield;
  readonly value: Value;
}

/** "return EXPR;": leaves the fn that holds it with the value of EXPR, from inside any blocks and operands. */
export interface ReturnStatementOf<Value> {
  readonly kind: StatementKind.Return;
  readonly value: Value;
}

/** "break;": leaves the nearest loop whose body holds it, from inside any blocks and operands. */
export interface BreakStatement {
  readonly kind: StatementKind.Break;
}

/** "continue;": ends this run of the body of the nearest loop that holds it, from inside any blocks and operands. */
export interface ContinueStatement {
  readonly kind: StatementKind.Continue;
}
