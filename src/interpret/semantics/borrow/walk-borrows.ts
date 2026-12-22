// The move check's walk of the expressions that create or pass on references.
import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../../diagnostics/result.ts";
import { kindOf } from "../check.ts";
import { signatureKey, signatureOf } from "../functions.ts";
import {
  type Entry,
  type Flow,
  declare,
  isAggregate,
  kindsOf,
  loansOf,
  usable,
  withEvent,
  withHolder,
  withResult,
  storedIn,
} from "./flow.ts";
import { kindOfType } from "../types/type-test.ts";
import {
  externalOwner,
  holdsMutRef,
  holdsRef,
  loansOfKind,
  paramOfExternal,
  unionLoans,
  NO_LOANS,
  type Loans,
} from "./loans.ts";
import {
  EventKind,
  borrowConflicts,
  outlives,
  type AccessEvent,
  type Borrower,
} from "./borrow-conflicts.ts";
import { isRefKind, isStructKind, type Kind } from "../types/kinds.ts";
import type { CallExpr, Expr, FnStatement, RefExpr } from "../../syntax/ast.ts";

/** Walks an expression, as walkExpr does in moves.ts. Passed in so the two modules do not import each other. */
export type Walk = (source: string, expr: Expr, flow: Flow, moving: boolean) => Result<Flow, InterpretTuffError>;

/** The holders that borrow the binding with this id now. */
function borrowersOf(flow: Flow, id: number): readonly Borrower[] {
  return [...flow.holders].flatMap(([holder, { name, loans }]): readonly Borrower[] => {
    const writable = loans.get(id);
    return writable === undefined ? [] : [{ id: holder, name, writable }];
  });
}

/** An access to the binding with this id, recorded with the borrows that are visible at it. */
export function accessAt(flow: Flow, name: string, id: number, write: boolean, moving: boolean): AccessEvent {
  return { kind: EventKind.Access, name, write, moving, borrowers: borrowersOf(flow, id) };
}

/**
 * The error for a use of a moved name. path is the moved path: "" for the whole value, or
 * the path of a part such as "1" or "0.x", whose fix reassigns that part. noun says what
 * the name holds.
 */
export function useAfterMove(source: string, name: string, path: string, through: boolean, noun = "array"): InterpretTuffError {
  const example = noun === "struct" ? "Name { ... }" : "[1]";
  if (through) {
    return interpretError(
      InterpretTuffReason.UseAfterMove,
      FILES.moves,
      echoInput(source),
      `${echoInput(name)} refers to ${noun === "array" ? "an" : "a"} ${noun} that was moved, so the reference cannot be used`,
      `give ${echoInput(name)} a new value with let mut, such as ${echoInput(name)} = ${example};, or stop using it after the move.`,
    );
  }
  if (path === "") {
    return interpretError(
      InterpretTuffReason.UseAfterMove,
      FILES.moves,
      echoInput(source),
      `${echoInput(name)} was moved, so its ${noun} cannot be used until it is given a new value`,
      `give ${echoInput(name)} a new value with let mut, such as ${echoInput(name)} = ${example};, or stop using it after the move.`,
    );
  }

  const indexes = path.split(".").map((part) => (/^[0-9]+$/.test(part) ? `[${part}]` : `.${part}`)).join("");
  return interpretError(
    InterpretTuffReason.UseAfterMove,
    FILES.moves,
    echoInput(source),
    `${echoInput(name)}${indexes} was moved out of ${echoInput(name)}, so ${echoInput(name)} cannot be used until ${echoInput(name)}${indexes} is given a new value`,
    `give ${echoInput(name)}${indexes} a new value, such as ${echoInput(name)}${indexes} = ...;, which makes ${echoInput(name)} usable again, or stop using ${echoInput(name)} after the move.`,
  );
}

/** The first moved path of a binding. The caller has checked that the set is not empty. */
export function firstPath(paths: ReadonlySet<string> | undefined): string {
  return [...(paths ?? [])][0] ?? "";
}

