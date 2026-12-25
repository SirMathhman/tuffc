// Recursion. The fns of a run, which are adjacent fn declarations with different names, may call themselves and each other,
// and so may the methods of a run of out fns. The check finds each run as it walks, and the later stages look the run up by
// its first statement.
import { ExprKind, StatementKind, TypeKind, type FnStatement, type OutFnStatement, type Statement } from "../../syntax/base/ast.ts";
import { droppedBy } from "../types/drop-keys.ts";

/** A run of declarations. */
export interface Run<S> {
  readonly members: readonly S[];
  /** The members that are called at or before their own place, so they are declared before the run is walked. */
  readonly ahead: readonly S[];
  /** The names called that way whose fn has no declared return type, which such a call needs. */
  readonly untyped: readonly string[];
}

/** A statement that declares a fn or a method. */
type Member = FnStatement | OutFnStatement;

const fnRuns = new WeakMap<Statement, Run<FnStatement>>();
const methodRuns = new WeakMap<Statement, Run<OutFnStatement>>();
const members = new WeakSet<Statement>();

/** The run of fns that stmt starts, when it was found. */
export function runStarting(stmt: Statement): Run<FnStatement> | undefined {
  return fnRuns.get(stmt);
}

/** The run of out fns that stmt starts, when it was found. */
export function methodRunStarting(stmt: Statement): Run<OutFnStatement> | undefined {
  return methodRuns.get(stmt);
}

/** Whether a fn has what a call needs before its body is checked. */
function declaresResult(stmt: Member): boolean {
  if (stmt.thisResult === true) return false;

  return stmt.kind === StatementKind.OutFn ? stmt.returnType !== undefined : stmt.returnType.kind !== TypeKind.Inferred;
}

/** Whether a fn may call itself. A drop ends its value once, so it never does. */
function mayRecur(stmt: Member): boolean {
  if (stmt.kind === StatementKind.OutFn) return stmt.name !== "drop";

  return stmt.drops === undefined && droppedBy(stmt) === undefined && stmt.methodValue !== true && stmt.body.kind !== ExprKind.Host;
}

/** Adds the names that a tree calls or reads, at any depth. */
export function collectCalled(node: unknown, names: Set<string>, seen: Set<object> = new Set()): void {
  if (typeof node !== "object" || node === null || seen.has(node)) return;

  seen.add(node);
  if ("kind" in node && (node.kind === ExprKind.Call || node.kind === ExprKind.Identifier) && "name" in node && typeof node.name === "string") names.add(node.name);
  for (const child of Object.values(node)) collectCalled(child, names, seen);
}

/** The members of a kind from the start of statements, up to a statement that is not one or a name that the run already has. */
function leading<S extends Member>(statements: readonly Statement[], is: (stmt: Statement) => stmt is S): readonly S[] {
  const found = new Map<string, S>();
  for (const stmt of statements) {
    if (!is(stmt) || found.has(stmt.name)) break;

    found.set(stmt.name, stmt);
  }

  return [...found.values()];
}

function runOf<S extends Member>(run: readonly S[]): Run<S> {
  const early = new Set<string>();
  run.forEach((member, at) => {
    const called = new Set<string>();
    collectCalled(member.body, called);
    for (const later of run.slice(at)) {
      if (called.has(later.name)) early.add(later.name);
    }
  });

  for (const member of run) members.add(member);

  const reached = run.filter((member) => early.has(member.name) && mayRecur(member));
  return {
    members: run,
    ahead: reached.filter(declaresResult),
    untyped: reached.filter((member) => !declaresResult(member)).map((member) => member.name),
  };
}

function isFn(stmt: Statement): stmt is FnStatement {
  return stmt.kind === StatementKind.Fn;
}

function isOutFn(stmt: Statement): stmt is OutFnStatement {
  return stmt.kind === StatementKind.OutFn;
}

/** Records the run that starts at index, when the statement there starts one that has not been found. */
export function findRun(statements: readonly Statement[], index: number): void {
  const first = statements[index];
  if (first === undefined || members.has(first)) return;

  if (isFn(first)) fnRuns.set(first, runOf(leading(statements.slice(index), isFn)));
  if (isOutFn(first)) methodRuns.set(first, runOf(leading(statements.slice(index), isOutFn)));
}
