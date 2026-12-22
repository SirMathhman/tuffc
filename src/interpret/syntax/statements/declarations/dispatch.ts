// The declarations that a block reads, and the rest of the block after each one. Each takes parseBody, which parse-block.ts
// passes in, so that this module does not import it.
import type { Token } from "../../tokenize.ts";
import { StatementKind, TypeKind, type Body, type Statement } from "../../ast.ts";
import type { Context, Step } from "../../parse-expr.ts";
import { malformed } from "../../parse-base.ts";
import { err } from "../../../../diagnostics/result.ts";
import { parseFn, parseOutFn } from "./parse-fn.ts";
import { methodValues } from "./method-values.ts";
import { parseAlias } from "./parse-alias.ts";
import { parseStructDeclaration } from "./parse-struct.ts";
import { parseNamespace } from "./parse-namespace.ts";

/** Parses the rest of a block's sequence, as parseBody does in parse-block.ts. */
type BodyParser = (ctx: Context, opener: Token | undefined, pos: number, statements: readonly Statement[]) => Step<Body>;

/** Parses a namespace and then the rest of the sequence, which can reach its out members by path. */
export function parseAfterNamespace(ctx: Context, opener: Token | undefined, pos: number, statements: readonly Statement[], parseBody: BodyParser): Step<Body> {
  const declared = parseNamespace(ctx, pos);
  if (!declared.ok) return declared;

  const { statement, outer } = declared.value.node;
  return parseBody(outer, opener, declared.value.next, [...statements, statement]);
}

/**
 * Parses a struct declaration and then the rest of the sequence, which can use it. A struct
 * is only a name for a type, so it leaves no statement behind. copy may come before struct.
 */
export function parseAfterStruct(
  ctx: Context,
  opener: Token | undefined,
  pos: number,
  statements: readonly Statement[],
  parseBody: BodyParser,
): Step<Body> {
  const declared = parseStructDeclaration(ctx, pos);
  if (!declared.ok) return declared;

  const types = new Map(ctx.types).set(declared.value.node.name, declared.value.node);

  return parseBody({ ...ctx, types }, opener, declared.value.next, statements);
}

/**
 * Parses a fn and then the rest of the sequence. A fn without a return type names the struct it returns, so the
 * rest of the sequence can use the name as a type.
 */
export function parseAfterFn(
  ctx: Context,
  opener: Token | undefined,
  pos: number,
  statements: readonly Statement[],
  parseBody: BodyParser,
): Step<Body> {
  if (ctx.moduleBody === true) {
    return err(malformed(ctx.source, `the fn at index ${pos} is written in a module, where every member must be out fn`, "a module's members are the out fns that its value reaches, and a plain fn is not one of them.", "write the member as out fn, such as out fn name() => ...;"));
  }

  const declared = parseFn(ctx, pos);
  if (!declared.ok) return declared;

  // The receiver-less out fns of a struct-fn follow it, each as a function value named by its path.
  const stmt = declared.value.node;
  const values = stmt.kind === StatementKind.Fn ? methodValues(stmt) : { fns: [], paths: [] };
  const inside: Context = { ...ctx, methodPaths: new Set([...(ctx.methodPaths ?? []), ...values.paths]) };
  const fns = [stmt, ...values.fns];
  if (stmt.kind !== StatementKind.Fn || stmt.thisResult !== true || stmt.returnType.kind === TypeKind.Inferred) {
    return parseBody(inside, opener, declared.value.next, [...statements, ...fns]);
  }

  const types = new Map(inside.types).set(stmt.name, stmt.returnType);
  return parseBody({ ...inside, types }, opener, declared.value.next, [...statements, ...fns]);
}

/** Parses "out fn ..." and then the rest of the sequence. pos is the out word. */
export function parseAfterOutFn(ctx: Context, opener: Token | undefined, pos: number, statements: readonly Statement[], parseBody: BodyParser): Step<Body> {
  const declared = parseOutFn(ctx, pos + 1);
  if (!declared.ok) return declared;

  return parseBody(ctx, opener, declared.value.next, [...statements, declared.value.node]);
}

/**
 * Parses a type alias and then the rest of the sequence, which can use it. An alias leaves no
 * statement behind, like a struct declaration.
 */
export function parseAfterAlias(
  ctx: Context,
  opener: Token | undefined,
  pos: number,
  statements: readonly Statement[],
  parseBody: BodyParser,
): Step<Body> {
  const declared = parseAlias(ctx, pos);
  if (!declared.ok) return declared;

  const { name, params, type } = declared.value.node;
  const types = new Map(ctx.types).set(name, type);
  const aliasParams = params.length > 0 ? new Map(ctx.aliasParams).set(name, params) : ctx.aliasParams;

  return parseBody({ ...ctx, types, aliasParams }, opener, declared.value.next, statements);
}