/** What a binding of this kind holds, for a message. */
export function nounFor(kind: Kind | undefined): string {
  return kind !== undefined && isStructKind(kind) ? "struct" : "array";
}

/** The error when a name cannot be used because its value was moved, or a value it refers to was. */
export function accessProblem(source: string, name: string, entry: Entry, flow: Flow): InterpretTuffError | undefined {
  if (!usable(flow, entry.id)) return useAfterMove(source, name, firstPath(flow.moved.get(entry.id)), false, nounFor(entry.kind));

  const gone = [...loansOf(flow, entry.id).keys()].find((owner) => !usable(flow, owner));
  if (gone === undefined) return undefined;

  const borrowed = [...flow.scope.values()].find((other) => other.id === gone);
  return useAfterMove(source, name, "", true, nounFor(borrowed?.kind));
}

/** Walks the index expressions of a target, which are read and not moved. */
export function walkIndexes(source: string, indexes: readonly Expr[], flow: Flow, walk: Walk): Result<Flow, InterpretTuffError> {
  let current = flow;
  for (const index of indexes) {
    const next = walk(source, index, current, false);
    if (!next.ok) return next;

    current = next.value;
  }

  return ok(current);
}

/**
 * Walks &[mut] NAME[index]... . The value borrows the name and whatever the name borrows.
 * Indexing through a reference borrows only what the reference points to.
 */
export function walkRef(source: string, expr: RefExpr, flow: Flow, walk: Walk): Result<Flow, InterpretTuffError> {
  const entry = flow.scope.get(expr.name);
  if (entry === undefined) return ok(withResult(flow, NO_LOANS));

  const problem = accessProblem(source, expr.name, entry, flow);
  if (problem !== undefined) return err(problem);

  const indexed = walkIndexes(source, expr.indexes, flow, walk);
  if (!indexed.ok) return indexed;

  const current = withEvent(indexed.value, { kind: EventKind.Use, id: entry.id });
  const seen = withEvent(current, accessAt(current, expr.name, entry.id, false, false));
  const held = loansOf(seen, entry.id);
  const through = expr.indexes.length > 0 && entry.kind !== undefined && isRefKind(entry.kind);

  return ok(withResult(seen, through ? held : unionLoans([new Map([[entry.id, expr.writable]]), held])));
}

/** The expressions walked in order, and what the value of each one borrows. */
// eslint-disable-next-line functional/type-declaration-immutability -- the flow is copied at each step, never mutated in place
interface Parts {
  readonly flow: Flow;
  readonly loans: readonly Loans[];
}

/**
 * Walks values that are kept side by side, such as the elements of an array. Each one is
 * stored, so each one moves, and what it borrows stays borrowed until all of them are walked.
 */
function walkParts(source: string, parts: readonly Expr[], flow: Flow, walk: Walk): Result<Parts, InterpretTuffError> {
  let current = flow;
  let loans: readonly Loans[] = [];
  let held: readonly number[] = [];
  for (const part of parts) {
    const next = walk(source, part, current, true);
    if (!next.ok) return next;

    current = next.value;
    loans = [...loans, current.result];
    if (current.result.size === 0) continue;

    held = [...held, current.next];
    current = { ...withHolder(current, current.next, "a temporary value", current.result), next: current.next + 1 };
  }

  for (const id of held) current = withEvent(current, { kind: EventKind.Use, id });

  return ok({ flow: current, loans });
}

/** Walks the elements of an array or the fields of a struct. The value borrows what any of them does. */
export function walkElements(source: string, elements: readonly Expr[], flow: Flow, walk: Walk): Result<Flow, InterpretTuffError> {
  const parts = walkParts(source, elements, flow, walk);
  if (!parts.ok) return parts;

  return ok(withResult(parts.value.flow, unionLoans(parts.value.loans)));
}

/**
 * Walks a call. A returned value that holds a reference borrows from every argument, and from
 * what the function captured. A &mut argument to a place that holds references may receive any of them.
 */
