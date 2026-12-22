// The move check's walk of the expressions that create or pass on references.
import { typeArgsOf } from "../calls/infer-type-args.ts";
import {
  FILES,
  InterpretTuffReason,
  interpretError,
  type InterpretTuffError,
  echoInput,
} from "../../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../../diagnostics/result.ts";
import { kindOf } from "../checking/check.ts";
import { bindTypes, substitute } from "../../syntax/types/instantiate.ts";
import { variableKind } from "../calls/signature.ts";
import { plainCallOnHeld } from "../calls/check-call.ts";
import { signatureKey, signatureOf } from "../calls/signature.ts";
import {
  type Entry,
  type Flow,
  accessAt,
  declare,
  declareEntry,
  sameLoans,
  type Holder,
  kindsOf,
  loansOf,
  usable,
  withEvent,
  withHolder,
  withResult,
  storedIn,
} from "./flow.ts";
import { joinExits } from "./walk-yield.ts";
import { kindOfType } from "../types/type-test.ts";
import { droppedStructOf, eqStructOf, structDropKey, structEqKey } from "../struct-equality.ts";
import {
  externalOwner,
  holdsMutRef,
  holdsRef,
  loansOfKind,
  unionLoans,
  NO_LOANS,
  type Loans,
} from "./loans.ts";
import {
  EventKind,
  borrowConflicts,
  outlives,
} from "./borrow-conflicts.ts";
import { isOwn, replay, summarize } from "./summaries.ts";
import { isFnKind, isRefKind, isStructKind, type Kind } from "../types/kinds.ts";
import { FnMode } from "../../syntax/ast-kinds.ts";
import { captures } from "../fn-values/fn-mode.ts";
import { writesThrough } from "../writes.ts";
import { movedReads } from "../drop/move-reads.ts";
import { ExprKind, TypeKind, type CallExpr, type Expr, type FnStatement, type LambdaExpr, type OutFnStatement, type RefExpr } from "../../syntax/ast.ts";

/** Walks an expression, as walkExpr does in moves.ts. Passed in so the two modules do not import each other. */
export type Walk = (source: string, expr: Expr, flow: Flow, moving: boolean) => Result<Flow, InterpretTuffError>;

/**
 * The error for a use of a moved name. path is the moved path: "" for the whole value, or
 * the path of a part such as "1" or "0.x", whose fix reassigns that part. noun says what
 * the name holds.
 */
export function useAfterMove(source: string, name: string, path: string, through: boolean, noun = "array", field = false): InterpretTuffError {
  if (field && path === "" && !through) {
    return interpretError(
      InterpretTuffReason.UseAfterMove,
      FILES.moves,
      echoInput(source),
      `${echoInput(name)} was moved, but an out fn reads it, so it is a field of the struct that cannot be moved`,
      "an out fn reads the name as a field of its struct, which the struct keeps while it lives, so moving the name would leave the field empty.",
      `read ${echoInput(name)} in place instead of moving it, since an out fn reads it as a field.`,
    );
  }

  const example = noun === "struct" ? "Name { ... }" : noun === "function value" ? "<another function value>" : "[1]";
  if (through) {
    return interpretError(
      InterpretTuffReason.UseAfterMove,
      FILES.moves,
      echoInput(source),
      `${echoInput(name)} refers to ${noun === "array" ? "an" : "a"} ${noun} that was moved, so the reference cannot be used`,
      "the reference points into a value that was moved out, so reading it would read a value that no longer exists.",
      `give ${echoInput(name)} a new value with let mut, such as ${echoInput(name)} = ${example};, or stop using it after the move.`,
    );
  }
  if (path === "") {
    return interpretError(
      InterpretTuffReason.UseAfterMove,
      FILES.moves,
      echoInput(source),
      `${echoInput(name)} was moved, so its ${noun} cannot be used until it is given a new value`,
      "the whole value was moved out of its name, so the name holds nothing usable until it is given a new value.",
      `give ${echoInput(name)} a new value with let mut, such as ${echoInput(name)} = ${example};, or stop using it after the move.`,
    );
  }

  const indexes = path.split(".").map((part) => (/^[0-9]+$/.test(part) ? `[${part}]` : `.${part}`)).join("");
  return interpretError(
    InterpretTuffReason.UseAfterMove,
    FILES.moves,
    echoInput(source),
    `${echoInput(name)}${indexes} was moved out of ${echoInput(name)}, so ${echoInput(name)} cannot be used until ${echoInput(name)}${indexes} is given a new value`,
    "a part of the value was moved out, and that part is not usable until it is given a new value.",
    `give ${echoInput(name)}${indexes} a new value, such as ${echoInput(name)}${indexes} = ...;, which makes ${echoInput(name)} usable again, or stop using ${echoInput(name)} after the move.`,
  );
}

