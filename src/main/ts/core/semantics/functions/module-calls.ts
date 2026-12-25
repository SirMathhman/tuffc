// The calls that a module's method makes into a module declared before it. A method sees such a module only as the receiver
// of a call, and what the call reaches is kept on the method, so that every later pass knows which modules a call of it touches.
import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { ExprKind, StatementKind, TypeKind, type CallExpr, type Expr, type StructType, type Statement } from "../../syntax/base/ast.ts";
import { visitExpr } from "../../syntax/base/visit.ts";
import { resolveStruct } from "../types/this-result.ts";
import type { ModuleTouch } from "../../syntax/nodes/fn-ast.ts";
import { isStructKind } from "../types/base/kinds.ts";
import { bindName, outFnKey } from "./functions.ts";
import { signatureKey, isKindEntry, isSignature, type NameKinds } from "../calls/signature/signature.ts";

/** The modules in scope, by each name or path that reaches one, without the names that hidden takes. */
export function visibleModules(kinds: NameKinds, hidden: ReadonlySet<string> = new Set()): ReadonlyMap<string, StructType> {
  const modules = new Map<string, StructType>();
  for (const [name, entry] of kinds) {
    // The keys that are not names have a space.
    if (name.includes(" ") || hidden.has(name) || !isKindEntry(entry) || entry === undefined) continue;
    if (isStructKind(entry) && entry.struct.module === true) modules.set(name, entry.struct);
  }

  return modules;
}

/** The names with each module bound, as mutable as its let, so that a call may change it. */
export function withModules(names: NameKinds, modules: ReadonlyMap<string, StructType>): NameKinds {
  return [...modules].reduce((next, [name, struct]) => bindName(next, name, { struct }, false, true), names);
}

/** The modules that the bodies reach: by their own calls of a module, and through the methods beside them that they call. */
export function moduleTouches(bodies: readonly Expr[], kinds: NameKinds, modules: ReadonlyMap<string, StructType>): readonly ModuleTouch[] {
  const touches = new Map<string, ModuleTouch>();
  const add = (touch: ModuleTouch): void => {
    const key = `${touch.id} ${touch.name}`;
    const held = touches.get(key);
    touches.set(key, { ...touch, write: touch.write || held?.write === true, direct: touch.direct || held?.direct === true });
  };
  const call = (node: CallExpr): void => {
    if (node.receiver !== undefined) {
      const module = modules.get(node.receiver);
      const method = module?.methods?.find((candidate) => candidate.name === node.name);
      if (module === undefined || method === undefined) return;

      add({ name: node.receiver, id: module.id, write: method.mutates === true, direct: true });
      for (const reached of method.modules ?? []) add({ ...reached, direct: false });

      return;
    }

    const sibling = kinds.get(outFnKey(node.name));
    if (isSignature(sibling)) for (const reached of sibling.method?.modules ?? []) add({ ...reached, direct: false });
  };
  for (const body of bodies) {
    visitExpr(body, {
      expr: (node) => {
        if (node.kind === ExprKind.Call) call(node);
      },
    });
  }

  return [...touches.values()];
}

/** Why a method's path, such as P::m, cannot be a value, or undefined when it can. */
export function methodValueProblem(source: string, name: string, kinds: NameKinds): InterpretTuffError | undefined {
  const split = name.lastIndexOf("::");
  const owner = split === -1 ? undefined : kinds.get(signatureKey(name.slice(0, split)));
  const result = isSignature(owner) ? owner.result : undefined;
  if (result?.kind !== TypeKind.Struct) return undefined;

  const method = resolveStruct(result).methods?.find((candidate) => candidate.name === name.slice(split + 2));
  if ((method?.modules?.length ?? 0) === 0) return undefined;

  return interpretError(InterpretTuffReason.TypeMismatch, FILES.check, echoInput(source), `the out fn "${echoInput(name)}" calls another module, so it cannot be taken as a value`, "a function value does not carry the modules it reads and changes, so nothing would track them.", `call it as ${echoInput(name)}(...) instead.`);
}

function misuse(source: string, method: string, cause: string, why: string, fix: string): InterpretTuffError {
  return interpretError(InterpretTuffReason.ReferenceMisuse, FILES.check, echoInput(source), `the out fn "${echoInput(method)}" ${cause}`, why, fix);
}

/** The name that a statement assigns, or assigns a part of. */
function assigned(statement: Statement): string | undefined {
  return statement.kind === StatementKind.Assign || statement.kind === StatementKind.AssignElement ? statement.name : undefined;
}

/** Why a method body uses a module in a way it may not, or undefined when it only calls the module's methods. */
export function moduleUseProblem(source: string, method: string, body: Expr, modules: ReadonlyMap<string, StructType>): InterpretTuffError | undefined {
  let problem: InterpretTuffError | undefined;
  const asValue = (name: string | undefined): void => {
    if (name === undefined || !modules.has(name)) return;

    problem ??= misuse(source, method, `uses the module "${echoInput(name)}" as a value`, "a method reaches another module only by calling its out fns, so that every read and change of that module is known.", `call an out fn of "${echoInput(name)}", adding one for what the method needs.`);
  };
  const call = (node: CallExpr, inClosure: boolean): void => {
    const { receiver } = node;
    const called = receiver === undefined ? undefined : modules.get(receiver)?.methods?.find((candidate) => candidate.name === node.name);
    if (receiver === undefined || called === undefined) return;

    if (inClosure) problem ??= misuse(source, method, `calls the module "${echoInput(receiver)}" inside a closure`, "a closure may run after the method ends, where what it changes is not tracked.", `call "${echoInput(node.name)}" outside the closure, and let the closure use the result.`);
    else if (called.returnType.kind === TypeKind.Ref) problem ??= misuse(source, method, `calls "${echoInput(node.name)}", which gives a reference to the module "${echoInput(receiver)}"`, "a reference into another module is not tracked inside a method.", `call an out fn of "${echoInput(receiver)}" that gives a value.`);
  };
  visitExpr(body, {
    expr: (node, inClosure) => {
      if (node.kind === ExprKind.Identifier || node.kind === ExprKind.Ref) asValue(node.name);
      if (node.kind === ExprKind.Call) call(node, inClosure);
    },
    statement: (node) => asValue(assigned(node)),
  });

  return problem;
}