export function walkCall(source: string, expr: CallExpr, flow: Flow, walk: Walk): Result<Flow, InterpretTuffError> {
  const parts = walkParts(source, expr.args, flow, walk);
  if (!parts.ok) return parts;

  let current = parts.value.flow;
  const declared = current.scope.get(signatureKey(expr.name));
  if (declared?.signature === undefined) return ok(withResult(current, unionLoans(parts.value.loans)));

  current = withEvent(current, { kind: EventKind.Use, id: declared.id });
  const all = unionLoans([...parts.value.loans, loansOf(current, declared.id)]);
  for (const [index, type] of declared.signature.params.entries()) {
    const kind = kindOfType(type);
    if (!isRefKind(kind) || !kind.writable || !holdsRef(kind.referent)) continue;

    const owners = [...(parts.value.loans[index] ?? NO_LOANS)].filter(([, writable]) => writable).map(([owner]) => owner);
    current = storedIn(current, owners, all);
  }

  return ok(withResult(current, loansOfKind(kindOfType(declared.signature.result), all)));
}

/** The flow inside a function: its parameters are new bindings, and their references point to what the caller owns. */
function withParams(stmt: FnStatement, flow: Flow): Flow {
  let inside = flow;
  for (const param of stmt.params) {
    const kind: Kind = kindOfType(param.type);
    if (!holdsRef(kind)) {
      inside = declare(inside, param.name, kind, NO_LOANS);
      continue;
    }

    const external = externalOwner(inside.next);
    inside = withHolder(inside, external, `the argument ${echoInput(param.name)}`, NO_LOANS);
    inside = declare(inside, param.name, kind, new Map([[external, holdsMutRef(kind)]]));
  }

  return inside;
}

/** Whether an owner is declared by the function whose parameters begin at the mark, or stands for one of them. */
function isOwn(owner: number, mark: number): boolean {
  return owner >= mark || (owner < 0 && paramOfExternal(owner) >= mark);
}

/**
 * The error for a reference that a function's body would leave behind: one to a local in the
 * result or in a holder outside, or one from an argument in a variable outside.
 */
function bodyEscape(source: string, body: Flow, mark: number): InterpretTuffError | undefined {
  const local = [...body.result.keys()].find((owner) => owner >= mark);
  if (local !== undefined) return outlives(source, "the result of a function", body.holders.get(local)?.name ?? "a local");

  for (const [id, holder] of body.holders) {
    if (id >= mark) continue;

    const gone = [...holder.loans.keys()].find((owner) => (id < 0 ? owner >= mark : isOwn(owner, mark)));
    if (gone !== undefined) return outlives(source, holder.name, body.holders.get(gone)?.name ?? "a local");
  }

  return undefined;
}

/**
 * Walks a function's body once, with its parameters as new bindings, and records its
 * signature. The body runs only when called, so what it moves stays inside it. What it
 * stores in outer variables stays, and what its result borrows from them is recorded.
 */
export function walkFn(source: string, stmt: FnStatement, flow: Flow, walk: Walk): Result<Flow, InterpretTuffError> {
  const mark = flow.next;
  const body = walk(source, stmt.body, withParams(stmt, flow), true);
  if (!body.ok) return body;

  const conflict = borrowConflicts(source, body.value.events.slice(flow.events.length));
  if (conflict !== undefined) return err(conflict);

  const result = withResult(body.value, loansOfKind(kindOfType(stmt.returnType), body.value.result));
  const escape = bodyEscape(source, result, mark);
  if (escape !== undefined) return err(escape);

  const holders = new Map([...flow.holders].map(([id]) => [id, result.holders.get(id) ?? { name: "", loans: NO_LOANS }]));
  const captured = new Map([...result.result].filter(([owner]) => !isOwn(owner, mark)));

  return ok(declare({ ...flow, holders, next: result.next }, signatureKey(stmt.name), undefined, captured, signatureOf(stmt)));
}
