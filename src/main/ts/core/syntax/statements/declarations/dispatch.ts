// The declarations that a block reads, and the rest of the block after each one. Each takes parseBody, which parse-block.ts
// passes in, so that this module does not import it.
import { locateToken } from "../../base/parse-base.ts";
import { locate } from "../../../diagnostics/locate.ts";
import { TokenKind, type Token } from "../../base/tokenize.ts";
import { ExprKind, StatementKind, TypeKind, type Body, type Expr, type Statement } from "../../base/ast.ts";
import type { Context, Step } from "../../forms/parse-expr.ts";
import { malformed } from "../../base/parse-base.ts";
import { err } from "../../../diagnostics/result.ts";
import { parseFn } from "./fns/parse-fn.ts";
import { parseOutFn } from "./fns/parse-out-fn.ts";
import { declareMethods } from "./fns/members.ts";
import { parseAlias, type DropDecl } from "./parse-alias.ts";
import { opensSatisfies, parseContract, parseSatisfies } from "./generics/parse-contract.ts";
import { parseStructDeclaration } from "./parse-struct.ts";
import { parseNamespace } from "./parse-namespace.ts";
import { parseModule } from "./parse-module.ts";
import { opensExtern, opensImport, parseExtern, parseImport } from "./parse-extern.ts";

/** Parses the rest of a block's sequence, as parseBody does in parse-block.ts. */
type BodyParser = (ctx: Context, opener: Token | undefined, pos: number, statements: readonly Statement[]) => Step<Body>;

/** Parses a module, an extern fn, or a native import, which starts at pos, and then the rest of the sequence. */
export function parseAfterModuleOrExtern(ctx: Context, opener: Token | undefined, pos: number, statements: readonly Statement[], parseBody: BodyParser): Step<Body> {
  if (opensExtern(ctx, pos)) return parseExtern(ctx, opener, pos, statements, parseBody);
  if (opensImport(ctx, pos)) return parseImport(ctx, opener, pos, statements, parseBody);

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
  asynchronous = false,
): Step<Body> {
  if (ctx.moduleBody === true) {
    return err(malformed(ctx.source, `the fn at ${locateToken(ctx, pos)} is written in a module, where every member must be out fn`, "a module's members are the out fns that its value reaches, and a plain fn is not one of them.", "write the member as out fn, such as out fn name() => ...;"));
  }

  const declared = parseFn(ctx, pos, asynchronous);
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
  const declared = parseOutFn({ ...ctx, asyncName: undefined }, pos + 1);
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

  const declared = parseAlias(ctx, pos);
  if (!declared.ok) return declared;

  const { name, params, type, drop } = declared.value.node;
  // Inside a block or a fn, each run would declare the drop anew, over names that a value of an earlier run still needs.
  if (drop !== undefined && opener !== undefined) {
    return err(malformed(ctx.source, `the owned type "${name}" at ${locateToken(ctx, pos)} is declared inside a block`, "a value of an owned type can leave the block, and its drop must be one fn that means the same everywhere.", `declare type ${name} = ... drop ${drop.fn}; at the top level, outside every block and fn.`));
  }

  const types = new Map(ctx.types).set(name, type);
  const aliasParams = params.length > 0 ? new Map(ctx.aliasParams).set(name, params) : ctx.aliasParams;
  const added = drop === undefined ? statements : [...statements, dropStatement(name, params, drop)];

  return parseBody({ ...ctx, types, aliasParams }, opener, declared.value.next, added);
}

/**
 * The fn that drops the owned type name: it takes the value as its base type and passes it to the fn named after drop. The
 * space in its name keeps it out of the names a program can write.
 */
function dropStatement(name: string, typeParams: readonly string[], drop: DropDecl): Statement {
  const receiver = `${name}.this`;
  const value: Expr = { kind: ExprKind.Identifier, name: receiver, alias: false };
  const call: Expr = { kind: ExprKind.Call, name: drop.fn, typeArgs: [], args: [value] };
  const body: Expr = { kind: ExprKind.Block, statements: [{ kind: StatementKind.Expression, value: call }], result: { kind: ExprKind.Void } };

  return { kind: StatementKind.Fn, name: `drop ${drop.owned}`, typeParams, params: [{ name: receiver, type: drop.base }], returnType: { kind: TypeKind.Void }, body, drops: drop.owned };
}

/** Parses a contract and then the rest of the sequence, which can name it. A contract leaves no statement behind. */
function parseAfterContract(ctx: Context, opener: Token | undefined, pos: number, statements: readonly Statement[], parseBody: BodyParser): Step<Body> {
  const declared = parseContract(ctx, pos);
  if (!declared.ok) return declared;

  const contracts = new Map(ctx.contracts).set(declared.value.node.name, declared.value.node);
  return parseBody({ ...ctx, contracts }, opener, declared.value.next, statements);
}
