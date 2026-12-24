// An out fn declaration: a method of the struct that the fn whose body holds it returns.
import { locate } from "../../../diagnostics/locate.ts";
import { echoInput } from "../../../diagnostics/diagnostic.ts";
import { err, ok } from "../../../diagnostics/result.ts";
import { TokenKind, type Token } from "../../base/tokenize.ts";
import { ExprKind, StatementKind, TypeKind, type Expr, type FnParam, type Statement, type TypeExpr } from "../../base/ast.ts";
import { parseType } from "../../types/parse-type.ts";
import { isObjectType } from "../../types/object-type.ts";
import { moduleName } from "../../base/parse-base.ts";
import { RESERVED, describe, parseExpression, parsed, type Context, type Step } from "../../forms/parse-expr.ts";
import { expectSemicolon } from "../simple/parse-assign.ts";
import { isReceiver, parseParams, parseThisFn, problem } from "./parse-fn.ts";
import { changesStruct } from "./members.ts";

/**
 * Parses "fn NAME ( PARAM : TYPE, ... ) [: TYPE] => expression ;" as an out fn. The "fn" is at pos.
 */
export function parseOutFn(ctx: Context, pos: number): Step<Statement> {
  const name = ctx.tokens[pos + 1];
  if (name?.kind !== TokenKind.Identifier || RESERVED.has(name.text)) {
    return problem(ctx, `${describe(ctx.source, name)}, where a name is required after "out fn"`, "an out fn is declared by a plain name, and the token after fn is not one.");
  }
  if (ctx.modules.has(name.text)) {
    return err(moduleName(ctx, `the out fn "${echoInput(name.text)}" at ${locate(ctx.source, name.index)} is named as a module, so it cannot be declared`));
  }

  const open = ctx.tokens[pos + 2];
  if (open?.kind !== TokenKind.OpenParen) {
    return problem(ctx, `${describe(ctx.source, open)}, where "(" is required after the name of an out fn`, "an out fn's parameters are a parenthesized list, and the token after the name is not an opening parenthesis.");
  }

  const params = parseParams(ctx, pos + 3, true);
  if (!params.ok) return params;

  const listed = withModuleReceiver(ctx, params.value.node);

  if (ctx.tokens[params.value.next]?.kind === TokenKind.FatArrow && endsInThis(ctx, params.value.next + 1)) return parseStructOutFn(ctx, name, listed, params.value.next);

  if (ctx.tokens[params.value.next]?.kind === TokenKind.Colon) return parseVoidOutFn(ctx, name.text, listed, params.value.next + 1);

  const arrow = ctx.tokens[params.value.next];
  if (arrow?.kind !== TokenKind.FatArrow) {
    return problem(ctx, `${describe(ctx.source, arrow)}, where "=>" is required after the parameters of an out fn`, "an out fn has no return type, since its type is the type of its body, so the arrow follows the parameters directly.");
  }

  const opened = ctx.tokens[params.value.next + 1]?.kind === TokenKind.OpenBrace;
  const body = parseExpression(opened ? { ...ctx, voidBody: params.value.next + 1 } : ctx, params.value.next + 1);
  if (!body.ok) return body;

  // A braced body that ends in no value is a Void method, and it needs no ";", as in a module.
  const empty = body.value.node.kind === ExprKind.Block && body.value.node.result.kind === ExprKind.Void;
  const braced = opened && (ctx.moduleBody === true || empty);
  const end = braced && ctx.tokens[body.value.next]?.kind !== TokenKind.Semicolon ? ok(body.value.next) : expectSemicolon(ctx, body.value.next);
  if (!end.ok) return end;

  const receiver = isReceiver(listed) ? listed[0] : undefined;
  const rest = receiver === undefined ? listed : listed.slice(1);
  const returned = moduleReturn(ctx, body.value.node);
  if (returned !== undefined) {
    return parsed({ kind: StatementKind.OutFn, name: name.text, receiver, params: rest, body: body.value.node, mutates: true, returnType: returned }, end.value);
  }

  const returnType: TypeExpr | undefined = empty ? { kind: TypeKind.Void } : undefined;
  return parsed({ kind: StatementKind.OutFn, name: name.text, receiver, params: rest, body: body.value.node, mutates: changesStruct(receiver, returnType), returnType }, end.value);
}

/**
 * In a module, an out fn with no return type whose body ends in NAME.this returns &mut NAME.this, and it may write the module.
 * Undefined for any other body.
 */
function moduleReturn(ctx: Context, body: Expr): TypeExpr | undefined {
  const enclosing = ctx.enclosing;
  if (ctx.moduleBody !== true || enclosing === undefined) return undefined;

  const last = body.kind === ExprKind.Block ? body.result : body;
  if (last.kind !== ExprKind.Identifier || last.name !== `${enclosing.name}.this`) return undefined;

  return { kind: TypeKind.Ref, referent: enclosing, writable: true };
}

/**
 * Parses "fn NAME ( out PARAM : TYPE, ... ) : Void => body ;" as an out fn that changes the out lets of its struct. pos is
 * the token after the colon, which must be Void.
 */