/** The first moved path of a binding. The caller has checked that the set is not empty. */
export function firstPath(paths: ReadonlySet<string> | undefined): string {
  return [...(paths ?? [])][0] ?? "";
}

/** What a binding of this kind holds, for a message. */
export function nounFor(kind: Kind | undefined): string {
  if (isFnKind(kind)) return "function value";

  return kind !== undefined && isStructKind(kind) ? "struct" : "array";
}

/** The error when a name cannot be used because its value was moved, or a value it refers to was. */
export function accessProblem(source: string, name: string, entry: Entry, flow: Flow): InterpretTuffError | undefined {
  if (!usable(flow, entry.id)) return useAfterMove(source, name, firstPath(flow.moved.get(entry.id)), false, nounFor(entry.kind), entry.out === true);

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
  const seen = withEvent(current, accessAt(current, expr.name, entry.id, false, false, expr.writable));
  const held = loansOf(seen, entry.id);
  const through = expr.indexes.length > 0 && entry.kind !== undefined && isRefKind(entry.kind);

  return ok(withResult(seen, through ? held : unionLoans([new Map([[entry.id, expr.writable]]), held])));
}

/**
 * Walks a closure where it is written. Each name it sees from outside is accessed now, as a reference to it would be, and
 * the closure keeps a loan on each one until its last use. A name that was moved is an error here.
 */
export function walkLambda(source: string, expr: LambdaExpr, flow: Flow): Result<Flow, InterpretTuffError> {
  const writes = writesThrough(expr.body, (callee) => flow.scope.get(signatureKey(callee))?.signature?.assigns);
  let current = flow;
  const loans: Loans[] = [];
  for (const [name, writable] of captures(expr.params.map((param) => param.name), expr.body, writes)) {
    const entry = current.scope.get(name);
    if (entry === undefined) continue;

    const problem = accessProblem(source, name, entry, current);
    if (problem !== undefined) return err(problem);

    current = withEvent(current, { kind: EventKind.Use, id: entry.id });
    current = withEvent(current, accessAt(current, name, entry.id, writable, false, false));
    loans.push(new Map([[entry.id, writable]]));
  }

  return ok(withResult(current, unionLoans(loans)));
}

/**
 * Walks a declared fn used as a value. The value keeps the loans that the fn body makes on the names outside it, as a
 * closure does, so each of those names is accessed now.
 */
export function walkFnName(source: string, name: string, flow: Flow): Result<Flow, InterpretTuffError> {
  const declared = flow.scope.get(signatureKey(name));
  if (declared?.summary === undefined) return ok(withResult(flow, NO_LOANS));

  let current = flow;
  const loans: Loans[] = [];
  for (const access of declared.summary.accesses) {
    if (access.moving) continue;
    if (!usable(current, access.owner)) return err(useAfterMove(source, access.name, "", false, "value"));

    current = withEvent(current, { kind: EventKind.Use, id: access.owner });
    current = withEvent(current, accessAt(current, access.name, access.owner, access.write, false, false));
    loans.push(new Map([[access.owner, access.write]]));
  }

  return ok(withResult(current, unionLoans(loans)));
}

/** The expressions walked in order, and what the value of each one borrows. */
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

/** The writable owners among the loans: the holders that a write through a &mut reference can reach. */
function writableOwners(loans: Loans): readonly number[] {
  return [...loans].filter(([, writable]) => writable).map(([owner]) => owner);
}

/**
 * Walks a call, which does again what the body does to outer names. A returned value that holds
 * a reference borrows from every argument, and from what the function captured or uses. A &mut
 * reference anywhere in an argument may receive any of them.
 */
