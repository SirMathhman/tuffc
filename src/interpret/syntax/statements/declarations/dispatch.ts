// The declarations that a block reads, and the rest of the block after each one. Each takes parseBody, which parse-block.ts
// passes in, so that this module does not import it.
import { TokenKind, type Token } from "../../tokenize.ts";
import { StatementKind, TypeKind, type Body, type Statement } from "../../ast.ts";
import type { Context, Step } from "../../parse-expr.ts";
import { malformed } from "../../parse-base.ts";
import { err } from "../../../../diagnostics/result.ts";
import { parseFn } from "./parse-fn.ts";
import { parseOutFn } from "./parse-out-fn.ts";
import { declareMethods } from "./members.ts";
import { parseAlias } from "./parse-alias.ts";
import { opensSatisfies, parseContract, parseSatisfies } from "./generics/parse-contract.ts";
import { parseStructDeclaration } from "./parse-struct.ts";
import { parseNamespace } from "./parse-namespace.ts";
import { parseModule } from "./parse-module.ts";
import { opensExtern, parseExtern } from "./parse-extern.ts";

/** Parses the rest of a block's sequence, as parseBody does in parse-block.ts. */
type BodyParser = (ctx: Context, opener: Token | undefined, pos: number, statements: readonly Statement[]) => Step<Body>;

/** Parses a module or an extern fn, which both start at pos, and then the rest of the sequence. */
export function parseAfterModuleOrExtern(ctx: Context, opener: Token | undefined, pos: number, statements: readonly Statement[], parseBody: BodyParser): Step<Body> {
  if (opensExtern(ctx, pos)) return parseExtern(ctx, opener, pos, statements, parseBody);

  return parseModule(ctx, opener, pos, statements, parseBody);
}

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
  const withMethods = declareMethods(ctx, stmt);
  const fns = withMethods.statements;
  const inside = withMethods.ctx;
  if (stmt.kind !== StatementKind.Fn || stmt.thisResult !== true || stmt.returnType.kind === TypeKind.Inferred) {
    return parseBody(inside, opener, declared.value.next, [...statements, ...fns]);
  }

  // A generic struct-fn's name takes type arguments, so it stands for the template.
  const named = stmt.returnType.kind === TypeKind.Struct ? stmt.returnType.template ?? stmt.returnType : stmt.returnType;
  const types = new Map(inside.types).set(stmt.name, named);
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
 * statement behind, like a struct declaration. A contract and a satisfies declaration are read here too.
 */
export function parseAfterAlias(
  ctx: Context,
  opener: Token | undefined,
  pos: number,
  statements: readonly Statement[],
  parseBody: BodyParser,
): Step<Body> {
  const word = ctx.tokens[pos];
  if (word?.kind === TokenKind.Identifier && word.text === "contract") return parseAfterContract(ctx, opener, pos, statements, parseBody);
  if (opensSatisfies(ctx, pos)) {
    const stated = parseSatisfies(ctx, pos);
    return stated.ok ? parseBody(ctx, opener, stated.value.next, [...statements, stated.value.node]) : stated;
  }

  // "owned type" is read as an alias from its "type" word.
  const owned = word?.kind === TokenKind.Identifier && word.text === "owned";
  const declared = parseAlias(ctx, owned ? pos + 1 : pos, owned);
  if (!declared.ok) return declared;

  const { name, params, type } = declared.value.node;
  const types = new Map(ctx.types).set(name, type);
  const aliasParams = params.length > 0 ? new Map(ctx.aliasParams).set(name, params) : ctx.aliasParams;

  const rest = parseBody({ ...ctx, types, aliasParams }, opener, declared.value.next, statements);
  if (!rest.ok || !owned || dropsType(rest.value.node.statements[statements.length], name)) return rest;

  return err(
    malformed(
      ctx.source,
      `the owned type "${name}" at index ${ctx.tokens[pos]?.index ?? 0} is not followed by its drop`,
      "a value of an owned type must be cleaned up, so its drop is declared before anything can make one.",
      `declare the drop directly after the type, such as owned type ${name} = ...; fn drop(${name}.this) : Void => { ... };`,
    ),
  );
}

/** Whether a statement declares the drop of the owned type name: a fn drop that takes it by value as its receiver. */
function dropsType(stmt: Statement | undefined, name: string): boolean {
  if (stmt?.kind !== StatementKind.Fn || stmt.name !== "drop" || stmt.params.length !== 1) return false;

  const receiver = stmt.params[0];
  const type = receiver?.type;
  return receiver?.name.endsWith(".this") === true && (type?.kind === TypeKind.Struct || type?.kind === TypeKind.Array) && type.owned?.[0] === name;
}

/** Parses a contract and then the rest of the sequence, which can name it. A contract leaves no statement behind. */
function parseAfterContract(ctx: Context, opener: Token | undefined, pos: number, statements: readonly Statement[], parseBody: BodyParser): Step<Body> {
  const declared = parseContract(ctx, pos);
  if (!declared.ok) return declared;

  const contracts = new Map(ctx.contracts).set(declared.value.node.name, declared.value.node);
  return parseBody({ ...ctx, contracts }, opener, declared.value.next, statements);
}
