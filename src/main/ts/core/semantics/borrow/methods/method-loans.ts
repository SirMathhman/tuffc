// What a method call NAME.f(...) does to the loans of NAME and of its arguments, which the move check reads off the method's signature.
import { ExprKind, TypeKind, type CallExpr, type ContractMethod, type MethodDecl } from "../../../syntax/base/ast.ts";
import { FnMode } from "../../../syntax/nodes/ast-kinds.ts";
import type { ModuleTouch } from "../../../syntax/nodes/fn-ast.ts";
import { isObjectType } from "../../../syntax/types/object-type.ts";
import { variableKind } from "../../calls/signature/signature.ts";
import { isFnKind, isParamKind, isRefKind, isStructKind, reachedKind } from "../../types/base/kinds.ts";
import { kindOfType } from "../../types/type-test.ts";
import { EventKind } from "../state/borrow-conflicts.ts";
import { accessAt, kindsOf, loansOf, storedIn, withEvent, type Flow } from "../state/flow.ts";
import { holdsRef, loansOfKind, NO_LOANS, type Loans } from "../state/loans.ts";

/** The modules that a method reaches. A contract's signature, which a call through a contract reads, names none. */
export function modulesOf(method: MethodDecl | ContractMethod): readonly ModuleTouch[] {
  return "modules" in method ? (method.modules ?? []) : [];
}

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
export function calledMethod(expr: CallExpr, flow: Flow) {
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
 * The flow after a call writes the modules of the method values it calls or passes on. A method value that changes its module
 * writes it each time it runs. Its &mut borrowers see the write, as they are meant to, and so do the other method values, so
 * only the & references to the module, or into it, conflict.
 */
export function writtenByMethodValues(expr: CallExpr, flow: Flow): Flow {
  const passed = expr.args.flatMap((arg) => (arg.kind === ExprKind.Identifier ? [arg.name] : []));
  const names = expr.receiver === undefined ? [expr.name, ...passed] : passed;
  let current = flow;
  for (const name of names) {
    const entry = current.scope.get(name);
    if (entry === undefined || !isFnKind(entry.kind) || entry.kind.ofModule !== true || entry.kind.mode !== FnMode.FnMut) continue;

    for (const owner of loansOf(current, entry.id).keys()) {
      const access = accessAt(current, current.holders.get(owner)?.name ?? name, owner, true, false);
      const borrowers = access.borrowers.filter((borrower) => !borrower.writable && !holdsFn(current, borrower.id));
      current = withEvent(current, { ...access, borrowers });
    }
  }

  return current;
}

/** Whether the binding with this id is a function value. */
function holdsFn(flow: Flow, id: number): boolean {
  return [...flow.scope.values()].some((entry) => entry.id === id && isFnKind(entry.kind));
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
 * that a reference holds is a misuse, as an assignment to the name would be. The modules that the method reaches are read or
 * written too.
 */
export function writtenReceiver(expr: CallExpr, flow: Flow): Flow {
  const called = calledMethod(expr, flow);
  if (called === undefined) return flow;

  const { entry, held, method } = called;
  const written = method.mutates !== true ? flow : isRefKind(held) ? writtenThrough(flow, entry.id, expr.receiver ?? "") : withEvent(flow, accessAt(flow, expr.receiver ?? "", entry.id, true, false));
  return modulesOf(method).reduce((current, touch) => {
    const found = moduleEntry(current, touch.id);
    return found === undefined ? current : withEvent(current, accessAt(current, found[0], found[1].id, touch.write, false));
  }, written);
}

/**
 * The flow after a method changes the struct that the reference in the binding reaches. The reference itself and other &mut
 * borrowers may see the change, so only the & references to the struct conflict.
 */
function writtenThrough(flow: Flow, id: number, name: string): Flow {
  return [...loansOf(flow, id).keys()].reduce((current, owner) => {
    const access = accessAt(current, current.holders.get(owner)?.name ?? name, owner, true, false);
    return withEvent(current, { ...access, borrowers: access.borrowers.filter((borrower) => !borrower.writable && borrower.id !== id) });
  }, flow);
}

/** The name and entry of the module whose struct has the id, if the flow declares it. */
export function moduleEntry(flow: Flow, id: number) {
  return [...flow.scope].find(([, entry]) => entry.kind !== undefined && isStructKind(entry.kind) && entry.kind.struct.module === true && entry.kind.struct.id === id);
}