export function walkCall(source: string, expr: CallExpr, flow: Flow, walk: Walk): Result<Flow, InterpretTuffError> {
  // NAME.f(...) to a plain fn is walked as the plain call it stands for, so a struct receiver moves into it.
  const plain = expr.receiver === undefined ? undefined : plainCallOnHeld(expr, kindsOf(flow));
  if (plain !== undefined) {
    // A fn whose receiver is taken by value moves the struct NAME holds.
    const takesValue = flow.scope.get(signatureKey(plain.name))?.signature?.params[0]?.kind === TypeKind.Struct;
    if (takesValue) movedReads.add(expr);

    return walkCall(source, plain, flow, walk);
  }

  // NAME.f(...) to an out fn reads NAME. A method body reads only the fields of the struct, so it has no summary to replay.
  // A by-value receiver moves its name, which the run then sees as a move.
  if (expr.receiver !== undefined && receiverMoves(expr, flow)) movedReads.add(expr);

  const receiver = expr.receiver === undefined ? ok(flow) : walk(source, { kind: ExprKind.Identifier, name: expr.receiver, alias: false }, writtenReceiver(expr, flow), receiverMoves(expr, flow));
  if (!receiver.ok) return receiver;

  const parts = walkParts(source, expr.args, receiver.value, walk);
  if (!parts.ok) return parts;

  let current = parts.value.flow;
  const declared = expr.receiver === undefined ? current.scope.get(signatureKey(expr.name)) : undefined;
  if (declared?.signature === undefined && expr.receiver === undefined) {
    // Calling a function value reads it, which keeps its loans alive, and a FnOnce one is moved by the call.
    const value = current.scope.get(expr.name);
    if (isFnKind(value?.kind)) {
      const used = walk(source, { kind: ExprKind.Identifier, name: expr.name, alias: false }, current, value.kind.mode === FnMode.FnOnce);
      if (!used.ok) return used;

      current = used.value;
    }
  }
  if (declared?.signature === undefined || declared.summary === undefined) {
    return ok(withResult(current, unionLoans([...parts.value.loans, methodResultLoans(expr, current)])));
  }

  const { summary } = declared;
  current = replay(withEvent(current, { kind: EventKind.Use, id: declared.id }), summary);
  const captured = loansOf(current, declared.id);
  const reached = [...captured.keys(), ...summary.uses].map((id) => loansOf(current, id));
  const all = unionLoans([...parts.value.loans, captured, ...reached]);
  // The parameters and the result are seen with the call's type arguments in place of the type parameters.
  const typeArgs = bindTypes(declared.signature.typeParams, typeArgsOf(expr));
  for (const [index, type] of declared.signature.params.entries()) {
    const owners = writableOwners(parts.value.loans[index] ?? NO_LOANS);
    current = storedIn(current, owners, summary.params[index] ?? NO_LOANS);
    if (holdsMutRef(kindOfType(substitute(type, typeArgs)))) current = storedIn(current, owners, all);
  }

  const returned = declared.signature.result.kind === TypeKind.Inferred ? undefined : kindOfType(substitute(declared.signature.result, typeArgs));
  return ok(withResult(current, loansOfKind(returned, all)));
}

/** The flow inside a function, and the holder that each parameter's references point to, if it has any. */
interface Inside {
  readonly flow: Flow;
  readonly externals: readonly (number | undefined)[];
}

