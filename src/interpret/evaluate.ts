import {
  FILES,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../diagnostics/result.ts";
import type { Operator } from "./tokenize.ts";
import type { Expr, Statement } from "./parse.ts";

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

/**
 * The one mutable value in the evaluator. Assignment must update a binding
 * in place, and the binding is shared by every scope that can see it.
 */
export interface MutableCell {
  value: bigint;
}

/** A named value. Only a mutable binding may be assigned after its let. */
// eslint-disable-next-line functional/type-declaration-immutability -- the cell is the shared storage that assignment updates in place
export interface Binding {
  readonly mutable: boolean;
  readonly cell: MutableCell;
}

/** Bindings visible at one nesting level, plus the scope they are nested in. */
// eslint-disable-next-line functional/type-declaration-immutability -- the bindings map is copied on each let and never mutated in place
export interface Scope {
  readonly parent: Scope | undefined;
  readonly bindings: ReadonlyMap<string, Binding>;
}

export function rootScope(): Scope {
  return { parent: undefined, bindings: new Map() };
}

function lookup(scope: Scope, name: string): Binding | undefined {
  let current: Scope | undefined = scope;
  while (current !== undefined) {
    const binding = current.bindings.get(name);
    if (binding !== undefined) return binding;

    current = current.parent;
  }

  return undefined;
}

function checked(
  value: bigint,
  source: string,
): Result<bigint, InterpretTuffError> {
  if (value > MAX_SAFE || value < -MAX_SAFE) {
    return err(
      interpretError(
        "too-large",
        FILES.evaluate,
        echoInput(source),
        `result ${value} is outside the safe integer range of ±${Number.MAX_SAFE_INTEGER}`,
        `keep every intermediate result within ±${Number.MAX_SAFE_INTEGER}.`,
      ),
    );
  }

  return ok(value);
}

function apply(
  op: Operator,
  left: bigint,
  right: bigint,
  source: string,
): Result<bigint, InterpretTuffError> {
  switch (op) {
    case "+":
      return checked(left + right, source);
    case "-":
      return checked(left - right, source);
    case "*":
      return checked(left * right, source);
    case "/":
      if (right === 0n) {
        return err(
          interpretError(
            "division-by-zero",
            FILES.evaluate,
            echoInput(source),
            "the divisor after / is 0",
            "use a non-zero divisor.",
          ),
        );
      }

      // BigInt division truncates toward zero.
      return checked(left / right, source);
  }
}

/** Runs one statement and returns the scope the statements after it see. */
function runStatement(
  source: string,
  stmt: Statement,
  scope: Scope,
): Result<Scope, InterpretTuffError> {
  if (stmt.kind === "expression") {
    const value = evaluate(source, stmt.value, scope);
    if (!value.ok) return value;

    return ok(scope);
  }
  if (stmt.kind === "block") {
    const inner = runStatements(source, stmt.statements, {
      parent: scope,
      bindings: new Map(),
    });
    if (!inner.ok) return inner;

    return ok(scope);
  }
  if (stmt.kind === "let") {
    const value = evaluate(source, stmt.value, scope);
    if (!value.ok) return value;

    const bindings = new Map(scope.bindings);
    bindings.set(stmt.name, {
      mutable: stmt.mutable,
      cell: { value: value.value },
    });
    return ok({ parent: scope.parent, bindings });
  }

  const binding = lookup(scope, stmt.name);
  if (binding === undefined) {
    return err(
      interpretError(
        "unknown-identifier",
        FILES.evaluate,
        echoInput(source),
        `no binding named "${stmt.name}" is in scope`,
        `declare "${stmt.name}" with let before assigning to it.`,
      ),
    );
  }
  if (!binding.mutable) {
    return err(
      interpretError(
        "immutable-assignment",
        FILES.evaluate,
        echoInput(source),
        `"${stmt.name}" was declared without mut`,
        `declare it as let mut ${stmt.name} = ...; to allow assignment.`,
      ),
    );
  }

  const value = evaluate(source, stmt.value, scope);
  if (!value.ok) return value;

  binding.cell.value = value.value;
  return ok(scope);
}

/** Runs statements in order, threading the scope through each one. */
function runStatements(
  source: string,
  statements: readonly Statement[],
  scope: Scope,
): Result<Scope, InterpretTuffError> {
  let current = scope;
  for (const stmt of statements) {
    const next = runStatement(source, stmt, current);
    if (!next.ok) return next;

    current = next.value;
  }

  return ok(current);
}

/**
 * Computes the value of an expression tree in a scope. Each intermediate
 * result must stay in the safe integer range. A block gets its own scope.
 */
export function evaluate(
  source: string,
  expr: Expr,
  scope: Scope,
): Result<bigint, InterpretTuffError> {
  if (expr.kind === "literal") {
    return checked(expr.value, source);
  }
  if (expr.kind === "identifier") {
    const binding = lookup(scope, expr.name);
    if (binding === undefined) {
      return err(
        interpretError(
          "unknown-identifier",
          FILES.evaluate,
          echoInput(source),
          `no binding named "${expr.name}" is in scope`,
          `declare "${expr.name}" with let before using it, such as let ${expr.name} = 1;`,
        ),
      );
    }

    return ok(binding.cell.value);
  }
  if (expr.kind === "block") {
    const inner = runStatements(source, expr.statements, {
      parent: scope,
      bindings: new Map(),
    });
    if (!inner.ok) return inner;

    return evaluate(source, expr.result, inner.value);
  }

  const left = evaluate(source, expr.left, scope);
  if (!left.ok) return left;

  const right = evaluate(source, expr.right, scope);
  if (!right.ok) return right;

  return apply(expr.op, left.value, right.value, source);
}