function parseVoidOutFn(ctx: Context, name: string, params: readonly FnParam[], pos: number): Step<Statement> {
  const returned = outReturn(ctx, pos);
  if (!returned.ok) return returned;

  const receiver = isReceiver(params) ? params[0] : undefined;
  if (returned.value.node.kind === TypeKind.Ref && !isObjectType(returned.value.node) && !(receiver?.type.kind === TypeKind.Ref && receiver.type.writable)) {
    return problem(ctx, `the out fn "${name}" returns &mut ${ctx.enclosing?.name ?? ""}.this, so its receiver must be &mut ${ctx.enclosing?.name ?? ""}.this`, "a reference to the struct can be returned only from a receiver that is itself a mutable reference to it.");
  }

  const arrow = ctx.tokens[returned.value.next];
  if (arrow?.kind !== TokenKind.FatArrow) {
    return problem(ctx, `${describe(ctx.source, arrow)}, where "=>" is required after the return type`, "the body follows =>, and the arrow is missing after the return type.");
  }

  const opener = ctx.tokens[returned.value.next + 1];
  const inside: Context = opener?.kind === TokenKind.OpenBrace ? { ...ctx, voidBody: returned.value.next + 1 } : ctx;
  const body = parseExpression(inside, returned.value.next + 1);
  if (!body.ok) return body;

  // A braced body ends the fn without a semicolon, as a block ends an if.
  let next = body.value.next;
  if (body.value.node.kind !== ExprKind.Block || ctx.tokens[next]?.kind === TokenKind.Semicolon) {
    const semi = expectSemicolon(ctx, next);
    if (!semi.ok) return semi;

    next = semi.value;
  }

  const rest = receiver === undefined ? params : params.slice(1);
  // A Void or chaining method changes the struct, and so does one that takes it by &mut.
  const type = returned.value.node;
  return parsed({ kind: StatementKind.OutFn, name, receiver, params: rest, body: body.value.node, mutates: changesStruct(receiver, type), returnType: returned.value.node }, next);
}

/**
 * In a module, an out fn with no receiver takes &mut NAME.this first, where NAME is the module, so that its body may write the
 * module's out lets. Any other params are returned as they are.
 */
function withModuleReceiver(ctx: Context, params: readonly FnParam[]): readonly FnParam[] {
  if (ctx.moduleBody !== true || ctx.enclosing === undefined || isReceiver(params)) return params;

  const receiver: FnParam = { name: `${ctx.enclosing.name}.this`, type: { kind: TypeKind.Ref, referent: ctx.enclosing, writable: true } };
  return [receiver, ...params];
}

/** The return type of an out fn written after its colon, at pos. &mut NAME.this, where NAME is the enclosing fn, is its own struct. */
function outReturn(ctx: Context, pos: number): Step<TypeExpr> {
  const enclosing = ctx.enclosing;
  const mut = ctx.tokens[pos + 1];
  const struct = ctx.tokens[pos + 2];
  const dot = ctx.tokens[pos + 3];
  const self = ctx.tokens[pos + 4];
  const word = ctx.tokens[pos];
  if (word?.kind === TokenKind.Identifier && word.text === "Void") return parsed({ kind: TypeKind.Void }, pos + 1);

  const reference = word?.kind === TokenKind.Ampersand && mut?.kind === TokenKind.Identifier && mut.text === "mut";
  const ofEnclosing = enclosing !== undefined && struct?.kind === TokenKind.Identifier && struct.text === enclosing.name;
  const isSelf = dot?.kind === TokenKind.Dot && self?.kind === TokenKind.Identifier && self.text === "this";
  if (reference && ofEnclosing && isSelf && enclosing !== undefined) return parsed({ kind: TypeKind.Ref, referent: enclosing, writable: true }, pos + 5);

  return parseType(ctx, pos);
}

/** Whether the braces that open at pos end in this, so the body builds a struct. */
function endsInThis(ctx: Context, pos: number): boolean {
  if (ctx.tokens[pos]?.kind !== TokenKind.OpenBrace) return false;

  let depth = 0;
  for (let at = pos; at < ctx.tokens.length; at++) {
    const kind = ctx.tokens[at]?.kind;
    if (kind === TokenKind.OpenBrace) depth += 1;
    if (kind !== TokenKind.CloseBrace) continue;

    depth -= 1;
    if (depth > 0) continue;

    const last = ctx.tokens[at - 1];
    // NAME.this is a receiver, not a bare this.
    return last?.kind === TokenKind.Identifier && last.text === "this" && ctx.tokens[at - 2]?.kind !== TokenKind.Dot;
  }

  return false;
}

/** Parses an out fn whose body ends in this, a method that builds a struct of its own. pos is the arrow. */
function parseStructOutFn(ctx: Context, name: Token, params: readonly FnParam[], pos: number): Step<Statement> {
  const built = parseThisFn(ctx, name, [], params, pos);
  if (!built.ok || built.value.node.kind !== StatementKind.Fn) return built;

  const fn = built.value.node;
  const receiver = isReceiver(params) ? params[0] : undefined;
  return parsed({ kind: StatementKind.OutFn, name: fn.name, receiver, params: receiver === undefined ? params : params.slice(1), body: fn.body, mutates: changesStruct(receiver, undefined), returnType: fn.returnType.kind === TypeKind.Inferred ? undefined : fn.returnType, thisResult: true }, built.value.next);
}
