import { echoInput } from "../../../../diagnostics/diagnostic.ts";
import { blockNode, moduleName } from "../../parse-base.ts";
import { err, ok } from "../../../../diagnostics/result.ts";
import { Operator, TokenKind } from "../../tokenize.ts";
import { ExprKind, StatementKind, TypeKind, type Expr, type FnParam, type ReturnTypeExpr, type Statement, type StructType, type TypeBound, type TypeExpr } from "../../ast.ts";
import type { Token } from "../../tokenize.ts";
import { parseType } from "../../types/parse-type.ts";
import { receiverNameOf } from "../../forms/receiver-name.ts";
import { RESERVED, describe, malformed, parseExpression, parsed, type Context, type Step } from "../../parse-expr.ts";
import { expectSemicolon } from "../parse-assign.ts";
import { parseBoundedTypeParams } from "./parse-type-params.ts";
import { capturedLets } from "./method-values.ts";

/** The fix for a function declaration that is not written in full. */
const FN_FIX = `write a function as fn name(x: I32) : I32 => x;`;

function problem<T>(ctx: Context, cause: string, why: string): Step<T> {
  return err(malformed(ctx.source, cause, why, FN_FIX));
}

/**
 * Parses "fn NAME [<T, ...>] ( [NAME : TYPE, ...] ) : TYPE => expression ;". The "fn" is at pos. Each
 * type parameter is opaque inside the signature and the body: the body is checked once, for every argument.
 */
export function parseFn(ctx: Context, pos: number): Step<Statement> {
  const name = ctx.tokens[pos + 1];
  if (name?.kind !== TokenKind.Identifier || RESERVED.has(name.text)) {
    return problem(ctx, `${describe(ctx.source, name)}, where a name is required after "fn"`, "a function is declared by a plain name, and the token after fn is not one.");
  }
  if (ctx.modules.has(name.text)) {
    return err(moduleName(ctx, `the fn "${echoInput(name.text)}" at index ${name.index} is named as a module, so it cannot be declared`));
  }

  const angle = ctx.tokens[pos + 2];
  const typeParams = angle?.kind === TokenKind.Operator && angle.op === Operator.Less ? parseBoundedTypeParams(ctx, pos + 3, { names: [], bounds: [] }) : parsed({ names: [], bounds: [] }, pos + 2);
  if (!typeParams.ok) return typeParams;

  const open = ctx.tokens[typeParams.value.next];
  if (open?.kind !== TokenKind.OpenParen) {
    return problem(ctx, `${describe(ctx.source, open)}, where "(" is required after the name of a function`, "a function's parameters are a parenthesized list, and the token after the name is not an opening parenthesis.");
  }

  const types = new Map(ctx.types);
  for (const param of typeParams.value.node.names) types.set(param, { kind: TypeKind.Param, name: param, bound: typeParams.value.node.bounds.find((bound) => bound.name === param)?.bound });

  const inside: Context = { ...ctx, types };

  const params = parseParams(inside, typeParams.value.next + 1, false);
  if (!params.ok) return params;

  const colon = ctx.tokens[params.value.next];
  if (colon?.kind === TokenKind.FatArrow && isReceiver(params.value.node)) return withBounds(ctx, parseMethodFn(inside, name.text, typeParams.value.node.names, params.value.node, params.value.next), typeParams.value.node.bounds);
  if (colon?.kind === TokenKind.FatArrow) return parseThisFn(inside, name, params.value.node, params.value.next);
  if (colon?.kind !== TokenKind.Colon) {
    return problem(ctx, `${describe(ctx.source, colon)}, where ":" and the return type are required after the parameters`, "a function states its return type after the parameters, and the colon is missing.");
  }

  const voidName = ctx.tokens[params.value.next + 1];
  if (voidName?.kind === TokenKind.Identifier && voidName.text === "Void") {
    return withBounds(ctx, parseVoidFn(inside, name.text, typeParams.value.node.names, params.value.node, params.value.next + 2), typeParams.value.node.bounds);
  }

  const returnType = parseType(inside, params.value.next + 1);
  if (!returnType.ok) return returnType;

  const arrow = ctx.tokens[returnType.value.next];
  if (arrow?.kind !== TokenKind.FatArrow) {
    return problem(ctx, `${describe(ctx.source, arrow)}, where "=>" is required after the return type`, "the body follows =>, and the arrow is missing after the return type.");
  }

  const body = parseExpression(inside, returnType.value.next + 1);
  if (!body.ok) return body;

  const semi = expectSemicolon(ctx, body.value.next);
  if (!semi.ok) return semi;

  return parsed(
    {
      kind: StatementKind.Fn,
      name: name.text,
      typeParams: typeParams.value.node.names,
      typeBounds: typeParams.value.node.bounds,
      params: params.value.node,
      returnType: returnType.value.node,
      body: body.value.node,
    },
    semi.value,
  );
}

