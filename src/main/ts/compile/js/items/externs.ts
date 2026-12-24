// Writes extern fns. A host function is a name of the JavaScript, imported or bound once, and a call of an extern fn calls it by
// that name, with the values compiled code holds. Two conversions cross: a &Str argument goes as a JS string, and a &global Str
// result comes back as its bytes.
import { kindOfType } from "../../../core/semantics/types/type-test.ts";
import type { HostExpr } from "../../../core/syntax/base/ast.ts";
import { PATH_SEPARATOR } from "../../../core/syntax/nodes/ast-kinds.ts";
import { typeIn } from "../base/bound.ts";
import { isHeld } from "../base/kinds.ts";
import { hold, type Emitted, type Env, type Writer } from "../base/writer.ts";

/** The JavaScript name of a host function. No Tuff name has a $, so it meets no other. */
export function hostName(name: string): string {
  return `$h$${name.replaceAll(PATH_SEPARATOR, "$")}`;
}

/** The name of the host function of an extern fn, which the program then binds. */
export function bindHost(writer: Writer, expr: HostExpr): string {
  writer.hosts.add(expr.name);
  return hostName(expr.name);
}

/** The body of an extern fn that is written as a fn of its own, since it drops what it takes, takes a &Str, or returns a &global Str. */
export function emitHost(writer: Writer, env: Env, expr: HostExpr): Emitted | undefined {
  const result = kindOfType(typeIn(writer, expr.returnType));
  const locals = expr.params.map((name) => env.locals.get(name)?.name);
  if (!isHeld(result) || locals.some((local) => local === undefined)) return undefined;

  // A &Str is given to the host as a JS string, and a &[&Str] as a JS array of them: the conversions at the boundary.
  const args = expr.params.map((name, index) => {
    if (expr.texts.includes(name)) return `$.text(${locals[index]})`;

    return expr.lists.includes(name) ? `$.texts(${locals[index]})` : locals[index];
  });
  const call = `${bindHost(writer, expr)}(${args.join(", ")})`;
  // A &global Str that the host returns is converted to its bytes, which are kept for the whole run.
  return hold(writer, expr.global ? `$.hosted(${call})` : call, result);
}
