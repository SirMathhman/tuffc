import {
  InterpretTuffError,
  echoInput,
} from "../diagnostics/interpret-tuff-error.ts";
import { err, ok, type Result } from "../diagnostics/result.ts";
import type { Operator } from "./tokenize.ts";
import type { Expr, Statement } from "./parse.ts";

const FILE = "src/interpret/evaluate.ts";

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

/** A named value. Only a mutable binding may be assigned after its let. */
export type Binding = { value: bigint; readonly mutable: boolean };

/** Bindings visible at one nesting level, plus the scope they are nested in. */
export type Scope = {
  readonly parent: Scope | undefined;
  readonly bindings: Map<string, Binding>;
};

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
      new InterpretTuffError(
        "too-large",
        FILE,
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
          new InterpretTuffError(
            "division-by-zero",
            FILE,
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

/** Runs one let or assignment statement in the given scope. */
function runStatement(
  source: string,
  stmt: Statement,
  scope: Scope,
): Result<void, InterpretTuffError> {
  if (stmt.kind === "let") {
    const value = evaluate(source, stmt.value, scope);
    if (!value.ok) return value;
    scope.bindings.set(stmt.name, {
      value: value.value,
      mutable: stmt.mutable,
    });
    return ok(undefined);
  }
  const binding = lookup(scope, stmt.name);
  if (binding === undefined) {
    return err(
      new InterpretTuffError(
        "unknown-identifier",
        FILE,
        echoInput(source),
        `no binding named "${stmt.name}" is in scope`,
        `declare "${stmt.name}" with let before assigning to it.`,
      ),
    );
  }
  if (!binding.mutable) {
    return err(
      new InterpretTuffError(
        "immutable-assignment",
        FILE,
        echoInput(source),
        `"${stmt.name}" was declared without mut`,
        `declare it as let mut ${stmt.name} = ...; to allow assignment.`,
      ),
    );
  }
  const value = evaluate(source, stmt.value, scope);
  if (!value.ok) return value;
  binding.value = value.value;
  return ok(undefined);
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
        new InterpretTuffError(
          "unknown-identifier",
          FILE,
          echoInput(source),
          `no binding named "${expr.name}" is in scope`,
          `declare "${expr.name}" with let before using it, such as let ${expr.name} = 1;`,
        ),
      );
    }
    return ok(binding.value);
  }
  if (expr.kind === "block") {
    const inner: Scope = { parent: scope, bindings: new Map() };
    for (const stmt of expr.statements) {
      const ran = runStatement(source, stmt, inner);
      if (!ran.ok) return ran;
    }
    return evaluate(source, expr.result, inner);
  }
  const left = evaluate(source, expr.left, scope);
  if (!left.ok) return left;
  const right = evaluate(source, expr.right, scope);
  if (!right.ok) return right;
  return apply(expr.op, left.value, right.value, source);
}
