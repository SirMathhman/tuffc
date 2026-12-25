import { locateToken } from "../../base/parse-base.ts";
import { locate } from "../../../diagnostics/locate.ts";
import { PATH_SEPARATOR, memberPath } from "../../nodes/ast-kinds.ts";
import { err } from "../../../diagnostics/result.ts";
import { echoInput } from "../../../diagnostics/diagnostic.ts";
import { TokenKind } from "../../base/tokenize.ts";
import { StatementKind, TypeKind, type NamespaceStatement, type Statement, type TypeExpr } from "../../base/ast.ts";
import { RESERVED, describe, malformed, parsed, type Context, type Step } from "../../forms/parse-expr.ts";
import { moduleName } from "../../base/parse-base.ts";
import { parseFn } from "./fns/parse-fn.ts";
import { parseOutFn } from "./fns/parse-out-fn.ts";
import { declareMethods } from "./fns/members.ts";
import { opensStruct, parseStructDeclaration } from "./parse-struct.ts";
import { parseAlias } from "./parse-alias.ts";
import { publishTypes, qualified } from "./module-types.ts";
import { opensModule, parseModuleDeclaration } from "./parse-module.ts";

/** The fix for a namespace that is not written as declarations in braces. */
const NAMESPACE_FIX = `write a namespace as namespace Foo { out fn get() => 100; }, holding only fn, struct, type, and namespace declarations, each optionally marked out.`;

function problem<T>(ctx: Context, cause: string, why: string): Step<T> {
  return err(malformed(ctx.source, cause, why, NAMESPACE_FIX));
}

/** A parsed namespace, and the context of the statements after it, which holds its out members under their paths. */
export interface Namespace {
  readonly statement: NamespaceStatement;
  readonly outer: Context;
}

/** What the declarations of a namespace read so far give: their statements, and the out members by name. */
interface Members {
  /** The context the next declaration is read in, which sees every member declared before it. */
  readonly inside: Context;
  readonly statements: readonly Statement[];
  readonly functions: readonly string[];
  readonly modules: readonly string[];
  readonly types: ReadonlyMap<string, TypeExpr>;
  readonly aliasParams: ReadonlyMap<string, readonly string[]>;
  readonly paths: ReadonlySet<string>;
}

/** Whether the tokens at pos start a namespace: the word namespace followed by a name. */
export function opensNamespace(ctx: Context, pos: number): boolean {
  const word = ctx.tokens[pos];

  return word?.kind === TokenKind.Identifier && word.text === "namespace" && ctx.tokens[pos + 1]?.kind === TokenKind.Identifier;
}

/** Parses "namespace NAME { declaration ... }". The "namespace" is at pos. No ";" follows it. */
export function parseNamespace(ctx: Context, pos: number): Step<Namespace> {
  const name = ctx.tokens[pos + 1];
  if (name?.kind !== TokenKind.Identifier || RESERVED.has(name.text)) {
    return problem(ctx, `${describe(ctx.source, name)}, where a name is required after "namespace"`, "a namespace is declared by a plain name, and the token after namespace is not one.");
  }
  if (ctx.namespaces.has(name.text)) {
    return problem(ctx, `the namespace "${echoInput(name.text)}" at ${locate(ctx.source, name.index)} is already declared`, "a name names one namespace in scope, and this name already does.");
  }

  const open = ctx.tokens[pos + 2];
  if (open?.kind !== TokenKind.OpenBrace) {
    return problem(ctx, `${describe(ctx.source, open)}, where "{" is required after the name of a namespace`, "a namespace's declarations are in braces, and the token after the name is not an opening brace.");
  }

  const start: Members = {
    inside: { ...ctx, enclosing: undefined, voidBody: undefined },
    statements: [],
    functions: [],
    modules: [],
    types: new Map(),
    aliasParams: new Map(),
    paths: new Set(),
  };
  const members = parseMembers(start, pos + 3);
  if (!members.ok) return members;

  const found = members.value.node;
  const path = (member: string): string => memberPath(name.text, member);
  const outer: Context = {
    ...ctx,
    types: new Map([...ctx.types, ...[...found.types].map(([member, type]): [string, TypeExpr] => [path(member), qualified(type, path(member))])]),
    aliasParams: new Map([...ctx.aliasParams, ...[...found.aliasParams].map(([member, params]): [string, readonly string[]] => [path(member), params])]),
    paths: new Set([...ctx.paths, ...[...found.paths].map(path)]),
    modules: new Set([...ctx.modules, ...found.modules.map(path)]),
    namespaces: new Set([...ctx.namespaces, name.text]),
  };
  const statement: NamespaceStatement = { kind: StatementKind.Namespace, name: name.text, statements: found.statements, functions: found.functions, modules: found.modules };

  return parsed({ statement, outer }, members.value.next);
}

