// async and await, which are written away as they are parsed, into continuation-passing fns. "async fn f() : T" takes one more
// parameter, a continuation (T) => Void, which its result is given to. "let x = await g(); rest" calls g with a closure of x
// that runs the rest. No later pass knows about either word.
import { locate } from "../../diagnostics/locate.ts";
import { echoInput } from "../../diagnostics/diagnostic.ts";
import { err } from "../../diagnostics/result.ts";
import { TokenKind, type IdentifierToken, type Token } from "../base/tokenize.ts";
import { ExprKind, StatementKind, TypeKind, type Body, type CallExpr, type Expr, type FnParam, type LambdaExpr, type Statement, type TypeExpr } from "../base/ast.ts";
import { FnMode } from "../nodes/ast-kinds.ts";
import { RESERVED, blockNode, closingBrace, describe, locateToken, malformed, parsed, type Context, type Step } from "../base/parse-base.ts";
import { parseType } from "../types/parse-type.ts";

/** Parses a whole expression, as parseExpression does in parse-expr.ts. Passed in so the two modules do not import each other. */
type ExpressionParser = (ctx: Context, pos: number) => Step<Expr>;

const NOTHING: Expr = { kind: ExprKind.Void };

/** Where await may stand, which each misuse of it is told. */
const AWAIT_PLACE = `write it as a statement of an async fn's own braced body, either let x = await f(); or await f();`;

/** The error for an await that stands anywhere but as a statement of an async fn's body. pos is the await word. */
export function misplacedAwait<T>(ctx: Context, pos: number): Step<T> {
  return err(
    malformed(
      ctx.source,
      `"await" at ${locateToken(ctx, pos)} is not a statement of an async fn's body`,
      "await runs the rest of the body later, as a closure, which only a statement of the body itself can be split at.",
      AWAIT_PLACE,
    ),
  );
}

function wordAt(ctx: Context, pos: number): string | undefined {
  const token = ctx.tokens[pos];
  return token?.kind === TokenKind.Identifier ? token.text : undefined;
}

/** Whether a name or a path follows the await word at pos, as the call it waits for does. */
export function opensAwaited(ctx: Context, pos: number): boolean {
  const next = ctx.tokens[pos + 1]?.kind;
  return wordAt(ctx, pos) === "await" && (next === TokenKind.Identifier || next === TokenKind.Path);
}

/** The position of the await word of the statement at pos, "await f();" or "let [mut] NAME [: TYPE] = await f();". */
function awaitWord(ctx: Context, pos: number): number | undefined {
  if (opensAwaited(ctx, pos)) return pos;
  if (wordAt(ctx, pos) !== "let") return undefined;

  const name = wordAt(ctx, pos + 1) === "mut" ? pos + 2 : pos + 1;
  if (ctx.tokens[name + 1]?.kind === TokenKind.Colon) {
    const type = parseType(ctx, name + 2);
    return type.ok && opensAwaited(ctx, type.value.next + 1) ? type.value.next + 1 : undefined;
  }

  return opensAwaited(ctx, name + 2) ? name + 2 : undefined;
}

/** Parses the statements from pos, as parseBody does in parse-block.ts. Passed in so the two modules do not import each other. */
type BodyParser = (ctx: Context, opener: Token | undefined, pos: number, statements: readonly Statement[]) => Step<Body>;

export function opensAwaitStatement(ctx: Context, pos: number): boolean {
  return awaitWord(ctx, pos) !== undefined;
}

/**
 * Parses an await statement at pos in the block that opener opens. It gives the call as an expression statement, and records
 * it, with the name it binds, for continuationStatements to split the body at.
 */
function parseAwait(ctx: Context, opener: Token | undefined, pos: number, parseExpression: ExpressionParser): Step<Statement> {
  const word = awaitWord(ctx, pos) ?? pos;
  if (opener === undefined || ctx.tokens[ctx.asyncBlock ?? -1] !== opener) return misplacedAwait(ctx, word);

  const binds = word !== pos;
  const name = binds ? wordAt(ctx, pos + 1) : undefined;
  if (binds && (name === undefined || RESERVED.has(name))) {
    return err(malformed(ctx.source, `${describe(ctx.source, ctx.tokens[pos + 1])}, where a name is required to bind an awaited value`, "the awaited value is the parameter of a closure, which takes one plain name, and cannot be mut.", "bind a plain name, such as let x = await f(); and copy it into a mut let after it if it is written."));
  }

  let type: TypeExpr | undefined;
  if (binds && ctx.tokens[pos + 2]?.kind === TokenKind.Colon) {
    const written = parseType(ctx, pos + 3);
    if (!written.ok) return written;

    type = written.value.node;
  }

  const call = parseExpression(ctx, word + 1);
  if (!call.ok) return call;
  if (call.value.node.kind !== ExprKind.Call) {
    return err(malformed(ctx.source, `the value awaited at ${locateToken(ctx, word)} is not a call`, "await passes the rest of the body to the fn it calls, as that fn's last argument.", "await a call, such as let x = await f();"));
  }
  if (ctx.tokens[call.value.next]?.kind !== TokenKind.Semicolon) {
    return err(malformed(ctx.source, `${describe(ctx.source, ctx.tokens[call.value.next])}, where ";" is required after an await`, "await is a statement of its own, and its call cannot be a part of a larger expression.", "end the statement after the call, and use the bound name in the next one, such as let x = await f(); x + 1"));
  }

  const statement: Statement = { kind: StatementKind.Expression, value: call.value.node };
  ctx.awaits.set(statement, { call: call.value.node, param: name === undefined ? undefined : { name, type } });
  return parsed(statement, call.value.next + 1);
}

