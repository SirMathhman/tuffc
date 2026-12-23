// Writes a let of a module pattern. The module is read in place and never moved: a field named by value is copied, a borrowed
// one is a reference to it, and a method is a fn value that runs it on the module.
import { FnMode } from "../../../core/syntax/nodes/ast-kinds.ts";
import { ExprKind, type LetPatternStatement } from "../../../core/syntax/base/ast.ts";
import { isStructKind, type StructKind } from "../../../core/semantics/types/base/kinds.ts";
import { kindOfType } from "../../../core/semantics/types/type-test.ts";
import { isCopied, isHeld } from "../base/kinds.ts";
import { declare, fresh, type EmitExpression, type Env, type Local, type Writer } from "../base/writer.ts";
import { methodFn, receiverText } from "./methods.ts";

/** A module that a pattern takes apart: the JavaScript of its struct, and the pattern that borrows it. */
interface Module {
  readonly js: string;
  readonly kind: StructKind;
  readonly borrowed: boolean;
  readonly writable: boolean;
}

/** The local that one part of a module pattern names. */
function part(writer: Writer, env: Env, module: Module, names: readonly [string, string], mutable: boolean, expression: EmitExpression): Local | undefined {
  const [name, member] = names;
  const { fields, methods } = module.kind.struct;
  const field = fields.find((declared) => declared.name === member && declared.hidden !== true);
  if (field !== undefined) {
    const kind = kindOfType(field.type);
    if (!isHeld(kind)) return undefined;
    if (module.borrowed) return declare(writer, name, `{ "&": 1, o: ${module.js}, k: ${JSON.stringify(member)} }`, { referent: kind, writable: module.writable }, mutable);

    return declare(writer, name, isCopied(kind) ? `$.copy(${module.js}[${JSON.stringify(member)}])` : `${module.js}[${JSON.stringify(member)}]`, kind, mutable);
  }

  const method = methods?.find((candidate) => candidate.name === member && candidate.private !== true);
  const fn = method === undefined ? undefined : methodFn(writer, env.drops, module.kind, method, expression);
  if (method === undefined || fn === undefined) return undefined;

  const bound = fresh(writer, "f");
  const receiver = receiverText(method.receiver, module.js, `{ "&": 1, o: [${module.js}], k: 0 }`);
  writer.lines.push(`const ${bound} = (...args) => ${fn.name}(${module.js}, ${receiver}...args);`);
  return declare(writer, name, bound, { params: fn.params, result: fn.result, mode: method.mutates === true ? FnMode.FnMut : FnMode.Fn, ofModule: true }, mutable);
}

export function emitModuleLet(writer: Writer, env: Env, stmt: LetPatternStatement, expression: EmitExpression): Env | undefined {
  const held = stmt.value.kind === ExprKind.Identifier ? env.locals.get(stmt.value.name) : undefined;
  if (held?.box === undefined || typeof held.kind === "string" || !isStructKind(held.kind)) return undefined;

  const whole = fresh(writer, "t");
  writer.lines.push(`const ${whole} = ${held.box}[${held.key ?? "0"}];`);
  const module: Module = { js: whole, kind: held.kind, borrowed: stmt.pattern.borrowed === true, writable: stmt.pattern.writable === true };
  const locals = new Map(env.locals);
  for (const { name, field, mutable } of stmt.pattern.parts) {
    if (name === undefined) continue;

    const local = part(writer, env, module, [name, field ?? ""], mutable, expression);
    if (local === undefined) return undefined;

    locals.set(name, local);
  }

  return { ...env, locals };
}