/** Parses declarations from pos through the "}". */
function parseMembers(members: Members, pos: number): Step<Members> {
  const ctx = members.inside;
  const token = ctx.tokens[pos];
  if (token?.kind === TokenKind.CloseBrace) return parsed(members, pos + 1);

  const out = token?.kind === TokenKind.Identifier && token.text === "out";
  const at = out ? pos + 1 : pos;
  const member = parseMember(members, at, out);
  if (!member.ok) return member;

  return parseMembers(member.value.node, member.value.next);
}

/** Parses the one declaration at pos, which is after its out word when it has one. */
function parseMember(members: Members, pos: number, out: boolean): Step<Members> {
  const ctx = members.inside;
  const token = ctx.tokens[pos];
  const word = token?.kind === TokenKind.Identifier ? token.text : undefined;
  if (word === "fn") return out ? parseExportedFn(members, pos) : parsePrivateFn(members, pos);
  if (opensStruct(ctx, pos)) return parseStructMember(members, pos, out);
  if (word === "type") return parseAliasMember(members, pos, out);
  if (opensNamespace(ctx, pos)) return parseNestedMember(members, pos, out);
  if (opensModule(ctx, pos)) return parseModuleMember(members, pos, out);

  return problem(ctx, `${describe(ctx.source, token)}, where a declaration or "}" is required in a namespace`, "a namespace holds only declarations, and a statement that runs, such as a let or a call, is not one.");
}

/** Parses "fn ..." after "out": a function of no struct, whose type is the type of its body, reached by its path. */
function parseExportedFn(members: Members, pos: number): Step<Members> {
  const ctx = members.inside;
  const declared = parseOutFn(ctx, pos);
  if (!declared.ok) return declared;

  const node = declared.value.node;
  if (node.kind !== StatementKind.OutFn || node.receiver !== undefined) {
    const named = ctx.tokens[pos + 1];
    return problem(ctx, `the out fn "${echoInput(named?.kind === TokenKind.Identifier ? named.text : "")}" at ${locate(ctx.source, named?.index ?? ctx.source.length)} takes a receiver`, "a namespace is not a struct, so its out fn has no struct to receive.");
  }

  const statement: Statement = { kind: StatementKind.Fn, name: node.name, typeParams: [], params: node.params, returnType: node.returnType ?? { kind: TypeKind.Inferred }, body: node.body };
  return parsed(
    {
      ...members,
      statements: [...members.statements, statement],
      functions: [...members.functions, node.name],
      paths: new Set([...members.paths, node.name]),
    },
    declared.value.next,
  );
}

/** Parses a fn without out, which only the namespace sees. A fn without a return type also names its struct. */
function parsePrivateFn(members: Members, pos: number): Step<Members> {
  const ctx = members.inside;
  const declared = parseFn(ctx, pos);
  if (!declared.ok) return declared;

  const node = declared.value.node;
  const named = node.kind === StatementKind.Fn && node.thisResult === true && node.returnType.kind === TypeKind.Struct;
  const typed = named ? { ...ctx, types: new Map(ctx.types).set(node.returnType.name, node.returnType) } : ctx;
  // The receiver-less out fns of a struct-fn are read as function values by path, as they are in a block.
  const withMethods = declareMethods(typed, node);

  return parsed({ ...members, inside: withMethods.ctx, statements: [...members.statements, ...withMethods.statements] }, declared.value.next);
}

/** Parses a struct, which may be a copy struct and leaves no statement behind. An out struct is also a type of the outer scope. */
function parseStructMember(members: Members, pos: number, out: boolean): Step<Members> {
  const ctx = members.inside;
  const declared = parseStructDeclaration(ctx, pos);
  if (!declared.ok) return declared;

  const struct = declared.value.node;
  const inside = { ...ctx, types: new Map(ctx.types).set(struct.name, struct) };
  if (!out) return parsed({ ...members, inside }, declared.value.next);

  return parsed(
    { ...members, inside, types: new Map(members.types).set(struct.name, struct), paths: new Set([...members.paths, struct.name]) },
    declared.value.next,
  );
}

