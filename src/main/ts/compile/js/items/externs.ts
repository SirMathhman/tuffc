// Writes the body of an extern fn: a call of its host function, with the shape of each value that crosses to it and back.
import { isArrayKind, isScalarKind, isStructKind, isUnionKind, ValueKind, type Kind } from "../../../core/semantics/types/base/kinds.ts";
import { kindOfType } from "../../../core/semantics/types/type-test.ts";
import { typeName } from "../../../core/syntax/types/type-name.ts";
import { TypeKind, type HostExpr, type TypeExpr } from "../../../core/syntax/base/ast.ts";
import { literalKind } from "../../../core/semantics/types/base/kinds.ts";
import { ShapeKind } from "../../../runtime/natives.ts";
import { typeIn } from "../base/bound.ts";
import { isHeld } from "../base/kinds.ts";
import { tagOf } from "../base/tags.ts";
import { hold, type Emitted, type Env, type Writer } from "../base/writer.ts";
import { refined } from "../data/unions.ts";

/** A field of a struct shape, with the test of its refinement. */
function fieldShape(writer: Writer, name: string, type: TypeExpr): string {
  const parts = [`n: ${JSON.stringify(name)}`, `s: ${shapeOf(writer, kindOfType(type))}`];
  if (type.kind === TypeKind.Sized && type.refinement !== undefined) parts.push(`ok: (v) => ${refined("v", type.refinement, literalKind(type.suffix))}`, `r: ${JSON.stringify(typeName(type))}`);

  return `{ ${parts.join(", ")} }`;
}

/** The JavaScript of the shape of a type, which is data of the runtime. */
function shapeOf(writer: Writer, kind: Kind): string {
  if (kind === ValueKind.Boolean) return `{ k: ${ShapeKind.Boolean} }`;
  if (kind === ValueKind.Void) return `{ k: ${ShapeKind.Void} }`;
  if (isScalarKind(kind)) return `{ k: ${ShapeKind.Number}, t: "${kind}" }`;
  if (isArrayKind(kind) && kind.slice !== true) {
    const length = kind.length === undefined ? "" : `, n: ${kind.length}`;
    return `{ k: ${ShapeKind.Array}${length}, e: ${shapeOf(writer, kind.element)} }`;
  }
  if (isStructKind(kind)) return `{ k: ${ShapeKind.Struct}, f: [${kind.struct.fields.map((field) => fieldShape(writer, field.name, field.type)).join(", ")}] }`;
  if (isUnionKind(kind)) return `{ k: ${ShapeKind.Union}, m: [${kind.members.map((member) => `[${tagOf(writer, member)}, ${shapeOf(writer, member)}]`).join(", ")}] }`;

  return `{ k: ${ShapeKind.Other} }`;
}

export function emitHost(writer: Writer, env: Env, expr: HostExpr): Emitted | undefined {
  const result = kindOfType(typeIn(writer, expr.returnType));
  const params = expr.params.map((name) => env.locals.get(name));
  if (!isHeld(result)) return undefined;

  const args = params.flatMap((local) => local?.name ?? []);
  const shapes = params.flatMap((local) => (local === undefined ? [] : [shapeOf(writer, local.kind)]));
  if (args.length !== expr.params.length) return undefined;

  return hold(writer, `$.host({ name: ${JSON.stringify(expr.name)}, args: [${args.join(", ")}], params: [${shapes.join(", ")}], result: ${shapeOf(writer, result)} })`, result);
}
