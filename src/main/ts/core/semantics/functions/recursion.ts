// Recursion. The fns of a run, which are adjacent fn declarations with different names, may call themselves and each other.
// The check finds each run as it walks, and the later stages look the run up by its first statement.
import { ExprKind, StatementKind, TypeKind, type FnStatement, type Statement } from "../../syntax/base/ast.ts";
import { droppedBy } from "../types/drop-keys.ts";

/** A run of fn declarations. */
export interface Run {
  readonly members: readonly FnStatement[];
  /** The members that are called at or before their own place, so they are declared before the run is walked. */
  readonly ahead: readonly FnStatement[];
  /** The names called that way whose fn has no declared return type, which such a call needs. */
  readonly untyped: readonly string[];
}

const starts = new WeakMap<Statement, Run>();
const members = new WeakSet<Statement>();

/** The run that stmt starts, when it was found by findRun. */
export function runStarting(stmt: Statement): Run | undefined {
  return starts.get(stmt);
}

/** Whether a fn has what a call needs before its body is checked. A drop ends its value once, so it never calls itself. */
function declaresResult(stmt: FnStatement): boolean {
  return stmt.returnType.kind !== TypeKind.Inferred && stmt.thisResult !== true;
}

function mayRecur(stmt: FnStatement): boolean {
  return stmt.drops === undefined && droppedBy(stmt) === undefined && stmt.methodValue !== true && stmt.body.kind !== ExprKind.Host;
}

/** Adds the names that a tree calls or reads, at any depth. */
export function collectCalled(node: unknown, names: Set<string>, seen: Set<object> = new Set()): void {
  if (typeof node !== "object" || node === null || seen.has(node)) return;

  seen.add(node);
  if ("kind" in node && (node.kind === ExprKind.Call || node.kind === ExprKind.Identifier) && "name" in node && typeof node.name === "string" && !("receiver" in node && node.receiver !== undefined)) names.add(node.name);
  for (const child of Object.values(node)) collectCalled(child, names, seen);
}

/** The fns from index on, up to a statement that is not a fn or a name that the run already has. */
function fnsFrom(statements: readonly Statement[], index: number): readonly FnStatement[] {
  const found = new Map<string, FnStatement>();
  for (const stmt of statements.slice(index)) {
    if (stmt.kind !== StatementKind.Fn || found.has(stmt.name)) break;

    found.set(stmt.name, stmt);
  }

  return [...found.values()];
}

/** The run that starts at index. Undefined when the statement there starts none. */
export function findRun(statements: readonly Statement[], index: number): Run | undefined {
  const first = statements[index];
  if (first === undefined) return undefined;

  const known = starts.get(first);
  if (known !== undefined) return known;
  if (first.kind !== StatementKind.Fn || members.has(first)) return undefined;

  const run = fnsFrom(statements, index);
  const early = new Set<string>();
  run.forEach((member, at) => {
    const called = new Set<string>();
    collectCalled(member.body, called);
    for (const later of run.slice(at)) {
      if (called.has(later.name)) early.add(later.name);
    }
  });

  const reached = run.filter((member) => early.has(member.name) && mayRecur(member));
  const found: Run = {
    members: run,
    ahead: reached.filter(declaresResult),
    untyped: reached.filter((member) => !declaresResult(member)).map((member) => member.name),
  };
  starts.set(first, found);
  for (const member of run) members.add(member);

  return found;
}
