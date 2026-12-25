import { locate } from "../../../diagnostics/locate.ts";
import { err, ok, type Result } from "../../../diagnostics/result.ts";
import type { InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { echoInput } from "../../../diagnostics/diagnostic.ts";
import { TokenKind, type Token } from "../../base/tokenize.ts";
import { ExprKind, StatementKind, TypeKind, type Body, type Expr, type Statement, type StructType } from "../../base/ast.ts";
import { RESERVED, blockNode, describe, malformed, parseExpression, parsed, type Context, type Step } from "../../forms/parse-expr.ts";
import type { ModuleTypes } from "../../base/parse-base.ts";
import { memberPath } from "../../nodes/ast-kinds.ts";
import { markOut } from "./fns/parse-fn.ts";
import { withPrivateMethods } from "./fns/members.ts";
import { publishTypes } from "./module-types.ts";

/** The fix for a module that is not written in full. */
const MODULE_FIX = `write a module as module Name { out let mut amount = 0; out fn increment() => { amount += 1; Name.this }; }`;

/** Parses the rest of a block's sequence, as parseBody does in parse-block.ts. Passed in so the two modules do not import each other. */
type BodyParser = (ctx: Context, opener: Token | undefined, pos: number, statements: readonly Statement[]) => Step<Body>;

function problem<T>(ctx: Context, cause: string, why: string): Step<T> {
  return err(malformed(ctx.source, cause, why, MODULE_FIX));
}

/**
 * The name of the fn that builds a module's value. A space is not allowed in a name in source, so no program can call it, and
 * the value is built once, by the let that follows the fn.
 */
export function moduleBuilder(name: string): string {
  return `module ${name}`;
}

/** Whether the tokens at pos start a module: the word module followed by a name. */
export function opensModule(ctx: Context, pos: number): boolean {
  const word = ctx.tokens[pos];

  return word?.kind === TokenKind.Identifier && word.text === "module" && ctx.tokens[pos + 1]?.kind === TokenKind.Identifier;
}

/** A module that a namespace declares: its name inside the namespace, its struct, and the statements that build and hold it. */
export interface ModuleDeclaration {
  readonly name: string;
  readonly struct: StructType;
  readonly statements: readonly Statement[];
  readonly exports: ModuleTypes;
}

/** The name, struct, and the module names in scope inside a module of this name, read from the tokens at pos. */
interface ModuleHeader {
  readonly name: string;
  readonly struct: StructType;
  readonly modules: ReadonlySet<string>;
  readonly open: Token;
}

/** Checks the header of "module NAME {" at pos, which is the word module. Problems are reported with the fix for a module. */
function moduleHeader(ctx: Context, pos: number): Step<ModuleHeader> {
  const name = ctx.tokens[pos + 1];
  if (name?.kind !== TokenKind.Identifier || RESERVED.has(name.text)) {
    return problem(ctx, `${describe(ctx.source, name)}, where a name is required after "module"`, "a module is declared by a plain name, and the token after module is not one.");
  }
  if (ctx.types.has(name.text) || ctx.modules.has(name.text)) {
    return problem(ctx, `the name "${echoInput(name.text)}" at ${locate(ctx.source, name.index)} is already declared`, "a name names one module, struct, or type in scope, and this name already does.");
  }

  const open = ctx.tokens[pos + 2];
  if (open?.kind !== TokenKind.OpenBrace) {
    return problem(ctx, `${describe(ctx.source, open)}, where "{" is required after the name of a module`, "a module's declarations are in braces, and the token after the name is not an opening brace.");
  }

  const struct: StructType = { kind: TypeKind.Struct, name: name.text, id: name.index, params: [], args: [], fields: [], module: true };
  return parsed({ name: name.text, struct, modules: new Set(ctx.modules).add(name.text), open }, pos + 2);
}

/**
 * The statements of a module: the fn that builds its struct from the body, and the let that holds the one value. The body
 * ends in marked, which is this when the body gives no value. A body that gives another value is an error.
 */
function lowerModule(ctx: Context, name: string, struct: StructType, inner: readonly Statement[], result: Expr | undefined, exports: ModuleTypes): Result<readonly Statement[], InterpretTuffError> {
  const twice = inner.find((stmt) => stmt.kind === StatementKind.OutFn && exports.types.has(stmt.name));
  if (twice?.kind === StatementKind.OutFn) {
    return err(malformed(ctx.source, `module "${echoInput(name)}" declares "${echoInput(twice.name)}" as a type and as an out fn`, "a pattern takes a member of a module by its name, which must then mean one thing.", "rename the type or the out fn."));
  }

  const marked: Expr | undefined = result === undefined || result.kind === ExprKind.Void ? { kind: ExprKind.ThisScope, out: true } : markOut(result);
  if (marked === undefined) {
    return err(malformed(ctx.source, `the body of module "${echoInput(name)}" ends in a value that is not this`, "a module is the struct that its body builds, so its body ends in this or in nothing.", MODULE_FIX));
  }

  const fn: Statement = { kind: StatementKind.Fn, name: moduleBuilder(name), typeParams: [], params: [], returnType: struct, body: blockNode([...withPrivateMethods(name, inner, marked)], marked), thisResult: true };
  const value: Expr = { kind: ExprKind.Call, name: moduleBuilder(name), typeArgs: [], args: [] };
  const singleton: Statement = { kind: StatementKind.Let, name, mutable: true, value };
  return ok([fn, singleton]);
}

/**
 * Parses "module NAME { declarations }" inside a namespace, reading the braces as a block. The statements are the builder fn
 * and the let that holds the value, both under the plain name: the namespace exports the value when the module is marked out.
 * The "module" is at pos.
 */
export function parseModuleDeclaration(ctx: Context, pos: number): Step<ModuleDeclaration> {
  return moduleHeader(ctx, pos).andThen((header) => {
    const { name, struct, modules, open } = header.node;
    const exports: ModuleTypes = { opener: open, types: new Map(), aliasParams: new Map() };
    // A module in a namespace is recorded by its path, such as lib::Geo, so two modules of one name in different namespaces stay apart.
    ctx.exported?.set(ctx.namespacePath === undefined ? name : memberPath(ctx.namespacePath, name), exports);
    return parseExpression({ ...ctx, enclosing: struct, moduleBody: true, moduleTypes: exports, modules, voidBody: header.next }, header.next).andThen((block) => {
      // A body with no statements, such as one that declares only types, reads as its bare result.
      const body = block.node;
      const inner = body.kind === ExprKind.Block ? body : { statements: [], result: body };
      return lowerModule(ctx, name, struct, inner.statements, inner.result, exports).andThen((lowered) => parsed({ name, struct, statements: lowered, exports }, block.next));
    });
  });
}

/**
 * Parses "module NAME { declarations }" and then the rest of the sequence. The module is a singleton: a fn that builds its
 * struct, which the let after it holds as the one value. The body's final this is implied, so it may be left out.
 * The "module" is at pos.
 */
export function parseModule(ctx: Context, opener: Token | undefined, pos: number, statements: readonly Statement[], parseBody: BodyParser): Step<Body> {
  return moduleHeader(ctx, pos).andThen((header) => {
    // Inside the body, the module is the struct its fn builds, and its out fns take &mut NAME.this as the receiver. An empty
    // body is allowed, so the body's braces are marked as the Void body of a fn.
    const { name, struct, modules, open } = header.node;
    const exports: ModuleTypes = { opener: open, types: new Map(), aliasParams: new Map() };
    ctx.exported?.set(ctx.namespacePath === undefined ? name : memberPath(ctx.namespacePath, name), exports);
    return parseBody({ ...ctx, enclosing: struct, moduleBody: true, moduleTypes: exports, modules, voidBody: header.next }, open, header.next + 1, []).andThen((body) => {
      const { statements: inner, result } = body.node;
      return lowerModule(ctx, name, struct, inner, result, exports).andThen((lowered) => {
        const types = new Map(ctx.types).set(name, struct);
        return parseBody(publishTypes({ ...ctx, types, modules }, name, exports), opener, body.next + 1, [...statements, ...lowered]);
      });
    });
  });
}