/**
 * Parses "fn NAME ( ... ) : Void => body ;". A braced body may end in no expression, and then it gives the Void value.
 * pos is the arrow.
 */
/** The statement with the bounds of its type parameters. Only a fn takes bounds, so any other statement with one is an error. */
function withBounds(ctx: Context, step: Step<Statement>, bounds: readonly TypeBound[]): Step<Statement> {
  if (!step.ok || bounds.length === 0) return step;
  if (step.value.node.kind !== StatementKind.Fn) {
    return problem(ctx, `the type parameter "${bounds[0]?.name ?? ""}" has a bound on a fn that is not a method with a return type`, "a bound is checked at each call of a fn, and only a method or a fn with a return type is called that way here.");
  }

  return parsed({ ...step.value.node, typeBounds: bounds }, step.value.next);
}

function parseVoidFn(ctx: Context, name: string, typeParams: readonly string[], params: readonly FnParam[], pos: number): Step<Statement> {
  const arrow = ctx.tokens[pos];
  if (arrow?.kind !== TokenKind.FatArrow) {
    return problem(ctx, `${describe(ctx.source, arrow)}, where "=>" is required after the return type`, "the body follows =>, and the arrow is missing after the return type.");
  }

  const opener = ctx.tokens[pos + 1];
  const inside: Context = opener?.kind === TokenKind.OpenBrace ? { ...ctx, voidBody: pos + 1 } : ctx;
  const body = parseExpression(inside, pos + 1);
  if (!body.ok) return body;

  const semi = expectSemicolon(ctx, body.value.next);
  if (!semi.ok) return semi;

  return parsed({ kind: StatementKind.Fn, name, typeParams, params, returnType: { kind: TypeKind.Void }, body: body.value.node }, semi.value);
}

/** Whether the first parameter is a receiver, written &NAME.this, whose name holds a dot and so is never a plain name. */
function isReceiver(params: readonly FnParam[]): boolean {
  return params[0]?.name.endsWith(".this") === true;
}

/**
 * Parses "fn NAME ( &STRUCT.this, ... ) => body ;" as a method of STRUCT. The body's type is the return type, which is
 * not written: a braced body that ends in no expression returns Void. A braced body needs no ";" after its "}". pos is the arrow.
 */
function parseMethodFn(ctx: Context, name: string, typeParams: readonly string[], params: readonly FnParam[], pos: number): Step<Statement> {
  const braced = ctx.tokens[pos + 1]?.kind === TokenKind.OpenBrace;
  const inside: Context = braced ? { ...ctx, voidBody: pos + 1 } : ctx;
  const body = parseExpression(inside, pos + 1);
  if (!body.ok) return body;

  let next = body.value.next;
  if (body.value.node.kind !== ExprKind.Block || ctx.tokens[next]?.kind === TokenKind.Semicolon) {
    const semi = expectSemicolon(ctx, next);
    if (!semi.ok) return semi;

    next = semi.value;
  }

  const endsInNothing = body.value.node.kind === ExprKind.Block && body.value.node.result.kind === ExprKind.Void;
  const returnType: ReturnTypeExpr = endsInNothing ? { kind: TypeKind.Void } : { kind: TypeKind.Inferred };
  return parsed({ kind: StatementKind.Fn, name, typeParams, params, returnType, body: body.value.node }, next);
}

/**
 * Parses "fn NAME ( ... ) => body ;" whose body ends in this. The fn has no return type: the name stands for the
 * struct it returns, which the checker gives the out names of the body. pos is the arrow.
 */