/** The flow inside a function: its parameters are new bindings, and their references point to what the caller owns. */
function withParams(stmt: FnStatement, flow: Flow): Inside {
  let inside = flow;
  let externals: readonly (number | undefined)[] = [];
  for (const param of stmt.params) {
    const kind: Kind = kindOfType(param.type);
    if (!holdsRef(kind)) {
      inside = declare(inside, param.name, kind, NO_LOANS);
      externals = [...externals, undefined];
      continue;
    }

    const external = externalOwner(inside.next);
    inside = withHolder(inside, external, `the argument ${echoInput(param.name)}`, NO_LOANS);
    inside = declare(inside, param.name, kind, new Map([[external, holdsMutRef(kind)]]));
    externals = [...externals, external];
  }

  return { flow: inside, externals };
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

/** The outer holders after a declaration. The body may never run, so each keeps what it borrowed before too. */
function afterBody(before: Flow, body: Flow): ReadonlyMap<number, Holder> {
  return new Map(
    [...before.holders].map(([id, holder]): [number, Holder] => {
      const loans = unionLoans([holder.loans, loansOf(body, id)]);
      return [id, sameLoans(loans, holder.loans) ? holder : { name: holder.name, loans }];
    }),
  );
}

/**
 * Walks a function's body once, with its parameters as new bindings, and records its
 * signature and what it does to outer names. The body runs only when called, so what it moves
 * stays inside it. What its result borrows from outer names is recorded too.
 */
/**
 * Walks the body of an out fn. The body runs on its own copies of the out lets and params, which are declared here
 * with no loans, so its moves and borrows do not reach the names of the fn that declares it.
 */
/**
 * Whether a method call NAME.f(...) moves NAME: when the method takes its receiver by value. A reference receiver only reads NAME.
 */
function receiverMoves(expr: CallExpr, flow: Flow): boolean {
  const held = expr.receiver === undefined ? undefined : variableKind(kindsOf(flow), expr.receiver);
  if (held === undefined || !isStructKind(held)) return false;

  const method = held.struct.methods?.find((candidate) => candidate.name === expr.name);
  return method?.receiver?.type.kind === TypeKind.Struct;
}

/**
 * The loans of a method's result, when the method returns a reference: a mutable loan of the struct NAME, or the loans of NAME
 * when NAME holds a reference to the struct. Any other result borrows nothing here.
 */
function methodResultLoans(expr: CallExpr, flow: Flow): Loans {
  const name = expr.receiver;
  const entry = name === undefined ? undefined : flow.scope.get(name);
  const held = name === undefined ? undefined : variableKind(kindsOf(flow), name);
  const struct = held !== undefined && isRefKind(held) ? held.referent : held;
  const method = struct !== undefined && isStructKind(struct) ? struct.struct.methods?.find((candidate) => candidate.name === expr.name) : undefined;
  if (entry === undefined || held === undefined || method?.returnType.kind !== TypeKind.Ref) return NO_LOANS;

  return isRefKind(held) ? loansOf(flow, entry.id) : new Map([[entry.id, true]]);
}

/**
 * The flow with the receiver of a call to a Void out fn written, since the call changes the struct NAME holds. A write to a name
 * that a reference holds is a misuse, as an assignment to the name would be.
 */
function writtenReceiver(expr: CallExpr, flow: Flow): Flow {
  const name = expr.receiver;
  const held = name === undefined ? undefined : variableKind(kindsOf(flow), name);
  const method = held !== undefined && isStructKind(held) ? held.struct.methods?.find((candidate) => candidate.name === expr.name) : undefined;
  if (name === undefined || method?.mutates !== true) return flow;

  const entry = flow.scope.get(name);
  return entry === undefined ? flow : withEvent(flow, accessAt(flow, name, entry.id, true, false));
}

/** Walks a fn body, whose end joins the paths that return out of it. The exits of the code around the fn are not its own. */
function walkBody(source: string, body: Expr, entry: Flow, walk: Walk): Result<Flow, InterpretTuffError> {
  const start: Flow = { ...entry, exits: [] };
  const walked = walk(source, body, start, true);
  if (!walked.ok) return walked;

  return ok({ ...joinExits(start, walked.value, walked.value.exits ?? []), exits: [], unreachable: false });
}

export function walkOutFn(source: string, stmt: OutFnStatement, flow: Flow, walk: Walk): Result<Flow, InterpretTuffError> {
  const mark = flow.next;
  let inside = flow;
  for (const [name, entry] of flow.scope) {
    if (entry.out === true) inside = declare(inside, name, entry.kind, NO_LOANS);
  }
  if (stmt.receiver !== undefined) inside = declare(inside, stmt.receiver.name, kindOfType(stmt.receiver.type), NO_LOANS);
  for (const param of stmt.params) inside = declare(inside, param.name, kindOfType(param.type), NO_LOANS);

  const walked = walkBody(source, stmt.body, { ...inside, fnStart: mark }, walk);
  if (!walked.ok) return walked;

  const body = walked;
  const conflict = borrowConflicts(source, body.value.events.slice(flow.events.length));
  if (conflict !== undefined) return err(conflict);

  return ok({ ...flow, next: body.value.next });
}

/** Replays the drops that a fn's by-value parameters make due at its end. Passed in so this module does not import the drops. */
type ParamDrops = (source: string, stmt: FnStatement, inside: Flow, ended: Flow) => Result<Flow, InterpretTuffError>;

export function walkFn(source: string, stmt: FnStatement, flow: Flow, walk: Walk, dropParams: ParamDrops): Result<Flow, InterpretTuffError> {
  const mark = flow.next;
  const inside = withParams(stmt, flow);
  const walked = walkBody(source, stmt.body, { ...inside.flow, fnStart: mark }, walk);
  if (!walked.ok) return walked;

  // A parameter that owns its struct value drops it as the body ends, so what that drop does is part of what a call does.
  const body = dropParams(source, stmt, inside.flow, walked.value);
  if (!body.ok) return body;

  const conflict = borrowConflicts(source, body.value.events.slice(flow.events.length));
  if (conflict !== undefined) return err(conflict);

  // A method without a return type returns a value, since a reference result is refused when it is checked.
  const returned = stmt.returnType.kind === TypeKind.Inferred ? undefined : kindOfType(stmt.returnType);
  const result = withResult(body.value, loansOfKind(returned, body.value.result));
  const escape = bodyEscape(source, result, mark);
  if (escape !== undefined) return err(escape);

  const summary = summarize(flow, result, inside.externals, mark);
  const captured = new Map([...result.result].filter(([owner]) => !isOwn(owner, mark)));
  const outer: Flow = { ...flow, holders: afterBody(flow, result), next: result.next };
  const signature = signatureOf(stmt, kindsOf(flow));
  const entry: Entry = { id: outer.next, kind: undefined, signature, summary };
  const declared = declareEntry(outer, signatureKey(stmt.name), entry, captured);
  const struct = eqStructOf(stmt.name, stmt.params, stmt.typeParams);
  const withEq = struct === undefined ? declared : declareEntry(declared, signatureKey(structEqKey(struct)), entry, captured);
  const dropped = droppedStructOf(stmt.name, stmt.params);

  return ok(dropped === undefined ? withEq : declareEntry(withEq, signatureKey(structDropKey(dropped)), entry, captured));
}
