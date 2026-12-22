import { err } from "../../../../diagnostics/result.ts";
import { echoInput } from "../../../../diagnostics/diagnostic.ts";
import { TokenKind, type Token } from "../../tokenize.ts";
import { ExprKind, StatementKind, TypeKind, type Body, type Expr, type Statement, type StructType } from "../../ast.ts";
import { RESERVED, blockNode, describe, malformed, parsed, type Context, type Step } from "../../parse-expr.ts";
import { markOut } from "./parse-fn.ts";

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

/**
 * Parses "module NAME { declarations }" and then the rest of the sequence. The module is a singleton: a fn that builds its
 * struct, which the let after it holds as the one value. The body's final this is implied, so it may be left out.
 * The "module" is at pos.
 */
export function parseModule(ctx: Context, opener: Token | undefined, pos: number, statements: readonly Statement[], parseBody: BodyParser): Step<Body> {
  const name = ctx.tokens[pos + 1];
  if (name?.kind !== TokenKind.Identifier || RESERVED.has(name.text)) {
    return problem(ctx, `${describe(ctx.source, name)}, where a name is required after "module"`, "a module is declared by a plain name, and the token after module is not one.");
  }
  if (ctx.types.has(name.text) || ctx.modules.has(name.text)) {
    return problem(ctx, `the name "${echoInput(name.text)}" at index ${name.index} is already declared`, "a name names one module, struct, or type in scope, and this name already does.");
  }

  const open = ctx.tokens[pos + 2];
  if (open?.kind !== TokenKind.OpenBrace) {
    return problem(ctx, `${describe(ctx.source, open)}, where "{" is required after the name of a module`, "a module's declarations are in braces, and the token after the name is not an opening brace.");
  }

  const struct: StructType = { kind: TypeKind.Struct, name: name.text, id: name.index, params: [], args: [], fields: [] };
  const modules = new Set(ctx.modules).add(name.text);

  // Inside the body, the module is the struct its fn builds, and its out fns take &mut NAME.this as the receiver. An empty
  // body is allowed, so the body's braces are marked as the Void body of a fn.
  const body = parseBody({ ...ctx, enclosing: struct, moduleBody: true, modules, voidBody: pos + 2 }, open, pos + 3, []);
  if (!body.ok) return body;

  const { statements: inner, result } = body.value.node;
  const marked: Expr | undefined = result === undefined ? { kind: ExprKind.ThisScope, out: true } : markOut(result);
  if (marked === undefined) {
    return problem(ctx, `the body of module "${echoInput(name.text)}" ends in a value that is not this`, "a module is the struct that its body builds, so its body ends in this or in nothing.");
  }

  const fn: Statement = { kind: StatementKind.Fn, name: moduleBuilder(name.text), typeParams: [], params: [], returnType: struct, body: blockNode(inner, marked), thisResult: true };
  const value: Expr = { kind: ExprKind.Call, name: moduleBuilder(name.text), typeArgs: [], args: [] };
  const singleton: Statement = { kind: StatementKind.Let, name: name.text, mutable: true, value };

  const types = new Map(ctx.types).set(name.text, struct);
  return parseBody({ ...ctx, types, modules }, opener, body.value.next + 1, [...statements, fn, singleton]);
}
