// What a method call NAME.f(...) does to the loans of NAME and of its arguments, which the move check reads off the method's signature.
import { TypeKind, type CallExpr } from "../../../syntax/ast.ts";
import { isObjectType } from "../../../syntax/types/object-type.ts";
import { variableKind } from "../../calls/signature.ts";
import { isParamKind, isRefKind, isStructKind, reachedKind } from "../../types/kinds.ts";
import { kindOfType } from "../../types/type-test.ts";
import { EventKind } from "../borrow-conflicts.ts";
import { accessAt, kindsOf, loansOf, storedIn, withEvent, type Flow } from "../flow.ts";
import { holdsRef, loansOfKind, NO_LOANS, type Loans } from "../loans.ts";

/** The writable owners among the loans: the holders that a write through a &mut reference can reach. */
export function writableOwners(loans: Loans): readonly number[] {
  return [...loans].filter(([, writable]) => writable).map(([owner]) => owner);
}

/** Whether the holder can come to hold a reference: not when it is a binding whose kind has no place for one. */
export function mayHoldRef(flow: Flow, owner: number): boolean {
  const entry = [...flow.scope.values()].find((each) => each.id === owner);
  return entry === undefined || holdsRef(entry.kind);
}

/** The method NAME.f that a call reaches, on a struct or through a contract, and the binding of NAME. */
function calledMethod(expr: CallExpr, flow: Flow) {
  const name = expr.receiver;
  const entry = name === undefined ? undefined : flow.scope.get(name);
  const held = name === undefined ? undefined : variableKind(kindsOf(flow), name);
  const struct = held === undefined ? undefined : (reachedKind(held)?.referent ?? held);
  // A contract, which an object or a bounded type parameter reaches, gives the method's signature itself.
  const methods = struct !== undefined && isStructKind(struct) ? struct.struct.methods : struct !== undefined && isParamKind(struct) ? struct.contract?.methods : undefined;
  const method = methods?.find((candidate) => candidate.name === expr.name);

  return entry === undefined || held === undefined || method === undefined ? undefined : { entry, held, method };
}

/**
 * The flow after a method that changes its struct is given the loans of its arguments, which it may store: the receiver, and
 * everything it borrows with &mut, may now hold them.
 */
export function storedByMethod(expr: CallExpr, flow: Flow, loans: Loans): Flow {
  const called = calledMethod(expr, flow);
  if (called === undefined || called.method.mutates !== true || loans.size === 0) return flow;

  const owners = [called.entry.id, ...writableOwners(loansOf(flow, called.entry.id))];
  return storedIn(flow, owners.filter((owner) => mayHoldRef(flow, owner)), loans);
}

/**
 * Whether a method call NAME.f(...) moves NAME: when the method takes its receiver by value. A reference receiver only reads NAME.
 */
export function receiverMoves(expr: CallExpr, flow: Flow): boolean {
  const held = expr.receiver === undefined ? undefined : variableKind(kindsOf(flow), expr.receiver);
  if (held === undefined || !isStructKind(held)) return false;

  const method = held.struct.methods?.find((candidate) => candidate.name === expr.name);
  return method?.receiver?.type.kind === TypeKind.Struct;
}

/**
 * The loans of a method's result. A method that returns a reference to its struct gives a mutable loan of NAME, or the loans of
 * NAME when NAME holds a reference. Any other result that can hold a reference may hold what NAME borrows.
 */
export function methodResultLoans(expr: CallExpr, flow: Flow): Loans {
  const called = calledMethod(expr, flow);
  const result = called?.method.returnType;
  if (called === undefined || result === undefined) return NO_LOANS;
  if (result.kind === TypeKind.Ref && !isObjectType(result)) return isRefKind(called.held) ? loansOf(flow, called.entry.id) : new Map([[called.entry.id, true]]);

  return loansOfKind(kindOfType(result), loansOf(flow, called.entry.id));
}

/**
 * The flow with the receiver of a call to a Void out fn written, since the call changes the struct NAME holds. A write to a name
 * that a reference holds is a misuse, as an assignment to the name would be.
 */
export function writtenReceiver(expr: CallExpr, flow: Flow): Flow {
  const name = expr.receiver;
  const held = name === undefined ? undefined : variableKind(kindsOf(flow), name);
  const method = held !== undefined && isStructKind(held) ? held.struct.methods?.find((candidate) => candidate.name === expr.name) : undefined;
  if (name === undefined || method?.mutates !== true) return flow;

  const entry = flow.scope.get(name);
  return entry === undefined ? flow : withEvent(flow, accessAt(flow, name, entry.id, true, false));
}
