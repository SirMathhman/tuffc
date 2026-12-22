import { err } from "../../../../diagnostics/result.ts";
import { TokenKind, type Token } from "../../tokenize.ts";
import { ExprKind, StatementKind, TypeKind, type Body, type Expr, type Statement, type StructType } from "../../ast.ts";
import { RESERVED, blockNode, describe, malformed, parsed, type Context, type Step } from "../../parse-expr.ts";
import { markOut } from "./parse-fn.ts";

/** The fix for a module that is not written in full. */
const MODULE_FIX = `write a module as module Name { out let mut amount = 0; out fn increment() : &mut Name.this => { amount += 1; Name.this }; this }`;

/** Parses the rest of a block's sequence, as parseBody does in parse-block.ts. Passed in so the two modules do not import each other. */
type BodyParser = (ctx: Context, opener: Token | undefined, pos: number, statements: readonly Statement[]) => Step<Body>;

function problem<T>(ctx: Context, cause: string, why: string): Step<T> {
  return err(malformed(ctx.source, cause, why, MODULE_FIX));
}

/** Whether the tokens at pos start a module: the word module, a name, and an opening brace. */
export function opensModule(ctx: Context, pos: number): boolean {
  const word = ctx.tokens[pos];

  return word?.kind === TokenKind.Identifier && word.text === "module"
    && ctx.tokens[pos + 1]?.kind === TokenKind.Identifier && ctx.tokens[pos + 2]?.kind === TokenKind.OpenBrace;
}

/**
 * Parses "module NAME { declarations ... this }" and then the rest of the sequence. The module is a singleton: it becomes
 * a fn NAME that builds its struct, and a mut let NAME that holds the one value it builds. The "module" is at pos.
 */
export function parseModule(ctx: Context, opener: Token | undefined, pos: number, statements: readonly Statement[], parseBody: BodyParser): Step<Body> {
  const name = ctx.tokens[pos + 1];
  if (name?.kind !== TokenKind.Identifier || RESERVED.has(name.text)) {
    return problem(ctx, `${describe(ctx.source, name)}, where a name is required after "module"`, "a module is declared by a plain name, and the token after module is not one.");
  }
  if (ctx.types.has(name.text)) {
    return problem(ctx, `the name "${name.text}" at index ${name.index} is already declared`, "a name names one module, struct, or type in scope, and this name already does.");
  }

  const struct: StructType = { kind: TypeKind.Struct, name: name.text, id: name.index, params: [], args: [], fields: [] };
  const open = ctx.tokens[pos + 2];
  if (open?.kind !== TokenKind.OpenBrace) {
    return problem(ctx, `${describe(ctx.source, open)}, where "{" is required after the name of a module`, "a module's declarations are in braces, and the token after the name is not an opening brace.");
  }

  // Inside the body, the module is the struct its fn builds, and its out fns take &mut NAME.this as the receiver.
  const body = parseBody({ ...ctx, enclosing: struct, moduleBody: true }, open, pos + 3, []);
  if (!body.ok) return body;

  const { statements: inner, result } = body.value.node;
  const marked: Expr | undefined = result === undefined ? undefined : markOut(result);
  if (marked === undefined) {
    return problem(ctx, `the body of module "${name.text}" does not end in this`, "a module is the struct that its body builds, and only a body that ends in this makes that struct.");
  }

  const fn: Statement = { kind: StatementKind.Fn, name: name.text, typeParams: [], params: [], returnType: struct, body: blockNode(inner, marked), thisResult: true };
  const value: Expr = { kind: ExprKind.Call, name: name.text, typeArgs: [], args: [] };
  const singleton: Statement = { kind: StatementKind.Let, name: name.text, mutable: true, value };

  const types = new Map(ctx.types).set(name.text, struct);
  return parseBody({ ...ctx, types }, opener, body.value.next + 1, [...statements, fn, singleton]);
}
