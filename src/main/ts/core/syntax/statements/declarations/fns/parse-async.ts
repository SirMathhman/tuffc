// async and await, which are written away as they are parsed, into continuation-passing fns. "async fn f() : T" takes one more
// parameter, a continuation (T) => Void, which its result is given to. "let x = g().await; rest" calls g with a closure of x
// that runs the rest. No later pass knows about either word.
import { locate } from "../../../../diagnostics/locate.ts";
import { echoInput } from "../../../../diagnostics/diagnostic.ts";
import { err } from "../../../../diagnostics/result.ts";
import { TokenKind, type IdentifierToken, type Token } from "../../../base/tokenize.ts";
import { ExprKind, StatementKind, TypeKind, type Body, type CallExpr, type Expr, type FnParam, type LambdaExpr, type LambdaParam, type Statement, type TypeExpr } from "../../../base/ast.ts";
import { FnMode } from "../../../nodes/ast-kinds.ts";
import { RESERVED, awaitSuffix, blockNode, closingBrace, describe, locateToken, malformed, misplacedAwait, parsed, type Context, type Step } from "../../../base/parse-base.ts";

/** Parses a whole expression, as parseExpression does in parse-expr.ts. Passed in so the two modules do not import each other. */
type ExpressionParser = (ctx: Context, pos: number) => Step<Expr>;

const NOTHING: Expr = { kind: ExprKind.Void };

/** Parses the statements from pos, as parseBody does in parse-block.ts. Passed in so the two modules do not import each other. */
type BodyParser = (ctx: Context, opener: Token | undefined, pos: number, statements: readonly Statement[]) => Step<Body>;

/** Where an await statement starts, and the "." of its ".await". */
export interface AwaitPlace {
  readonly start: number;
  readonly dot: number;
}

/**
 * Parses the statement "call.await;" at its place, in the block that opener opens. It gives the call as an expression statement,
 * and records it, with the parameter it binds, for continuationStatements to split the body at.
 */
export function parseAwait(ctx: Context, opener: Token | undefined, place: AwaitPlace, param: LambdaParam | undefined, parseExpression: ExpressionParser): Step<Statement> {
  const word = place.dot + 1;
  if (opener === undefined || ctx.tokens[ctx.asyncBlock ?? -1] !== opener) return misplacedAwait(ctx, word);

  const call = parseExpression({ ...ctx, awaitAt: place.dot }, place.start);
  if (!call.ok) return call;
  if (call.value.next !== place.dot) return misplacedAwait(ctx, word);
  if (call.value.node.kind !== ExprKind.Call) {
    return err(malformed(ctx.source, `the value awaited at ${locateToken(ctx, word)} is not a call`, "await passes the rest of the body to the fn it calls, as that fn's last argument.", "await a call, such as let x = f().await;"));
  }
  if (ctx.tokens[word + 1]?.kind !== TokenKind.Semicolon) {
    return err(malformed(ctx.source, `${describe(ctx.source, ctx.tokens[word + 1])}, where ";" is required after an await`, "await ends a statement of its own, and its call cannot be a part of a larger expression.", "end the statement after .await, and use the bound name in the next one, such as let x = f().await; x + 1"));
  }

  const statement: Statement = { kind: StatementKind.Expression, value: call.value.node };
  ctx.awaits.set(statement, { word, call: call.value.node, param });
  return parsed(statement, word + 2);
}

/** Whether the statement at pos is "call.await;". A keyword other than this starts a statement of its own kind. */
export function opensAwaitStatement(ctx: Context, pos: number): boolean {
  const token = ctx.tokens[pos];
  const named = token?.kind === TokenKind.Path || (token?.kind === TokenKind.Identifier && (token.text === "this" || !RESERVED.has(token.text)));
  return named && awaitSuffix(ctx, pos) !== undefined;
}

/** Parses "fn ..." and then the rest of the sequence, as parseAfterFn does in dispatch.ts, which imports this module's folder. */
type FnParser = (ctx: Context, opener: Token | undefined, pos: number, statements: readonly Statement[], parseBody: BodyParser, asynchronous?: boolean) => Step<Body>;

/** Parses an await statement at pos, and then the rest of the sequence. */
export function parseAfterAwait(ctx: Context, opener: Token | undefined, pos: number, statements: readonly Statement[], parseExpression: ExpressionParser, parseBody: BodyParser): Step<Body> {
  const awaited = parseAwait(ctx, opener, { start: pos, dot: awaitSuffix(ctx, pos) ?? pos }, undefined, parseExpression);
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
  const inside: Context = { ...ctx, asyncName: name.text, ...(close === undefined ? {} : { asyncBlock: open, voidBody: open }) };
  const earlier = ctx.awaits.size;
  const body = parseExpression(inside, open);
  if (!body.ok) return body;

  const braced = close === body.value.next - 1;
  // An await is only split out of a body that its braces hold whole, so one in a longer body would be lost.
  const lost = braced ? undefined : [...ctx.awaits.values()][earlier];
  if (lost !== undefined) return misplacedAwait(ctx, lost.word);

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

  // A name no source can write, which diagnostics can show. An async fn inside another one shadows it with its own.
  const continuation = `async fn ${name.text}`;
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

function isWord(token: Token | undefined, word: string): boolean {
  return token?.kind === TokenKind.Identifier && token.text === word;
}

/** Whether pos starts "fn" or "async fn", or writes async beside out, where it cannot be. */
export function opensFnWord(ctx: Context, pos: number): boolean {
  const token = ctx.tokens[pos];
  const next = ctx.tokens[pos + 1];
  return isWord(token, "fn") || (isWord(token, "async") && (isWord(next, "fn") || isWord(next, "out"))) || (isWord(token, "out") && isWord(next, "async"));
}

/** Parses the fn at pos, which opensFnWord accepts, and then the rest of the sequence. parseAfterFn is that of dispatch.ts. */
export function parseFnWord(ctx: Context, opener: Token | undefined, pos: number, statements: readonly Statement[], parseAfterFn: FnParser, parseBody: BodyParser): Step<Body> {
  if (isWord(ctx.tokens[pos], "fn")) return parseAfterFn(ctx, opener, pos, statements, parseBody);
  if (isWord(ctx.tokens[pos], "async") && isWord(ctx.tokens[pos + 1], "fn")) return parseAfterFn(ctx, opener, pos + 1, statements, parseBody, true);

  return err(malformed(ctx.source, `"async" at ${locateToken(ctx, pos)} is written beside "out"`, "a method or an exported member cannot be async yet.", "write a plain async fn outside the struct or module, such as async fn f() : U8 => 1U8;"));
}
