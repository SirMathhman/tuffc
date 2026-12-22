import {
  FILES,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../diagnostics/result.ts";
import type { Operator } from "./tokenize.ts";
import type {
  AssignDerefStatement,
  Expr,
  LetRefStatement,
  Statement,
} from "./parse-expr.ts";

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

/**
 * The one mutable value in the evaluator. Assignment must update a binding
 * in place, and the binding is shared by every scope that can see it.
 */
export interface MutableCell {
  value: bigint;
}

/** A named number. Only a mutable binding may be assigned after its let. */
// eslint-disable-next-line functional/type-declaration-immutability -- the cell is the shared storage that assignment updates in place
export interface ValueBinding {
  readonly mutable: boolean;
  readonly cell: MutableCell;
  readonly reference: "value";
}

/**
 * A reference to target, which may itself be a reference. cell is the cell of
 * the number at the end of the chain, so reads and writes see later changes.
 */
// eslint-disable-next-line functional/type-declaration-immutability -- the cell is the shared storage that assignment updates in place
export interface ReferenceBinding {
  readonly mutable: boolean;
  readonly cell: MutableCell;
  readonly reference: "shared" | "mutable";
  readonly target: Binding;
}

// eslint-disable-next-line functional/type-declaration-immutability -- the bindings hold shared cells that assignment updates in place
export type Binding = ValueBinding | ReferenceBinding;

/** The reference that a * marks dereference, and the binding it points to. */
// eslint-disable-next-line functional/type-declaration-immutability -- the places hold shared cells that assignment updates in place
interface Resolved {
  readonly holder: ReferenceBinding;
  readonly place: Binding;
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

/** Builds a reference-misuse error for a reference used where a number or a plain name is needed. */
function misuse(
  source: string,
  cause: string,
  fix: string,
): InterpretTuffError {
  return interpretError(
    "reference-misuse",
    FILES.evaluate,
    echoInput(source),
    cause,
    fix,
  );
}

/** Builds an unknown-identifier error for a name that is not in scope. */
function unknownName(source: string, name: string): InterpretTuffError {
  return interpretError(
    "unknown-identifier",
    FILES.evaluate,
    echoInput(source),
    `no binding named "${name}" is in scope`,
    `declare "${name}" with let before using it, such as let ${name} = 1;`,
  );
}

/**
 * Follows levels of * from a binding. Each level must pass through a
 * reference. The result is the last reference and the binding it points to.
 */
function resolveDeref(
  source: string,
  name: string,
  binding: Binding,
  levels: number,
): Result<Resolved, InterpretTuffError> {
  if (binding.reference === "value") {
    return err(
      misuse(
        source,
        `the * chain on "${name}" reaches a value that is not a reference, so it cannot be dereferenced`,
        `remove a * from the chain, or bind a reference with let ${name} = &x; first.`,
      ),
    );
  }
  if (levels === 1) return ok({ holder: binding, place: binding.target });

  return resolveDeref(source, name, binding.target, levels - 1);
}

/** Runs let NAME = &[mut] TARGET. The new name refers to TARGET, which may be a reference. */
function runLetRef(
  source: string,
  stmt: LetRefStatement,
  scope: Scope,
): Result<Scope, InterpretTuffError> {
  const target = lookup(scope, stmt.target);
  if (target === undefined) {
    return err(unknownName(source, stmt.target));
  }
  if (stmt.writable && !target.mutable) {
    return err(
      interpretError(
        "immutable-assignment",
        FILES.evaluate,
        echoInput(source),
        `"${stmt.target}" was declared without mut, so it cannot be borrowed with &mut`,
        `declare it as let mut ${stmt.target} = ...; to allow &mut ${stmt.target}.`,
      ),
    );
  }

  const bindings = new Map(scope.bindings);
  bindings.set(stmt.name, {
    mutable: stmt.mutable,
    cell: target.cell,
    reference: stmt.writable ? "mutable" : "shared",
    target,
  });
  return ok({ parent: scope.parent, bindings });
}

/**
 * Runs *NAME = expression or **NAME = expression. The reference that the last *
 * dereferences must be mutable, and the number it points to must be a value.
 */
function runAssignDeref(
  source: string,
  stmt: AssignDerefStatement,
  scope: Scope,
): Result<Scope, InterpretTuffError> {
  const binding = lookup(scope, stmt.name);
  if (binding === undefined) {
    return err(unknownName(source, stmt.name));
  }

  const resolved = resolveDeref(source, stmt.name, binding, stmt.levels);
  if (!resolved.ok) return resolved;

  const { holder, place } = resolved.value;
  if (holder.reference === "shared") {
    return err(
      interpretError(
        "immutable-assignment",
        FILES.evaluate,
        echoInput(source),
        `the * chain on "${stmt.name}" reaches a shared reference, which cannot be written through`,
        `bind the shared reference in this chain with &mut instead of &, so the write is allowed.`,
      ),
    );
  }
  if (place.reference !== "value") {
    return err(
      misuse(
        source,
        `the * chain on "${stmt.name}" ends at a reference, so a number cannot be written into it`,
        `add one more * to reach the number, such as ${"*".repeat(stmt.levels + 1)}${stmt.name} = ...;`,
      ),
    );
  }

  const value = evaluate(source, stmt.value, scope);
  if (!value.ok) return value;

  place.cell.value = value.value;
  return ok(scope);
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
      reference: "value",
    });
    return ok({ parent: scope.parent, bindings });
  }
  if (stmt.kind === "let-ref") {
    return runLetRef(source, stmt, scope);
  }
  if (stmt.kind === "assign-deref") {
    return runAssignDeref(source, stmt, scope);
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
  if (binding.reference !== "value") {
    return err(
      misuse(
        source,
        `"${stmt.name}" is a reference, which cannot be assigned directly`,
        `write through it with *${stmt.name} = ...; instead.`,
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

    if (binding.reference !== "value") {
      return err(
        misuse(
          source,
          `"${expr.name}" is a reference, not a number`,
          `read the value it refers to with *${expr.name}.`,
        ),
      );
    }

    return ok(binding.cell.value);
  }
  if (expr.kind === "deref") {
    const binding = lookup(scope, expr.name);
    if (binding === undefined) {
      return err(unknownName(source, expr.name));
    }

    const resolved = resolveDeref(source, expr.name, binding, expr.levels);
    if (!resolved.ok) return resolved;

    const { place } = resolved.value;
    if (place.reference !== "value") {
      return err(
        misuse(
          source,
          `the * chain on "${expr.name}" ends at a reference, not a number`,
          `add one more * to reach the number, such as ${"*".repeat(expr.levels + 1)}${expr.name}.`,
        ),
      );
    }

    return ok(place.cell.value);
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