function parseThisFn(ctx: Context, name: Token, params: readonly FnParam[], pos: number): Step<Statement> {
  if (name.kind !== TokenKind.Identifier) return problem(ctx, "the name of a function is not a name", "a function is declared by a plain name.");

  const placeholder: StructType = { kind: TypeKind.Struct, name: name.text, id: name.index, params: [], args: [], fields: [] };
  const body = parseExpression({ ...ctx, enclosing: placeholder, moduleBody: false }, pos + 1);
  if (!body.ok) return body;

  // The parameters that the out fns of the body read become out lets, so the out fns see them as fields of the struct.
  const block = body.value.node;
  const captured = block.kind === ExprKind.Block ? capturedLets(params, block.statements) : [];
  const bodyWithCaptures = block.kind === ExprKind.Block ? blockNode([...captured, ...block.statements], block.result) : block;
  const result = markOut(bodyWithCaptures);
  if (result === undefined) {
    return problem(ctx, `the body of "${name.text}" does not end in this, so it has no return type`, "a function without a return type returns the struct of its out names, and only a body that ends in this makes that struct.");
  }

  // A block body ends the fn without a semicolon, as a block ends an if.
  let next = body.value.next;
  if (body.value.node.kind !== ExprKind.Block || ctx.tokens[next]?.kind === TokenKind.Semicolon) {
    const semi = expectSemicolon(ctx, next);
    if (!semi.ok) return semi;

    next = semi.value;
  }

  return parsed({ kind: StatementKind.Fn, name: name.text, typeParams: [], params, returnType: placeholder, body: result, thisResult: true }, next);
}

/** The body with its result marked as the result of a fn, or undefined when the body does not end in this. */
export function markOut(body: Expr): Expr | undefined {
  if (body.kind === ExprKind.ThisScope) return { kind: ExprKind.ThisScope, out: true };
  if (body.kind === ExprKind.Block && body.result.kind === ExprKind.ThisScope) return { ...body, result: { kind: ExprKind.ThisScope, out: true } };

  return undefined;
}

/**
 * Parses "fn NAME ( out PARAM : TYPE, ... ) => expression ;" as an out fn, which has no return type. The "fn" is at pos.
 * Its params are written with out, since the method takes them from its caller; a fn without out takes none.
 */
