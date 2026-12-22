import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../diagnostics/result.ts";
import { Operator } from "./tokenize.ts";
import {
  ExprKind,
  StatementKind,
  type AssignDerefStatement,
  type Expr,
  type LetRefStatement,
  type Statement,
} from "./parse-expr.ts";

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

/** How a binding is used. "value" holds its own number; "shared" and "mutable" are references. */
export enum ReferenceKind {
  Value = "value",
  Shared = "shared",
  Mutable = "mutable",
}

/**
 * The one mutable value in the evaluator. Assignment must update a binding
 * in place, and the binding is shared by every scope that can see it.
 */
export interface MutableCell {
  kind: ValueKind;
  value: bigint;
}

/** The type of a value. Booleans are stored as 1 for true and 0 for false. */
export enum ValueKind {
  Number = "number",
  Boolean = "boolean",
}

/** A value and its type, as returned by evaluate. */
export interface Typed {
  readonly kind: ValueKind;
  readonly value: bigint;
}

/** A named number. Only a mutable binding may be assigned after its let. */
// eslint-disable-next-line functional/type-declaration-immutability -- the cell is the shared storage that assignment updates in place
export interface ValueBinding {
  readonly mutable: boolean;
  readonly cell: MutableCell;
  readonly reference: ReferenceKind.Value;
}

/**
 * A reference to target, which may itself be a reference. cell is the cell of
 * the number at the end of the chain, so reads and writes see later changes.
 */
// eslint-disable-next-line functional/type-declaration-immutability -- the cell is the shared storage that assignment updates in place
export interface ReferenceBinding {
  readonly mutable: boolean;
  readonly cell: MutableCell;
  readonly reference: ReferenceKind.Shared | ReferenceKind.Mutable;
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
        InterpretTuffReason.TooLarge,
        FILES.evaluate,
        echoInput(source),
        `result ${value} is outside the safe integer range of ±${Number.MAX_SAFE_INTEGER}`,
        `keep every intermediate result within ±${Number.MAX_SAFE_INTEGER}.`,
      ),
    );
  }

  return ok(value);
}

function typeMismatch(source: string, cause: string, fix: string): InterpretTuffError {
  return interpretError(InterpretTuffReason.TypeMismatch, FILES.evaluate, echoInput(source), cause, fix);
}

function checkSameType(
  source: string, target: string, cell: MutableCell, value: Typed,
): InterpretTuffError | undefined {
  if (cell.kind === value.kind) return undefined;

  return typeMismatch(source, `${target} holds a ${cell.kind}, but the new value is a ${value.kind}`, `assign a value of type ${cell.kind}, or declare a new name with let.`);
}