/** Parses a type alias, which leaves no statement behind. An out type is also a type of the outer scope. */
function parseAliasMember(members: Members, pos: number, out: boolean): Step<Members> {
  const ctx = members.inside;
  const declared = parseAlias(ctx, pos);
  if (!declared.ok) return declared;

  const { name, params, type, drop } = declared.value.node;
  if (drop !== undefined) {
    return err(malformed(ctx.source, `the owned type "${echoInput(name)}" at ${locateToken(ctx, pos)} is declared in a namespace`, "a namespace declares types and fns that are reached by path, and the drop of an owned type is not yet reached that way.", `declare type ${echoInput(name)} = ... drop ${echoInput(drop.fn)}; outside the namespace.`));
  }

  const aliasParams = params.length > 0 ? new Map(ctx.aliasParams).set(name, params) : ctx.aliasParams;
  const inside = { ...ctx, types: new Map(ctx.types).set(name, type), aliasParams };
  if (!out) return parsed({ ...members, inside }, declared.value.next);

  return parsed(
    {
      ...members,
      inside,
      types: new Map(members.types).set(name, type),
      aliasParams: params.length > 0 ? new Map(members.aliasParams).set(name, params) : members.aliasParams,
      paths: new Set([...members.paths, name]),
    },
    declared.value.next,
  );
}

/**
 * Parses a module inside a namespace. Its statements stay in the namespace; an out module is also reached from outside by its
 * path, as its value. Its name is a type of the namespace too, so its body and the declarations after it can name it.
 */
function parseModuleMember(members: Members, pos: number, out: boolean): Step<Members> {
  const named = members.inside.tokens[pos + 1];
  if (named?.kind === TokenKind.Identifier) {
    const text = named.text;
    const fnNamed = members.statements.some((stmt) => stmt.kind === StatementKind.Fn && stmt.name === text);
    if (fnNamed || members.functions.includes(text)) {
      return err(moduleName(members.inside, `the module "${echoInput(text)}" at ${locate(members.inside.source, named.index)} is named as a fn of this namespace, so it cannot be declared`));
    }
  }

  const declared = parseModuleDeclaration(members.inside, pos);
  if (!declared.ok) return declared;

  const { name, struct, statements, exports } = declared.value.node;
  const holding: Context = { ...members.inside, types: new Map(members.inside.types).set(name, struct), modules: new Set(members.inside.modules).add(name) };
  const inside = publishTypes(holding, name, exports);
  const next: Members = { ...members, inside, statements: [...members.statements, ...statements] };
  if (!out) return parsed(next, declared.value.next);

  // The module's types are reached through it, so the namespace exports them with the module.
  const types = new Map(members.types);
  const aliasParams = new Map(members.aliasParams);
  const paths = new Set([...members.paths, name]);
  for (const [member, type] of exports.types) {
    const path = memberPath(name, member);
    types.set(path, type);
    paths.add(path);
    const params = exports.aliasParams.get(member);
    if (params !== undefined) aliasParams.set(path, params);
  }

  return parsed({ ...next, modules: [...members.modules, name], types, aliasParams, paths }, declared.value.next);
}

/** Parses a namespace inside a namespace. Its out members are reached from outside only when it is marked out. */
function parseNestedMember(members: Members, pos: number, out: boolean): Step<Members> {
  const declared = parseNamespace(members.inside, pos);
  if (!declared.ok) return declared;

  const { statement, outer } = declared.value.node;
  const next: Members = { ...members, inside: outer, statements: [...members.statements, statement] };
  if (!out) return parsed(next, declared.value.next);

  const prefix = `${statement.name}${PATH_SEPARATOR}`;
  const own = <T>(entries: ReadonlyMap<string, T>): [string, T][] => [...entries].filter(([name]) => name.startsWith(prefix));
  return parsed(
    {
      ...next,
      functions: [...members.functions, ...statement.functions.map((name) => `${prefix}${name}`)],
      modules: [...members.modules, ...statement.modules.map((name) => `${prefix}${name}`)],
      types: new Map([...members.types, ...own(outer.types)]),
      aliasParams: new Map([...members.aliasParams, ...own(outer.aliasParams)]),
      paths: new Set([...members.paths, ...[...outer.paths].filter((name) => name.startsWith(prefix))]),
    },
    declared.value.next,
  );
}
