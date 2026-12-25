// The types a module declares with out struct and out type: how they are read, reached as Module::Name, and taken by a pattern.
import { locateToken, malformed, type Context, type ModuleTypes, type Step } from "../../base/parse-base.ts";
import { echoInput, type InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../../diagnostics/result.ts";
import { TokenKind, type Token } from "../../base/tokenize.ts";
import { ExprKind, StatementKind, TypeKind, type Body, type Statement, type TypeExpr } from "../../base/ast.ts";
import { memberPath } from "../../nodes/ast-kinds.ts";
import { opensStruct, parseStructDeclaration } from "./parse-struct.ts";
import { parseAlias } from "./parse-alias.ts";

/** Parses the rest of a block's sequence, as parseBody does in parse-block.ts. Passed in so the two modules do not import each other. */
type BodyParser = (ctx: Context, opener: Token | undefined, pos: number, statements: readonly Statement[]) => Step<Body>;

/** Whether "out struct", "out copy struct", or "out type" starts at pos, directly in the body of a module. */
export function opensModuleType(ctx: Context, opener: Token | undefined, pos: number): boolean {
  if (ctx.moduleTypes === undefined || opener !== ctx.moduleTypes.opener) return false;

  const word = ctx.tokens[pos];
  if (word?.kind !== TokenKind.Identifier || word.text !== "out") return false;

  const next = ctx.tokens[pos + 1];
  return opensStruct(ctx, pos + 1) || (next?.kind === TokenKind.Identifier && next.text === "type");
}

/** Parses the out struct or out type at pos, which opensModuleType accepts, and then the rest of the module's body. */
export function parseAfterModuleType(ctx: Context, opener: Token | undefined, pos: number, statements: readonly Statement[], parseBody: BodyParser): Step<Body> {
  const exports = ctx.moduleTypes;
  if (opensStruct(ctx, pos + 1)) {
    const declared = parseStructDeclaration(ctx, pos + 1);
    if (!declared.ok) return declared;

    const struct = declared.value.node;
    exports?.types.set(struct.name, struct);

    return parseBody({ ...ctx, types: new Map(ctx.types).set(struct.name, struct) }, opener, declared.value.next, statements);
  }

  const declared = parseAlias(ctx, pos + 1);
  if (!declared.ok) return declared;

  const { name, params, type, drop } = declared.value.node;
  if (drop !== undefined) {
    return err(malformed(ctx.source, `the owned type "${echoInput(name)}" at ${locateToken(ctx, pos + 1)} is declared out in a module`, "a module exports types that are reached by path, and the drop of an owned type is not yet reached that way.", `declare type ${echoInput(name)} = ... drop ${echoInput(drop.fn)}; outside the module.`));
  }

  exports?.types.set(name, type);
  if (params.length > 0) exports?.aliasParams.set(name, params);

  const aliasParams = params.length > 0 ? new Map(ctx.aliasParams).set(name, params) : ctx.aliasParams;
  return parseBody({ ...ctx, types: new Map(ctx.types).set(name, type), aliasParams }, opener, declared.value.next, statements);
}

/** The type with the path it is reached by as its display name, when it is a struct. Other types are returned as they are. */
export function qualified(type: TypeExpr, full: string): TypeExpr {
  return type.kind === TypeKind.Struct ? { ...type, display: full } : type;
}

/** The type names, alias parameters, and paths that exported types are added to. */
export interface TypeTables {
  readonly types: Map<string, TypeExpr>;
  readonly aliasParams: Map<string, readonly string[]>;
  readonly paths: Set<string>;
}

/** Adds each type the module exports to the tables under its path, such as M::Name, as shown gives it. */
export function addExports(tables: TypeTables, module: string, exports: ModuleTypes, shown: (type: TypeExpr, path: string) => TypeExpr): void {
  for (const [name, type] of exports.types) {
    const path = memberPath(module, name);
    tables.types.set(path, shown(type, path));
    tables.paths.add(path);
    const params = exports.aliasParams.get(name);
    if (params !== undefined) tables.aliasParams.set(path, params);
  }
}

/** The context after the module of this name, which reaches each type the module exports by its path. */
export function publishTypes(ctx: Context, module: string, exports: ModuleTypes): Context {
  const tables: TypeTables = { types: new Map(ctx.types), aliasParams: new Map(ctx.aliasParams), paths: new Set(ctx.paths) };
  addExports(tables, module, exports, qualified);

  return { ...ctx, ...tables };
}

/** A let as the rest of its block reads it: the statements it leaves, and the context that holds the types it names. */
export interface TakenLet {
  readonly ctx: Context;
  readonly statements: readonly Statement[];
}

/**
 * Takes the types out of a pattern on a module, as in let { Result, Ok } = Results;. Each becomes a type name of the block,
 * and the parts left take the module's values. A & or &mut before the pattern applies only to those.
 */
export function takeModuleTypes(ctx: Context, statement: Statement, pos: number): Result<TakenLet, InterpretTuffError> {
  const unchanged: TakenLet = { ctx, statements: [statement] };
  if (statement.kind !== StatementKind.LetPattern || statement.pattern.module !== true || statement.value.kind !== ExprKind.Identifier) return ok(unchanged);

  const module = statement.value.name;
  const isType = (field: string | undefined): boolean => field !== undefined && ctx.types.has(memberPath(module, field));
  const taken = statement.pattern.parts.filter((part) => isType(part.field));
  if (taken.length === 0) return ok(unchanged);

  const types = new Map(ctx.types);
  const aliasParams = new Map(ctx.aliasParams);
  for (const { name, field } of taken) {
    const path = memberPath(module, field ?? "");
    const type = ctx.types.get(path);
    if (name === undefined || type === undefined) continue;

    if (types.has(name) || ctx.modules.has(name)) {
      return err(malformed(ctx.source, `the type "${echoInput(name)}" taken by the let at ${locateToken(ctx, pos)} is already declared`, "a name names one type in scope, and this name already does.", `take it under another name, such as let { ${echoInput(name)}: Other } = ${echoInput(module)};, and declare the name once.`));
    }

    types.set(name, type);
    const params = ctx.aliasParams.get(path);
    if (params !== undefined) aliasParams.set(name, params);
  }

  const parts = statement.pattern.parts.filter((part) => !isType(part.field));
  const statements = parts.length === 0 ? [] : [{ ...statement, pattern: { ...statement.pattern, parts } }];
  return ok({ ctx: { ...ctx, types, aliasParams }, statements });
}
