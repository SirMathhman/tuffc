// Writes a generic fn as one JavaScript function for each set of type arguments it is called with. An instance is written when
// its first call asks for it, but at the place where the generic is declared, so it sees the names that are declared there.
import { InterpretTuffReason } from "../../../core/diagnostics/reason.ts";
import { isStructKind, ValueKind, type Kind } from "../../../core/semantics/types/base/kinds.ts";
import { kindOfType } from "../../../core/semantics/types/type-test.ts";
import { bindTypes } from "../../../core/syntax/types/instantiate.ts";
import { TypeKind, type FnStatement, type TypeExpr } from "../../../core/syntax/base/ast.ts";
import { emitFn } from "./functions.ts";
import { keyOf } from "../base/tags.ts";
import { fresh, type EmitExpression, type Drops, type Env, type Fn, type Writer } from "../base/writer.ts";

/** How many instances one program may have. */
const INSTANCE_LIMIT = 256;

function argumentKey(writer: Writer, type: TypeExpr): string | undefined {
  return type.kind === TypeKind.Length ? `n${type.length}` : keyOf(writer, kindOfType(type));
}

/** Declares a generic drop, which is written for the type arguments of each value it drops. */
export function declareGenericDrop(writer: Writer, env: Env, stmt: FnStatement, dropped: string, expression: EmitExpression): Env {
  const declared = declareGeneric(writer, env, stmt, expression);
  const generic = declared.fns.get(stmt.name);
  const resolve = (kind: Kind): string | undefined => (typeof kind !== "string" && isStructKind(kind) ? generic?.instance?.(kind.struct.args, env.drops)?.name : undefined);
  return { ...declared, drops: new Map(env.drops).set(dropped, { name: "", kind: ValueKind.Void, resolve }) };
}

/** Declares a generic fn: marks its place, and keeps what an instance of it is written from. */
export function declareGeneric(writer: Writer, env: Env, stmt: FnStatement, expression: EmitExpression, deferred = false): Env {
  const marker = `// ${fresh(writer, "generic")}`;
  writer.lines.push(marker);
  const placed: string[] = [];
  writer.inserts.set(marker, placed);
  const outer = writer.bindings;
  const written = new Map<string, Fn>();
  const instance = (typeArgs: readonly TypeExpr[], drops: Drops): Fn | undefined => {
    const keys = typeArgs.map((type) => argumentKey(writer, type));
    if (typeArgs.length !== stmt.typeParams.length || keys.includes(undefined)) return undefined;

    const key = keys.join(";");
    const found = written.get(key);
    if (found !== undefined) return found;
    if (writer.instances >= INSTANCE_LIMIT) {
      writer.refusal = { reason: InterpretTuffReason.TooLarge, cause: `the generic fns of the program are used with more than ${INSTANCE_LIMIT} different sets of type arguments`, why: "a compiled program holds one fn for each set of type arguments that a generic fn is used with, so their number is limited.", fix: "use the generic fns with fewer different types and lengths." };
      return undefined;
    }

    writer.instances += 1;
    const held = writer.bindings;
    writer.bindings = new Map([...outer, ...bindTypes(stmt.typeParams, typeArgs)]);
    const start = writer.lines.length;
    const fn = emitFn(writer, deferred ? { ...env, drops } : env, { ...stmt, typeParams: [] }, expression, true, (named) => written.set(key, named))?.fns.get(stmt.name);
    writer.bindings = held;
    if (fn === undefined) return undefined;

    placed.push(...writer.lines.splice(start));
    written.set(key, fn);
    return fn;
  };

  const generic: Fn = { name: marker, params: [], result: ValueKind.Void, instance, deferred };
  return { ...env, fns: new Map(env.fns).set(stmt.name, generic) };
}