export function parseOutFn(ctx: Context, pos: number): Step<Statement> {
  const name = ctx.tokens[pos + 1];
  if (name?.kind !== TokenKind.Identifier || RESERVED.has(name.text)) {
    return problem(ctx, `${describe(ctx.source, name)}, where a name is required after "out fn"`, "an out fn is declared by a plain name, and the token after fn is not one.");
  }
  if (ctx.modules.has(name.text)) {
    return err(moduleName(ctx, `the out fn "${echoInput(name.text)}" at index ${name.index} is named as a module, so it cannot be declared`));
  }

  const open = ctx.tokens[pos + 2];
  if (open?.kind !== TokenKind.OpenParen) {
    return problem(ctx, `${describe(ctx.source, open)}, where "(" is required after the name of an out fn`, "an out fn's parameters are a parenthesized list, and the token after the name is not an opening parenthesis.");
  }

  const params = parseParams(ctx, pos + 3, true);
  if (!params.ok) return params;

  const listed = withModuleReceiver(ctx, params.value.node);

  if (ctx.tokens[params.value.next]?.kind === TokenKind.Colon) return parseVoidOutFn(ctx, name.text, listed, params.value.next + 1);

  const arrow = ctx.tokens[params.value.next];
  if (arrow?.kind !== TokenKind.FatArrow) {
    return problem(ctx, `${describe(ctx.source, arrow)}, where "=>" is required after the parameters of an out fn`, "an out fn has no return type, since its type is the type of its body, so the arrow follows the parameters directly.");
  }

  const body = parseExpression(ctx, params.value.next + 1);
  if (!body.ok) return body;

  // In a module, a braced body needs no ";", as a block ends the body of a Void fn.
  const braced = ctx.moduleBody === true && ctx.tokens[params.value.next + 1]?.kind === TokenKind.OpenBrace;
  const end = braced && ctx.tokens[body.value.next]?.kind !== TokenKind.Semicolon ? ok(body.value.next) : expectSemicolon(ctx, body.value.next);
  if (!end.ok) return end;

  const receiver = isReceiver(listed) ? listed[0] : undefined;
  const rest = receiver === undefined ? listed : listed.slice(1);
  const returned = moduleReturn(ctx, body.value.node);
  if (returned !== undefined) {
    return parsed({ kind: StatementKind.OutFn, name: name.text, receiver, params: rest, body: body.value.node, mutates: true, returnType: returned }, end.value);
  }

  return parsed({ kind: StatementKind.OutFn, name: name.text, receiver, params: rest, body: body.value.node }, end.value);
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
  if (returned === undefined) {
    return problem(ctx, `${describe(ctx.source, ctx.tokens[pos - 1])}, where "=>" is required after the parameters of an out fn`, "an out fn has no return type, since its type is the type of its body, so the arrow follows the parameters directly.");
  }

  const receiver = isReceiver(params) ? params[0] : undefined;
  if (returned.type.kind === TypeKind.Ref && !(receiver?.type.kind === TypeKind.Ref && receiver.type.writable)) {
    return problem(ctx, `the out fn "${name}" returns &mut ${ctx.enclosing?.name ?? ""}.this, so its receiver must be &mut ${ctx.enclosing?.name ?? ""}.this`, "a reference to the struct can be returned only from a receiver that is itself a mutable reference to it.");
  }

  const arrow = ctx.tokens[returned.next];
  if (arrow?.kind !== TokenKind.FatArrow) {
    return problem(ctx, `${describe(ctx.source, arrow)}, where "=>" is required after the return type`, "the body follows =>, and the arrow is missing after the return type.");
  }

  const opener = ctx.tokens[returned.next + 1];
  const inside: Context = opener?.kind === TokenKind.OpenBrace ? { ...ctx, voidBody: returned.next + 1 } : ctx;
  const body = parseExpression(inside, returned.next + 1);
  if (!body.ok) return body;

  // A braced body ends the fn without a semicolon, as a block ends an if.
  let next = body.value.next;
  if (body.value.node.kind !== ExprKind.Block || ctx.tokens[next]?.kind === TokenKind.Semicolon) {
    const semi = expectSemicolon(ctx, next);
    if (!semi.ok) return semi;

    next = semi.value;
  }

  const rest = receiver === undefined ? params : params.slice(1);
  return parsed({ kind: StatementKind.OutFn, name, receiver, params: rest, body: body.value.node, mutates: true, returnType: returned.type }, next);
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

/** The return type of an out fn and the token after it. */
interface OutReturn {
  readonly type: TypeExpr;
  readonly next: number;
}

/**
 * The return type of an out fn written after its colon, at pos: Void, or &mut NAME.this where NAME is the enclosing fn, which
 * returns a reference to its own struct. next is the token after the type. Undefined for any other type.
 */
function outReturn(ctx: Context, pos: number): OutReturn | undefined {
  const word = ctx.tokens[pos];
  if (word?.kind === TokenKind.Identifier && word.text === "Void") return { type: { kind: TypeKind.Void }, next: pos + 1 };

  const enclosing = ctx.enclosing;
  const mut = ctx.tokens[pos + 1];
  const struct = ctx.tokens[pos + 2];
  const dot = ctx.tokens[pos + 3];
  const self = ctx.tokens[pos + 4];
  const reference = ctx.tokens[pos]?.kind === TokenKind.Ampersand && mut?.kind === TokenKind.Identifier && mut.text === "mut";
  const ofEnclosing = enclosing !== undefined && struct?.kind === TokenKind.Identifier && struct.text === enclosing.name;
  const isSelf = dot?.kind === TokenKind.Dot && self?.kind === TokenKind.Identifier && self.text === "this";
  if (!reference || !ofEnclosing || !isSelf || enclosing === undefined) return undefined;

  return { type: { kind: TypeKind.Ref, referent: enclosing, writable: true }, next: pos + 5 };
}

/** Parses the parameters after "(", through the ")". There may be none. Each one of an out fn is written with out. */
function parseParams(ctx: Context, pos: number, outFn = false): Step<readonly FnParam[]> {
  if (ctx.tokens[pos]?.kind === TokenKind.CloseParen) return parsed([], pos + 1);

  return parseParamsFrom(ctx, pos, [], outFn);
}

/** Parses one "[out] NAME : TYPE" at pos, then the rest. before holds the parameters already parsed. */
function parseParamsFrom(ctx: Context, pos: number, before: readonly FnParam[], outFn: boolean): Step<readonly FnParam[]> {
  if (before.length === 0 && (isReceiverStart(ctx, pos) || (outFn && isThisWord(ctx, pos)))) return parseReceiver(ctx, pos, outFn);

  const first = ctx.tokens[pos];
  const marked = first?.kind === TokenKind.Identifier && first.text === "out" && ctx.tokens[pos + 1]?.kind === TokenKind.Identifier;
  if (marked !== outFn) {
    return outFn
      ? problem(ctx, `${describe(ctx.source, first)}, where "out" is required before a parameter of an out fn`, "a parameter of an out fn is written out NAME : TYPE, so the method can take it from its caller.")
      : problem(ctx, `"out" is written before a parameter of a fn that is not an out fn`, "out marks a parameter of an out fn only, and this fn is not one.");
  }

  const at = marked ? pos + 1 : pos;
  const name = ctx.tokens[at];
  if (name?.kind !== TokenKind.Identifier || RESERVED.has(name.text)) {
    return problem(ctx, `${describe(ctx.source, name)}, where a parameter name is required`, "each parameter starts with its name, and the token here is not a name.");
  }
  if (before.some((param) => param.name === name.text)) {
    return problem(ctx, `the parameter "${name.text}" at index ${name.index} is declared twice`, "a parameter name can be used once in a parameter list, and this one already is.");
  }

  const colon = ctx.tokens[at + 1];
  if (colon?.kind !== TokenKind.Colon) {
    return problem(ctx, `${describe(ctx.source, colon)}, where ":" and a type are required after a parameter name`, "each parameter is written as its name, a colon, and its type.");
  }

  const type = parseType(ctx, at + 2);
  if (!type.ok) return type;

  const params = [...before, { name: name.text, type: type.value.node }];
  const next = ctx.tokens[type.value.next];
  if (next?.kind === TokenKind.Comma) return parseParamsFrom(ctx, type.value.next + 1, params, outFn);
  if (next?.kind === TokenKind.CloseParen) return parsed(params, type.value.next + 1);

  return problem(ctx, `${describe(ctx.source, next)}, where "," or ")" is required after a parameter`, "the parameter list has no comma or closing parenthesis after this parameter.");
}

/**
 * Whether the tokens at pos start a receiver: a reference, a type followed by .this, or [ for an array type. A plain
 * parameter is NAME : TYPE, so an opening bracket can only start a receiver.
 */
function isReceiverStart(ctx: Context, pos: number): boolean {
  if (ctx.tokens[pos]?.kind === TokenKind.Ampersand || ctx.tokens[pos]?.kind === TokenKind.OpenBracket) return true;

  return ctx.tokens[pos]?.kind === TokenKind.Identifier && ctx.tokens[pos + 1]?.kind === TokenKind.Dot;
}

/** Whether the token at pos is the word this, which starts a receiver written without its struct. */
function isThisWord(ctx: Context, pos: number): boolean {
  const token = ctx.tokens[pos];
  return token?.kind === TokenKind.Identifier && token.text === "this";
}

/**
 * Parses the receiver at pos, then the rest of the parameters. The receiver is written T.this for a value of any type T, &T.this for a
 * shared reference, or &mut T.this for a mutable one. It is named T.this, which no plain name can be. An out fn keeps the struct rules.
 */
function parseReceiver(ctx: Context, pos: number, outFn: boolean): Step<readonly FnParam[]> {
  if (outFn) return parseOutReceiver(ctx, pos);

  const amp = ctx.tokens[pos]?.kind === TokenKind.Ampersand;
  const word = ctx.tokens[pos + 1];
  const writable = amp && word?.kind === TokenKind.Identifier && word.text === "mut";
  const at = amp ? pos + (writable ? 2 : 1) : pos;
  const typed = parseType(ctx, at);
  if (!typed.ok) return typed;

  const dot = ctx.tokens[typed.value.next];
  const this_ = ctx.tokens[typed.value.next + 1];
  if (dot?.kind !== TokenKind.Dot || this_?.kind !== TokenKind.Identifier || this_.text !== "this") {
    return problem(ctx, `${describe(ctx.source, dot)}, where ".this" is required after the type of the receiver`, "a method's first parameter is the receiver, written T.this, &T.this, or &mut T.this, and the tokens after its type are not that.");
  }

  const value = typed.value.node;
  if (value.kind === TypeKind.Struct && value.params.length > 0) {
    return problem(ctx, `"${value.name}" is a struct with type parameters`, "a receiver has one type, and a generic struct has no single type until it is given arguments.");
  }

  const type: TypeExpr = amp ? { kind: TypeKind.Ref, referent: value, writable } : value;
  const params: readonly FnParam[] = [{ name: receiverNameOf(ctx, at, value, typed.value.next), type }];
  const next = ctx.tokens[typed.value.next + 2];
  if (next?.kind === TokenKind.Comma) return parseParamsFrom(ctx, typed.value.next + 3, params, outFn);
  if (next?.kind === TokenKind.CloseParen) return parsed(params, typed.value.next + 3);

  return problem(ctx, `${describe(ctx.source, next)}, where "," or ")" is required after the receiver`, "the receiver is the only parameter before the rest of the list, so a comma or closing parenthesis must follow it.");
}

/**
 * Parses the receiver of an out fn at pos: &NAME.this for a shared reference, &mut NAME.this for a mutable reference, or NAME.this
 * for the struct value itself. NAME must be the struct of the enclosing fn, or a struct without type parameters. NAME. may be
 * left out, so &this, &mut this, and this name the struct of the enclosing fn.
 */
function parseOutReceiver(ctx: Context, pos: number): Step<readonly FnParam[]> {
  const amp = ctx.tokens[pos]?.kind === TokenKind.Ampersand;
  const word = ctx.tokens[pos + 1];
  const writable = amp && word?.kind === TokenKind.Identifier && word.text === "mut";
  const at = amp ? pos + (writable ? 2 : 1) : pos;
  const short = isThisWord(ctx, at) && ctx.tokens[at + 1]?.kind !== TokenKind.Dot;
  if (short) return parseShortReceiver(ctx, at, amp, writable);

  const struct = ctx.tokens[at];
  const dot = ctx.tokens[at + 1];
  const this_ = ctx.tokens[at + 2];
  if (struct?.kind !== TokenKind.Identifier || dot?.kind !== TokenKind.Dot || this_?.kind !== TokenKind.Identifier || this_.text !== "this") {
    return problem(ctx, `${describe(ctx.source, struct)}, where "NAME.this" is required for the receiver`, "a method's first parameter is the receiver, written &STRUCT.this, &mut STRUCT.this, or STRUCT.this, and the tokens here are not that.");
  }

  const declared: TypeExpr | undefined = struct.text === ctx.enclosing?.name ? ctx.enclosing : ctx.types.get(struct.text);
  if (declared === undefined && ctx.enclosing !== undefined) {
    return problem(ctx, `"${struct.text}" is not the fn "${ctx.enclosing.name}" whose body holds this out fn, so its receiver must name that fn`, "a receiver of an out fn names the struct of the nearest enclosing fn without a return type, and this name is neither that fn nor a struct in scope.");
  }
  if (declared?.kind !== TypeKind.Struct || declared.params.length > 0) {
    return problem(ctx, `"${struct.text}" is not a struct declared without type parameters`, "a receiver is a struct or a reference to one, and the name before .this is not a struct.");
  }

  const type: TypeExpr = amp ? { kind: TypeKind.Ref, referent: declared, writable } : declared;
  return parseAfterOutReceiver(ctx, at + 3, { name: `${struct.text}.this`, type });
}

/** Parses the receiver written as this alone, at pos, which names the struct of the enclosing fn. */
function parseShortReceiver(ctx: Context, pos: number, amp: boolean, writable: boolean): Step<readonly FnParam[]> {
  const enclosing = ctx.enclosing;
  if (enclosing === undefined) {
    return problem(
      ctx,
      `the receiver "this" at index ${ctx.tokens[pos]?.index ?? ctx.source.length} has no enclosing struct`,
      "this, &this, and &mut this name the struct of the nearest enclosing fn without a return type, and this out fn is in none.",
    );
  }

  const type: TypeExpr = amp ? { kind: TypeKind.Ref, referent: enclosing, writable } : enclosing;
  return parseAfterOutReceiver(ctx, pos + 1, { name: `${enclosing.name}.this`, type });
}

/** Parses the rest of an out fn's parameter list after its receiver, from the token at pos. */
function parseAfterOutReceiver(ctx: Context, pos: number, receiver: FnParam): Step<readonly FnParam[]> {
  const next = ctx.tokens[pos];
  if (next?.kind === TokenKind.Comma) return parseParamsFrom(ctx, pos + 1, [receiver], true);
  if (next?.kind === TokenKind.CloseParen) return parsed([receiver], pos + 1);

  return problem(ctx, `${describe(ctx.source, next)}, where "," or ")" is required after the receiver`, "the receiver is the only parameter before the rest of the list, so a comma or closing parenthesis must follow it.");
}