/** Parses an await statement at pos, and then the rest of the sequence. */
export function parseAfterAwait(ctx: Context, opener: Token | undefined, pos: number, statements: readonly Statement[], parseExpression: ExpressionParser, parseBody: BodyParser): Step<Body> {
  const awaited = parseAwait(ctx, opener, pos, parseExpression);
  if (!awaited.ok) return awaited;

  return parseBody(ctx, opener, awaited.value.next, [...statements, awaited.value.node]);
}

/** The statements with each await, and those after it, made a closure that is the last argument of the awaited call. */
function continuationStatements(ctx: Context, statements: readonly Statement[]): readonly Statement[] {
  const at = statements.findIndex((statement) => ctx.awaits.has(statement));
  const found = statements[at];
  const awaited = found === undefined ? undefined : ctx.awaits.get(found);
  if (awaited === undefined) return statements;

  const rest = continuationStatements(ctx, statements.slice(at + 1));
  const then: LambdaExpr = { kind: ExprKind.Lambda, params: awaited.param === undefined ? [] : [awaited.param], body: blockNode(rest, NOTHING) };
  const call: CallExpr = { ...awaited.call, args: [...awaited.call.args, then] };
  return [...statements.slice(0, at), { kind: StatementKind.Expression, value: call }];
}

/** The parts of an async fn's header. arrow is the position after its result type. */
export interface AsyncHeader {
  readonly name: IdentifierToken;
  readonly typeParams: readonly string[];
  readonly params: readonly FnParam[];
  readonly result: TypeExpr;
  readonly arrow: number;
}

/**
 * Parses "=> body" of an async fn and gives the Void fn it stands for. A braced body ends in the result, or in no expression for a
 * Void result. A bare body is the result.
 */
export function parseAsyncBody(ctx: Context, header: AsyncHeader, parseExpression: ExpressionParser): Step<Statement> {
  const { name, result, arrow } = header;
  const at = locate(ctx.source, name.index);
  if (ctx.tokens[arrow]?.kind !== TokenKind.FatArrow) {
    return err(malformed(ctx.source, `${describe(ctx.source, ctx.tokens[arrow])}, where "=>" is required after the return type`, "the body follows =>, and the arrow is missing after the return type.", `write => and the body, such as async fn f() : U8 => 1U8;`));
  }

  const open = arrow + 1;
  const close = closingBrace(ctx.tokens, open);
  const inside: Context = close === undefined ? ctx : { ...ctx, asyncBlock: open, voidBody: open };
  const body = parseExpression(inside, open);
  if (!body.ok) return body;

  const braced = close === body.value.next - 1;
  let end = body.value.next;
  if (!braced || ctx.tokens[end]?.kind === TokenKind.Semicolon) {
    if (ctx.tokens[end]?.kind !== TokenKind.Semicolon) {
      return err(malformed(ctx.source, `${describe(ctx.source, ctx.tokens[end])}, where ";" is required after the body of the async fn "${echoInput(name.text)}"`, "a body without braces ends at a semicolon.", "end the body with \";\", such as async fn f() : U8 => 1U8;"));
    }

    end += 1;
  }

  const node = body.value.node;
  const block = braced && node.kind === ExprKind.Block ? node : { statements: [], result: node };
  const value = block.result.kind === ExprKind.Void ? undefined : block.result;
  const nothing = result.kind === TypeKind.Void;
  if (nothing && (!braced || value !== undefined)) {
    return err(malformed(ctx.source, `the body of the async fn "${echoInput(name.text)}" at ${at} ends in an expression, but its result is Void`, "a Void result gives the continuation no value, so a value at the end of the body would be lost.", "write a braced body of statements, such as async fn f() : Void => { g(); }"));
  }
  if (!nothing && value === undefined) {
    return err(malformed(ctx.source, `the body of the async fn "${echoInput(name.text)}" at ${at} has no final expression, where its result is required`, "the final expression is what the continuation receives, and this body ends in a statement.", "end the body with the result, without a \";\" after it."));
  }

  // A name no source can write, which differs between an async fn and one inside it.
  const continuation = `async return ${arrow}`;
  const resume: Statement = { kind: StatementKind.Expression, value: { kind: ExprKind.Call, name: continuation, typeArgs: [], args: value === undefined ? [] : [value] } };
  const statements = continuationStatements(ctx, [...block.statements, resume]);
  const type: TypeExpr = { kind: TypeKind.Fn, mode: FnMode.FnOnce, params: nothing ? [] : [result], result: { kind: TypeKind.Void } };
  return parsed(
    {
      kind: StatementKind.Fn,
      name: name.text,
      typeParams: header.typeParams,
      params: [...header.params, { name: continuation, type }],
      returnType: { kind: TypeKind.Void },
      body: blockNode(statements, NOTHING),
    },
    end,
  );
}
