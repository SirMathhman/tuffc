import { movedReads } from "../types/move-reads.ts";
import { FILES, echoInput, type InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { TypeKind, type CallExpr, type MethodDecl } from "../../syntax/base/ast.ts";
import { abandon, type DropReplaced, type EvaluateExpr } from "../arrays/evaluate-array.ts";
import { parameterHolder } from "../types/refinement/refinement.ts";
import { annotateArgument, isAggregateCell, unknownName, lookup, spendStep, toCell, valueOf, type Binding, type ReturnSlot, type FunctionDef, type Scope } from "../state/scope.ts";
import { dropOwnerOf, invokeDrop, type RunFunction } from "../drop/owner.ts";
import { structDropKey } from "../types/drop-keys.ts";
import { bodyValue } from "../drop/returns.ts";
import { arityMismatch, mutatingWithoutMut, unknownFunction } from "./call-errors.ts";
import { receiverArg } from "./receiver-call.ts";
import { isStructKind } from "../types/base/kinds.ts";
import { isRefValue, type Value } from "../types/base/operate.ts";
import { bindTypes, type Bindings } from "../../syntax/types/instantiate.ts";
import { annotate, kindOfType } from "../types/type-test.ts";
import { labelResult } from "../types/this-result.ts";

/** Runs NAME.f(...) as a method of the struct that NAME holds, which is one of the out fns of the fn that returns it. */
/**
 * Runs a method call NAME.f(...). The body of f sees the fields of the struct that NAME holds and its own params, and
 * nothing else, so it is run with those as its bindings. The struct itself is not changed.
 */
export function evaluateMethodCall(
  source: string,
  expr: CallExpr,
  receiver: string,
  scope: Scope,
  evaluateExpr: EvaluateExpr,
  run: RunFunction,
  drop: DropReplaced,
): Result<Value, InterpretTuffError> {
  const spent = spendStep(source, scope);
  if (spent !== undefined) return err(spent);

  const binding = lookup(scope, receiver);
  if (binding === undefined) return err(unknownName(FILES.evaluate, source, receiver));

  // A name that holds a reference to a struct calls the struct's methods through the reference.
  // A reference to a contract object is followed to the object, and then to the struct, and may change it only when both can.
  let named = valueOf(binding.cell);
  let through = isRefValue(named) ? named : undefined;
  let writableThrough = through?.kind.writable === true;
  while (through !== undefined && isRefValue(valueOf(through.target))) {
    named = valueOf(through.target);
    through = isRefValue(named) ? named : undefined;
    writableThrough = writableThrough && through?.kind.writable === true;
  }

  const structCell = through === undefined ? binding.cell : through.target;
  const held = valueOf(structCell);
  if (!("elements" in held) || !isStructKind(held.kind)) return err(unknownFunction(FILES.evaluate, source, `${receiver}.${expr.name}`));

  const method = held.kind.struct.methods?.find((candidate) => candidate.name === expr.name);
  if (method === undefined || method.private === true) return err(unknownFunction(FILES.evaluate, source, `${receiver}.${expr.name}`));

  const writable = through === undefined ? binding.mutable : writableThrough;

  if (method.mutates === true && !writable) return err(mutatingWithoutMut(FILES.evaluate, source, receiver, expr.name));
  if (expr.args.length !== method.params.length) {
    return err(arityMismatch(FILES.evaluate, source, expr.name, method.params.length, expr.args.length));
  }

  const fields = new Map<string, Binding>();
  const owned: Binding[] = [];
  // A mutating method changes the caller's fields, so each field is bound to the caller's cell, mut only where declared mut.
  const cells = method.mutates === true && isAggregateCell(structCell) ? structCell.elements : undefined;
  for (const [index, field] of held.kind.struct.fields.entries()) {
    const cell = cells?.[index];
    const element = held.elements[index];
    if (cell !== undefined) fields.set(field.name, { mutable: field.mutable, cell });
    else if (element !== undefined) fields.set(field.name, { mutable: false, cell: toCell(element, kindOfType(field.type)) });
  }
  // The receiver is bound as the call passes it: a reference to the caller's name, or the struct value itself.
  if (method.receiver !== undefined) {
    // Through a reference the receiver is that reference, or the struct it holds when the method takes the struct itself.
    const value: Result<Value, InterpretTuffError> = through === undefined
      ? evaluateExpr(source, receiverArg(receiver, method.receiver.type), scope)
      : ok(method.receiver.type.kind === TypeKind.Ref ? named : held);
    if (!value.ok) return value;

    const given = annotateArgument(source, method.receiver.type, value.value, parameterHolder(method.receiver.name));
    if (!given.ok) return given;

    // A receiver taken by value from the name, which the move check saw, is the method's to drop.
    const taken = method.receiver.type.kind !== TypeKind.Ref && through === undefined && (movedReads.has(expr) || expr.takesReceiver === true);
    const self: Binding = { mutable: false, cell: toCell(given.value, kindOfType(method.receiver.type)), owner: taken ? dropOwnerOf(binding.owner?.scope ?? scope, given.value) : undefined };
    fields.set(method.receiver.name, self);
    if (self.owner !== undefined) owned.push(self);
  }

  const bindings = new Map<string, Binding>();
  for (const [index, param] of method.params.entries()) {
    const argument = expr.args[index];
    if (argument === undefined) continue;

    const value = evaluateExpr(source, argument, scope);
    if (!value.ok) return abandon(value.error, owned.map((taken) => valueOf(taken.cell)), drop);

    const given = annotateArgument(source, param.type, value.value, parameterHolder(param.name));
    if (!given.ok) return given;

    const binding: Binding = { mutable: false, cell: toCell(given.value, kindOfType(param.type)), owner: dropOwnerOf(scope, given.value) };
    bindings.set(param.name, binding);
    if (binding.owner !== undefined) owned.push(binding);
  }

  // The body sees only the fields, the methods declared before it, and its params, never the caller's names.
  const slot: ReturnSlot = { value: undefined };
  // A method of a generic struct sees the type arguments of its instance.
  const template = held.kind.struct.template;
  const typeArgs = template === undefined ? scope.typeArgs : bindTypes(template.params, held.kind.struct.args);
  const methodScope: Scope = { parent: memberScope(held.kind.struct.methods ?? [], method, fields, typeArgs, scope), bindings, functions: new Map(), typeArgs, budget: scope.budget, fnScope: true, returns: slot };
  const body = bodyValue(evaluateExpr(source, method.body, methodScope), slot);
  if (!body.ok) return body;

  const dropped = dropTaken(source, owned, evaluateExpr, run);
  if (!dropped.ok) return dropped;

  return annotate(source, method.returnType, method.thisResult === true ? labelResult(body.value, method.returnType) : body.value);
}

/** A method owns what it takes by value, so it drops it when the body ends, last first, unless the body moved it out. */
function dropTaken(source: string, owned: readonly Binding[], evaluateExpr: EvaluateExpr, run: RunFunction): Result<undefined, InterpretTuffError> {
  for (const binding of [...owned].reverse()) {
    const dropped = invokeDrop(source, binding, evaluateExpr, run);
    if (!dropped.ok) return dropped;
  }

  return ok(undefined);
}

/** The struct drops that a scope sees, the nearest of each name first. */
function dropsSeen(scope: Scope): Map<string, FunctionDef> {
  const drops = new Map(scope.parent === undefined ? [] : dropsSeen(scope.parent));
  for (const [name, definition] of scope.functions) {
    if (name.startsWith(structDropKey(""))) drops.set(name, definition);
  }

  return drops;
}

/** The scope of the fields, with each method declared before method as a fn in it, so a body calls them by name. */
function memberScope(methods: readonly MethodDecl[], method: MethodDecl, fields: ReadonlyMap<string, Binding>, typeArgs: Bindings, caller: Scope): Scope {
  // A method body sees no fns from outside, but the values it owns take the drops of their structs.
  let members: Scope = { parent: undefined, bindings: fields, functions: dropsSeen(caller), typeArgs, budget: caller.budget };
  for (const earlier of methods.slice(0, methods.indexOf(method))) {
    const definition = { typeParams: [], params: earlier.params, returnType: earlier.returnType, body: earlier.body, scope: members, thisResult: earlier.thisResult === true };
    members = { ...members, functions: new Map(members.functions).set(earlier.name, definition) };
  }

  return members;
}
