import { movedReads } from "../types/move-reads.ts";
import { FILES, echoInput, type InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { TypeKind, type CallExpr, type MethodDecl } from "../../syntax/base/ast.ts";
import { abandon, type DropReplaced, type EvaluateExpr } from "../arrays/evaluate-array.ts";
import { parameterHolder } from "../types/refinement/refinement.ts";
import { annotateArgument, isAggregateCell, unknownName, lookup, toCell, valueOf, type Binding, type ReturnSlot, type FunctionDef, type Scope } from "../state/scope.ts";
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
import { eachResult, whenResult } from "../../diagnostics/result-loops.ts";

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
  const { receiver: taker } = method;
  const { struct } = held.kind;
  return whenResult(taker !== undefined, () => {
    if (taker === undefined) return ok(undefined);

    // Through a reference the receiver is that reference, or the struct it holds when the method takes the struct itself.
    const value: Result<Value, InterpretTuffError> = through === undefined
      ? evaluateExpr(source, receiverArg(receiver, taker.type), scope)
      : ok(taker.type.kind === TypeKind.Ref ? named : held);
    return value.andThen((valueValue) => {
      return annotateArgument(source, taker.type, valueValue, parameterHolder(taker.name)).andThen((given) => {
        // A receiver taken by value from the name, which the move check saw, is the method's to drop.
        const taken = taker.type.kind !== TypeKind.Ref && through === undefined && (movedReads.has(expr) || expr.takesReceiver === true);
        const self: Binding = { mutable: false, cell: toCell(given, kindOfType(taker.type)), owner: taken ? dropOwnerOf(binding.owner?.scope ?? scope, given) : undefined };
        fields.set(taker.name, self);
        if (self.owner !== undefined) owned.push(self);

        return ok(undefined);
      });
    });
  }).andThen(() => {
    const bindings = new Map<string, Binding>();
    return eachResult(method.params.entries(), ([index, param]) => {
      const argument = expr.args[index];
      if (argument === undefined) return ok(undefined);

      const value = evaluateExpr(source, argument, scope);
      return value.match(
        (valueValue) => annotateArgument(source, param.type, valueValue, parameterHolder(param.name)).andThen((given) => {
          const binding: Binding = { mutable: false, cell: toCell(given, kindOfType(param.type)), owner: dropOwnerOf(scope, given) };
          bindings.set(param.name, binding);
          if (binding.owner !== undefined) owned.push(binding);

          return ok(undefined);
        }),
        (error) => abandon(error, owned.map((taken) => valueOf(taken.cell)), drop),
      );
    }).andThen(() => {
      // The body sees only the fields, the methods declared before it, and its params, never the caller's names.
      const slot: ReturnSlot = { value: undefined };
      // A method of a generic struct sees the type arguments of its instance.
      const { template } = struct;
      const typeArgs = template === undefined ? scope.typeArgs : bindTypes(template.params, struct.args);
      const methodScope: Scope = { parent: memberScope(struct.methods ?? [], fields, typeArgs, scope), bindings, functions: new Map(), typeArgs, run: scope.run, fnScope: true, returns: slot };
      return bodyValue(evaluateExpr(source, method.body, methodScope), slot).andThen((body) => dropTaken(source, owned, evaluateExpr, run).andThen(() => annotate(source, method.returnType, method.thisResult === true ? labelResult(body, method.returnType) : body)));
    });
  });
}

/** A method owns what it takes by value, so it drops it when the body ends, last first, unless the body moved it out. */
function dropTaken(source: string, owned: readonly Binding[], evaluateExpr: EvaluateExpr, run: RunFunction): Result<undefined, InterpretTuffError> {
  return eachResult([...owned].reverse(), (binding) => {
    return invokeDrop(source, binding, evaluateExpr, run).map(() => undefined);
  }).map(() => undefined);
}

/** The struct drops that a scope sees, the nearest of each name first. */
function dropsSeen(scope: Scope): Map<string, FunctionDef> {
  const drops = new Map(scope.parent === undefined ? [] : dropsSeen(scope.parent));
  for (const [name, definition] of scope.functions) {
    if (name.startsWith(structDropKey(""))) drops.set(name, definition);
  }

  return drops;
}

/** The scope of the fields, with each method as a fn in it, so a body calls them by name. The check says which it may call. */
function memberScope(methods: readonly MethodDecl[], fields: ReadonlyMap<string, Binding>, typeArgs: Bindings, caller: Scope): Scope {
  // A method body sees no fns from outside, but the values it owns take the drops of their structs.
  const functions = dropsSeen(caller);
  // Each module that a method names is bound around the fields, so a field or param of the same name comes first.
  const modules = new Map(methods.flatMap((method) => (method.modules ?? []).flatMap((touch): [string, Binding][] => {
    const built = touch.direct ? caller.run.modules.get(touch.id) : undefined;
    return built === undefined ? [] : [[touch.name, built]];
  })));
  const around: Scope = { parent: undefined, bindings: modules, functions: new Map(), typeArgs, run: caller.run };
  const members: Scope = { parent: around, bindings: fields, functions, typeArgs, run: caller.run };
  for (const method of methods) {
    functions.set(method.name, { typeParams: [], params: method.params, returnType: method.returnType, body: method.body, scope: members, thisResult: method.thisResult === true });
  }

  return members;
}
