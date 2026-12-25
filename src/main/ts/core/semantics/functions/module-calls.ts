// The calls that a module's method makes into a module declared before it. A method sees such a module only as the receiver
// of a call, and what the call reaches is kept on the method, so that every later pass knows which modules a call of it touches.
import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { ExprKind, StatementKind, TypeKind, type CallExpr, type Expr, type StructType } from "../../syntax/base/ast.ts";
import type { ModuleTouch } from "../../syntax/nodes/fn-ast.ts";
import { isStructKind } from "../types/base/kinds.ts";
import { bindName, outFnKey } from "./functions.ts";
import { isKindEntry, isSignature, type NameKinds } from "../calls/signature/signature.ts";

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

/** Calls visit for each object of the tree, with whether a closure holds it. */
function eachNode(node: unknown, visit: (node: object, inClosure: boolean) => void, inClosure = false, seen = new Set<object>()): void {
  if (typeof node !== "object" || node === null || seen.has(node)) return;

  seen.add(node);
  visit(node, inClosure);
  const closes = inClosure || ("kind" in node && node.kind === ExprKind.Lambda);
  for (const child of Object.values(node)) eachNode(child, visit, closes, seen);
}

function isCall(node: object): node is CallExpr {
  return "kind" in node && node.kind === ExprKind.Call;
}

/** The modules that the bodies reach: by their own calls of a module, and through the methods beside them that they call. */
export function moduleTouches(bodies: readonly Expr[], kinds: NameKinds, modules: ReadonlyMap<string, StructType>): readonly ModuleTouch[] {
  const touches = new Map<string, ModuleTouch>();
  const add = (touch: ModuleTouch): void => {
    const key = `${touch.id} ${touch.name}`;
    const held = touches.get(key);
    touches.set(key, { ...touch, write: touch.write || held?.write === true, direct: touch.direct || held?.direct === true });
  };

  eachNode(bodies, (node) => {
    if (!isCall(node)) return;

    const module = node.receiver === undefined ? undefined : modules.get(node.receiver);
    if (node.receiver !== undefined) {
      const method = module?.methods?.find((candidate) => candidate.name === node.name);
      if (module === undefined || method === undefined) return;

      add({ name: node.receiver, id: module.id, write: method.mutates === true, direct: true });
      for (const reached of method.modules ?? []) add({ ...reached, direct: false });

      return;
    }

    const sibling = kinds.get(outFnKey(node.name));
    if (isSignature(sibling)) for (const reached of sibling.method?.modules ?? []) add({ ...reached, direct: false });
  });

  return [...touches.values()];
}

function misuse(source: string, method: string, cause: string, why: string, fix: string): InterpretTuffError {
  return interpretError(InterpretTuffReason.ReferenceMisuse, FILES.check, echoInput(source), `the out fn "${echoInput(method)}" ${cause}`, why, fix);
}

const STATEMENT_WRITES: ReadonlySet<unknown> = new Set([StatementKind.Assign, StatementKind.AssignElement, StatementKind.AssignDeref]);

/** Why a method body uses a module in a way it may not, or undefined when it only calls the module's methods. */
export function moduleUseProblem(source: string, method: string, body: Expr, modules: ReadonlyMap<string, StructType>): InterpretTuffError | undefined {
  let problem: InterpretTuffError | undefined;
  eachNode(body, (node, inClosure) => {
    if (problem !== undefined) return;

    const name = "name" in node && typeof node.name === "string" ? node.name : "";
    const kind = "kind" in node ? node.kind : undefined;
    if ((kind === ExprKind.Identifier || kind === ExprKind.Ref || STATEMENT_WRITES.has(kind)) && modules.has(name)) {
      problem = misuse(source, method, `uses the module "${echoInput(name)}" as a value`, "a method reaches another module only by calling its out fns, so that every read and change of that module is known.", `call an out fn of "${echoInput(name)}", adding one for what the method needs.`);
      return;
    }
    if (!isCall(node) || node.receiver === undefined) return;

    const called = modules.get(node.receiver)?.methods?.find((candidate) => candidate.name === node.name);
    if (called === undefined) return;

    if (inClosure) problem = misuse(source, method, `calls the module "${echoInput(node.receiver)}" inside a closure`, "a closure may run after the method ends, where what it changes is not tracked.", `call "${echoInput(node.name)}" outside the closure, and let the closure use the result.`);
    else if (called.returnType.kind === TypeKind.Ref) problem = misuse(source, method, `calls "${echoInput(node.name)}", which gives a reference to the module "${echoInput(node.receiver)}"`, "a reference into another module is not tracked inside a method.", `call an out fn of "${echoInput(node.receiver)}" that gives a value.`);
  });

  return problem;
}