function arithmetic(
  op: Operator,
  left: bigint,
  right: bigint,
  source: string,
): Result<bigint, InterpretTuffError> {
  switch (op) {
    case Operator.Plus:
      return checked(left + right, source);
    case Operator.Minus:
      return checked(left - right, source);
    case Operator.Times:
      return checked(left * right, source);
    case Operator.Divide:
      if (right === 0n) {
        return err(
          interpretError(
            InterpretTuffReason.DivisionByZero,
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
    InterpretTuffReason.ReferenceMisuse,
    FILES.evaluate,
    echoInput(source),
    cause,
    fix,
  );
}

/** Builds an unknown-identifier error for a name that is not in scope. */
function unknownName(source: string, name: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.UnknownIdentifier,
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
  if (binding.reference === ReferenceKind.Value) {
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
        InterpretTuffReason.ImmutableAssignment,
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
    reference: stmt.writable ? ReferenceKind.Mutable : ReferenceKind.Shared,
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
  if (holder.reference === ReferenceKind.Shared) {
    return err(
      interpretError(
        InterpretTuffReason.ImmutableAssignment,
        FILES.evaluate,
        echoInput(source),
        `the * chain on "${stmt.name}" reaches a shared reference, which cannot be written through`,
        `bind the shared reference in this chain with &mut instead of &, so the write is allowed.`,
      ),
    );
  }
  if (place.reference !== ReferenceKind.Value) {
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

  const mismatch = checkSameType(
    source,
    `the value reached through ${"*".repeat(stmt.levels)}${stmt.name}`,
    place.cell,
    value.value,
  );
  if (mismatch !== undefined) return err(mismatch);

  place.cell.value = value.value.value;
  return ok(scope);
}

/** Runs one statement and returns the scope the statements after it see. */
function runStatement(
  source: string,
  stmt: Statement,
  scope: Scope,
): Result<Scope, InterpretTuffError> {
  if (stmt.kind === StatementKind.Expression) {
    const value = evaluate(source, stmt.value, scope);
    if (!value.ok) return value;

    return ok(scope);
  }
  if (stmt.kind === StatementKind.Block) {
    const inner = runStatements(source, stmt.statements, {
      parent: scope,
      bindings: new Map(),
    });
    if (!inner.ok) return inner;

    return ok(scope);
  }
  if (stmt.kind === StatementKind.Let) {
    const value = evaluate(source, stmt.value, scope);
    if (!value.ok) return value;

    const bindings = new Map(scope.bindings);
    bindings.set(stmt.name, {
      mutable: stmt.mutable,
      cell: { kind: value.value.kind, value: value.value.value },
      reference: ReferenceKind.Value,
    });
    return ok({ parent: scope.parent, bindings });
  }
  if (stmt.kind === StatementKind.LetRef) {
    return runLetRef(source, stmt, scope);
  }
  if (stmt.kind === StatementKind.AssignDeref) {
    return runAssignDeref(source, stmt, scope);
  }

  const binding = lookup(scope, stmt.name);
  if (binding === undefined) {
    return err(
      interpretError(
        InterpretTuffReason.UnknownIdentifier,
        FILES.evaluate,
        echoInput(source),
        `no binding named "${stmt.name}" is in scope`,
        `declare "${stmt.name}" with let before assigning to it.`,
      ),
    );
  }
  if (binding.reference !== ReferenceKind.Value) {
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
        InterpretTuffReason.ImmutableAssignment,
        FILES.evaluate,
        echoInput(source),
        `"${stmt.name}" was declared without mut`,
        `declare it as let mut ${stmt.name} = ...; to allow assignment.`,
      ),
    );
  }

  const value = evaluate(source, stmt.value, scope);
  if (!value.ok) return value;

  const mismatch = checkSameType(source, stmt.name, binding.cell, value.value);
  if (mismatch !== undefined) return err(mismatch);

  binding.cell.value = value.value.value;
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
): Result<Typed, InterpretTuffError> {
  if (expr.kind === ExprKind.Literal) {
    const number = checked(expr.value, source);
    if (!number.ok) return number;

    return ok({ kind: ValueKind.Number, value: number.value });
  }
  if (expr.kind === ExprKind.Boolean) {
    return ok({ kind: ValueKind.Boolean, value: expr.value ? 1n : 0n });
  }
  if (expr.kind === ExprKind.Identifier) {
    const binding = lookup(scope, expr.name);
    if (binding === undefined) {
      return err(
        interpretError(
          InterpretTuffReason.UnknownIdentifier,
          FILES.evaluate,
          echoInput(source),
          `no binding named "${expr.name}" is in scope`,
          `declare "${expr.name}" with let before using it, such as let ${expr.name} = 1;`,
        ),
      );
    }

    if (binding.reference !== ReferenceKind.Value) {
      return err(
        misuse(
          source,
          `"${expr.name}" is a reference, not a number`,
          `read the value it refers to with *${expr.name}.`,
        ),
      );
    }

    return ok({ kind: binding.cell.kind, value: binding.cell.value });
  }
  if (expr.kind === ExprKind.Deref) {
    const binding = lookup(scope, expr.name);
    if (binding === undefined) {
      return err(unknownName(source, expr.name));
    }

    const resolved = resolveDeref(source, expr.name, binding, expr.levels);
    if (!resolved.ok) return resolved;

    const { place } = resolved.value;
    if (place.reference !== ReferenceKind.Value) {
      return err(
        misuse(
          source,
          `the * chain on "${expr.name}" ends at a reference, not a number`,
          `add one more * to reach the number, such as ${"*".repeat(expr.levels + 1)}${expr.name}.`,
        ),
      );
    }

    return ok({ kind: place.cell.kind, value: place.cell.value });
  }
  if (expr.kind === ExprKind.Block) {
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

  if (left.value.kind === ValueKind.Boolean || right.value.kind === ValueKind.Boolean) {
    return err(
      typeMismatch(
        source,
        "a boolean is used with an arithmetic operator, where a number is required",
        "use numbers with + - * /, such as 1 + 1; a boolean can only be stored, borrowed, or returned.",
      ),
    );
  }

  const result = arithmetic(expr.op, left.value.value, right.value.value, source);
  if (!result.ok) return result;

  return ok({ kind: ValueKind.Number, value: result.value });
}
