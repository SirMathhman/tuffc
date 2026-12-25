// async and await, which are written away as they are parsed. "async fn f() : T" is a fn that returns a future, the type
// ((T) => Void) => Void: a closure that owns the parameters, and gives its result to the continuation it is called with.
// "let x = g().await; rest" calls the future that g() gives with a closure of x that runs the rest. No later pass knows about
// either word.
import { locate } from "../../../../diagnostics/locate.ts";
import { echoInput } from "../../../../diagnostics/diagnostic.ts";
import { err } from "../../../../diagnostics/result.ts";
import { TokenKind, type IdentifierToken, type Token } from "../../../base/tokenize.ts";
import { ExprKind, StatementKind, TypeKind, type Body, type CallExpr, type Expr, type FnParam, type LambdaExpr, type LambdaParam, type Statement, type TypeExpr } from "../../../base/ast.ts";
import { FnMode } from "../../../nodes/ast-kinds.ts";
import { blockNode, closingBrace, describe, locateToken, malformed, misplacedAwait, parsed, type Parsed, type Context, type Step } from "../../../base/parse-base.ts";

/** Parses a whole expression, as parseExpression does in parse-expr.ts. Passed in so the two modules do not import each other. */
type ExpressionParser = (ctx: Context, pos: number) => Step<Expr>;

const NOTHING: Expr = { kind: ExprKind.Void };

/** Parses the statements from pos, as parseBody does in parse-block.ts. Passed in so the two modules do not import each other. */
type BodyParser = (ctx: Context, opener: Token | undefined, pos: number, statements: readonly Statement[]) => Step<Body>;

/**
 * The position of the "." of the ".await" that ends the expression read as value, if one does. A call on a temporary is in the
 * block that holds the temporary, so the suffix follows the block's result.
 */
export function awaitDot(ctx: Context, value: Parsed<Expr>): number | undefined {
  const dot = value.next - 2;
  const awaited = ctx.suffixAwaits.get(dot);
  const node = value.node;
  return awaited !== undefined && (awaited === node || (node.kind === ExprKind.Block && awaited === node.result)) ? dot : undefined;
}

/**
 * Reads the statement "call.await;", whose call is value, in the block that opener opens. It gives the call as an expression
 * statement, after the lets of the temporaries it is called on, and records it with the parameter it binds, for
 * continuationStatements to split the body at.
 */
export function awaitStatement(ctx: Context, opener: Token | undefined, value: Parsed<Expr>, param: LambdaParam | undefined): Step<readonly Statement[]> {
  const word = value.next - 1;
  const recorded = ctx.suffixAwaits.get(word - 1);
  ctx.suffixAwaits.delete(word - 1);
  if (opener === undefined || ctx.tokens[ctx.asyncBlock ?? -1] !== opener) return misplacedAwait(ctx, word);

  const held = recorded !== value.node && value.node.kind === ExprKind.Block ? value.node : undefined;
  const awaited = held?.result ?? value.node;
  if (awaited.kind !== ExprKind.Call && awaited.kind !== ExprKind.Identifier) {
    return err(malformed(ctx.source, `the value awaited at ${locateToken(ctx, word)} is neither a call nor a name`, "await calls the future it follows with the rest of the body, and only a future that a call gives or a name holds can be called.", "await a call or a name, such as let x = f().await;"));
  }
  if (ctx.tokens[value.next]?.kind !== TokenKind.Semicolon) {
    return err(malformed(ctx.source, `${describe(ctx.source, ctx.tokens[value.next])}, where ";" is required after an await`, "await ends a statement of its own, and its call cannot be a part of a larger expression.", "end the statement after .await, and use the bound name in the next one, such as let x = f().await; x + 1"));
  }

  // A future that a call gives is held by a temporary, and one that a name holds is called by that name.
  const temp = ` awaited ${word}`;
  const hold: readonly Statement[] = awaited.kind === ExprKind.Call ? [{ kind: StatementKind.Let, name: temp, mutable: true, value: awaited }] : [];
  const call: CallExpr = { kind: ExprKind.Call, name: awaited.kind === ExprKind.Call ? temp : awaited.name, typeArgs: [], args: [] };
  const statement: Statement = { kind: StatementKind.Expression, value: call };
  ctx.awaits.set(statement, { word, call, param });
  return parsed([...(held?.statements ?? []), ...hold, statement], value.next + 1);
}

/** Parses "fn ..." and then the rest of the sequence, as parseAfterFn does in dispatch.ts, which imports this module's folder. */
type FnParser = (ctx: Context, opener: Token | undefined, pos: number, statements: readonly Statement[], parseBody: BodyParser, asynchronous?: boolean) => Step<Body>;

/** The statements with each await, and those after it, made the closure that the awaited future is called with. */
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
  return body.andThen((bodyValue): Step<Statement> => {
    const braced = close === bodyValue.next - 1;
    // An await is only split out of a body that its braces hold whole, so one in a longer body would be lost.
    const lost = braced ? undefined : [...ctx.awaits.values()][earlier];
    if (lost !== undefined) return misplacedAwait(ctx, lost.word);

    const stray = [...ctx.suffixAwaits.keys()].find((dot) => dot >= open && dot < bodyValue.next);
    if (stray !== undefined) return misplacedAwait(ctx, stray + 1);

    let end = bodyValue.next;
    if (!braced || ctx.tokens[end]?.kind === TokenKind.Semicolon) {
      if (ctx.tokens[end]?.kind !== TokenKind.Semicolon) {
        return err(malformed(ctx.source, `${describe(ctx.source, ctx.tokens[end])}, where ";" is required after the body of the async fn "${echoInput(name.text)}"`, "a body without braces ends at a semicolon.", "end the body with \";\", such as async fn f() : U8 => 1U8;"));
      }

      end += 1;
    }

    const node = bodyValue.node;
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
    const type = continuationType(nothing ? [] : [result]);
    const future: LambdaExpr = { kind: ExprKind.Lambda, params: [{ name: continuation, type }], result: { kind: TypeKind.Void }, body: blockNode(statements, NOTHING) };
    return parsed(
      {
        kind: StatementKind.Fn,
        name: name.text,
        typeParams: header.typeParams,
        params: header.params,
        returnType: continuationType([type]),
        body: blockNode([], future),
      },
      end,
    );
  });
}

/** The type of a fn that gives Void and is called once, as a continuation and a future are. */
function continuationType(params: readonly TypeExpr[]): TypeExpr {
  return { kind: TypeKind.Fn, mode: FnMode.FnOnce, params, result: { kind: TypeKind.Void } };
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
