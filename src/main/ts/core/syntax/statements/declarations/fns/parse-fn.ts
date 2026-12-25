import { locate } from "../../../../diagnostics/locate.ts";
import { echoInput } from "../../../../diagnostics/diagnostic.ts";
import { moduleParam, blockNode, memberNameProblem, moduleName, voidResult } from "../../../base/parse-base.ts";
import { err, ok } from "../../../../diagnostics/result.ts";
import { Operator, TokenKind } from "../../../base/tokenize.ts";
import { ExprKind, StatementKind, TypeKind, type Expr, type FnParam, type ReturnTypeExpr, type Statement, type StructType, type TypeBound, type TypeExpr } from "../../../base/ast.ts";
import type { Token } from "../../../base/tokenize.ts";
import { parseDeclaredType, parseType } from "../../../types/parsing/parse-type.ts";
import { parseRefinement } from "../../../types/parsing/parse-refinement.ts";
import { receiverNameOf } from "../../../forms/receiver-name.ts";
import { RESERVED, describe, malformed, parseExpression, parsed, type Context, type Step } from "../../../forms/parse-expr.ts";
import { parseAsyncBody } from "./parse-async.ts";
import { expectSemicolon } from "../../simple/parse-assign.ts";
import { parseBoundedTypeParams, withTypeParams } from "../generics/parse-type-params.ts";
import { structMembers } from "./members.ts";
import { parseOutReceiver } from "./parse-out-receiver.ts";
import { whenResult } from "../../../../diagnostics/result-loops.ts";

/** The fix for a function declaration that is not written in full. */
const FN_FIX = `write a function as fn name(x: I32) : I32 => x;`;

export function problem<T>(ctx: Context, cause: string, why: string): Step<T> {
  return err(malformed(ctx.source, cause, why, FN_FIX));
}

/**
 * Parses "fn NAME [<T, ...>] ( [NAME : TYPE, ...] ) : TYPE => expression ;". The "fn" is at pos. Each
 * type parameter is opaque inside the signature and the body: the body is checked once, for every argument.
 */
export function parseFn(ctx: Context, pos: number, asynchronous = false): Step<Statement> {
  const name = ctx.tokens[pos + 1];
  if (name?.kind !== TokenKind.Identifier || RESERVED.has(name.text)) {
    return problem(ctx, `${describe(ctx.source, name)}, where a name is required after "fn"`, "a function is declared by a plain name, and the token after fn is not one.");
  }
  if (ctx.modules.has(name.text)) {
    return err(moduleName(ctx, `the fn "${echoInput(name.text)}" at ${locate(ctx.source, name.index)} is named as a module, so it cannot be declared`));
  }

  const angle = ctx.tokens[pos + 2];
  const typeParams = angle?.kind === TokenKind.Operator && angle.op === Operator.Less ? parseBoundedTypeParams(ctx, pos + 3, { names: [], bounds: [] }) : parsed({ names: [], bounds: [] }, pos + 2);
  return typeParams.andThen((typeParamsValue) => {
    const open = ctx.tokens[typeParamsValue.next];
    if (open?.kind !== TokenKind.OpenParen) {
      return problem(ctx, `${describe(ctx.source, open)}, where "(" is required after the name of a function`, "a function's parameters are a parenthesized list, and the token after the name is not an opening parenthesis.");
    }

    const inside: Context = { ...withTypeParams(ctx, typeParamsValue.node.names, typeParamsValue.node.bounds), asyncName: undefined };

    const params = parseParams(inside, typeParamsValue.next + 1, false);
    return params.andThen((paramsValue) => {
      const colon = ctx.tokens[paramsValue.next];
      if (asynchronous && (colon?.kind !== TokenKind.Colon || isReceiver(paramsValue.node))) {
        return err(malformed(ctx.source, `the async fn "${echoInput(name.text)}" at ${locate(ctx.source, name.index)} has no written result type, or takes a receiver`, "the continuation of an async fn takes its result, so the type must be written, and a method cannot be async yet.", "write a plain fn with its result type, such as async fn f() : U8 => 1U8;"));
      }

      const exported = paramsValue.node.some((param) => param.out === true);
      if (colon?.kind === TokenKind.Colon && exported) return outOutside(ctx);

      const unreadable = isReceiver(paramsValue.node) ? memberNameProblem(ctx, name) : undefined;
      if (unreadable !== undefined) return err(unreadable);
      if (colon?.kind === TokenKind.FatArrow && isReceiver(paramsValue.node)) return withBounds(ctx, parseMethodFn(inside, name.text, typeParamsValue.node.names, paramsValue.node, paramsValue.next), typeParamsValue.node.bounds);
      if (colon?.kind === TokenKind.FatArrow) {
        const fn = parseThisFn(inside, name, typeParamsValue.node.names, paramsValue.node, paramsValue.next);
        if (exported && fn.match(({ node }) => !(node.kind === StatementKind.Fn && node.thisResult === true), () => false)) return outOutside(ctx);

        return typeParamsValue.node.names.length === 0 ? fn : withBounds(ctx, writtenResult(ctx, fn), typeParamsValue.node.bounds);
      }
      if (colon?.kind !== TokenKind.Colon) {
        return problem(ctx, `${describe(ctx.source, colon)}, where ":" and the return type are required after the parameters`, "a function states its return type after the parameters, and the colon is missing.");
      }

      if (asynchronous) {
        const nothing = voidResult(inside, paramsValue.next + 1);
        const result = nothing ?? parseType(inside, paramsValue.next + 1);
        return result.andThen((resultValue) => {
          const header = { name, typeParams: typeParamsValue.node.names, params: paramsValue.node, result: resultValue.node, arrow: resultValue.next };
          return withBounds(ctx, parseAsyncBody(inside, header, parseExpression), typeParamsValue.node.bounds);
        });
      }

      if (voidResult(ctx, paramsValue.next + 1) !== undefined) {
        return withBounds(ctx, parseVoidFn(inside, name.text, typeParamsValue.node.names, paramsValue.node, paramsValue.next + 2), typeParamsValue.node.bounds);
      }

      const returnType = parseType(inside, paramsValue.next + 1);
      return returnType.andThen((returnTypeValue): Step<Statement> => {
        const arrow = ctx.tokens[returnTypeValue.next];
        if (arrow?.kind !== TokenKind.FatArrow) {
          return problem(ctx, `${describe(ctx.source, arrow)}, where "=>" is required after the return type`, "the body follows =>, and the arrow is missing after the return type.");
        }

        const braces = ctx.tokens[returnTypeValue.next + 1]?.kind === TokenKind.OpenBrace ? { returnBody: returnTypeValue.next + 1 } : {};
        const body = parseExpression({ ...inside, ...braces }, returnTypeValue.next + 1);
        return body.andThen((bodyValue) => {
          // A braced body ends the fn without a semicolon, as a block ends an if.
          let end = bodyValue.next;
          // The braces are read from the tokens, since a braced body with no statements is kept as its bare expression.
          const braced = ctx.tokens[returnTypeValue.next + 1]?.kind === TokenKind.OpenBrace && ctx.tokens[end - 1]?.kind === TokenKind.CloseBrace;
          return whenResult(!braced || ctx.tokens[end]?.kind === TokenKind.Semicolon, () => {
            return expectSemicolon(ctx, end).andThen((semi) => {
              end = semi;
              return ok(undefined);
            });
          }).andThen(() => parsed(
            {
              kind: StatementKind.Fn,
              name: name.text,
              typeParams: typeParamsValue.node.names,
              typeBounds: typeParamsValue.node.bounds,
              params: paramsValue.node,
              returnType: returnTypeValue.node,
              body: bodyValue.node,
            },
            end,
          ));
        });
      });
    });
  });
}

/**
 * Parses "fn NAME ( ... ) : Void => body ;". A braced body may end in no expression, and then it gives the Void value.
 * pos is the arrow.
 */
function outOutside<T>(ctx: Context): Step<T> {
  return problem(ctx, `"out" is written before a parameter of a fn that is not an out fn`, "out makes a parameter a field of the struct its fn returns, and this fn does not end in this.");
}

/** The statement with the bounds of its type parameters. Only a fn takes bounds, so any other statement with one is an error. */
function withBounds(ctx: Context, step: Step<Statement>, bounds: readonly TypeBound[]): Step<Statement> {
  if (bounds.length === 0) return step;

  return step.andThen(({ node, next }): Step<Statement> => {
    if (node.kind !== StatementKind.Fn) {
      return problem(ctx, `the type parameter "${bounds[0]?.name ?? ""}" has a bound on a fn that is not a method with a return type`, "a bound is checked at each call of a fn, and only a method or a fn with a return type is called that way here.");
    }

    return parsed({ ...node, typeBounds: bounds }, next);
  });
}

function parseVoidFn(ctx: Context, name: string, typeParams: readonly string[], params: readonly FnParam[], pos: number): Step<Statement> {
  const arrow = ctx.tokens[pos];
  if (arrow?.kind !== TokenKind.FatArrow) {
    return problem(ctx, `${describe(ctx.source, arrow)}, where "=>" is required after the return type`, "the body follows =>, and the arrow is missing after the return type.");
  }

  const opener = ctx.tokens[pos + 1];
  const inside: Context = opener?.kind === TokenKind.OpenBrace ? { ...ctx, voidBody: pos + 1 } : ctx;
  const body = parseExpression(inside, pos + 1);
  return body.andThen((bodyValue) => expectSemicolon(ctx, bodyValue.next).andThen((semi) => parsed({ kind: StatementKind.Fn, name, typeParams, params, returnType: { kind: TypeKind.Void }, body: bodyValue.node }, semi)));
}

/** Whether the first parameter is a receiver, written &NAME.this, whose name holds a dot and so is never a plain name. */
export function isReceiver(params: readonly FnParam[]): boolean {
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
  return body.andThen((bodyValue) => {
    let next = bodyValue.next;
    // The braces are read from the tokens, since a braced body with no statements is kept as its bare expression.
    const closed = braced && ctx.tokens[next - 1]?.kind === TokenKind.CloseBrace;
    return whenResult(!closed || ctx.tokens[next]?.kind === TokenKind.Semicolon, () => {
      return expectSemicolon(ctx, next).andThen((semi) => {
        next = semi;
        return ok(undefined);
      });
    }).andThen(() => {
      const endsInNothing = bodyValue.node.kind === ExprKind.Block && bodyValue.node.result.kind === ExprKind.Void;
      const returnType: ReturnTypeExpr = endsInNothing ? { kind: TypeKind.Void } : { kind: TypeKind.Inferred };
      return parsed({ kind: StatementKind.Fn, name, typeParams, params, returnType, body: outResults(bodyValue.node) }, next);
    });
  });
}

/**
 * Parses "fn NAME ( ... ) => body ;" whose body ends in this. The fn has no return type: the name stands for the
 * struct it returns, which the checker gives the out names of the body. pos is the arrow.
 */
export function parseThisFn(ctx: Context, name: Token, typeParams: readonly string[], params: readonly FnParam[], pos: number): Step<Statement> {
  if (name.kind !== TokenKind.Identifier) return problem(ctx, "the name of a function is not a name", "a function is declared by a plain name.");

  const template: StructType = { kind: TypeKind.Struct, name: name.text, id: name.index, params: typeParams, args: [], fields: [], fromFn: typeParams.length > 0, satisfied: [], declared: typeParams.flatMap((param) => ctx.types.get(param) ?? []) };
  // A generic struct-fn returns the instance of its struct for its own parameters.
  const own = template.declared ?? [];
  const placeholder: StructType = typeParams.length === 0 ? template : { ...template, params: [], args: own, template };
  const opened = ctx.tokens[pos + 1]?.kind === TokenKind.OpenBrace ? pos + 1 : undefined;
  const body = parseExpression({ ...ctx, enclosing: placeholder, moduleBody: false, voidBody: opened }, pos + 1);
  return body.andThen((bodyValue): Step<Statement> => {
    // What the methods of the body use becomes fields and methods of the struct.
    const block = bodyValue.node;
    const statements = block.kind === ExprKind.Block ? block.statements : [];
    const members = structMembers(name.text, params, statements, block.kind === ExprKind.Block ? block.result : block);
    const bodyWithCaptures = members.length === 0 ? block : blockNode([...members], block.kind === ExprKind.Block ? block.result : block);
    const result = markOut(bodyWithCaptures);
    if (result === undefined) return parseValueFn(ctx, name.text, typeParams, params, pos);

    // The params, lets, and fns of a struct-fn are its members.
    const names = [...params.map((param) => param.name), ...statements.flatMap((stmt) => (stmt.kind === StatementKind.Let || stmt.kind === StatementKind.Fn ? [stmt.name] : []))];
    const refused = memberNameProblem(ctx, name, names.find((member) => member === "await"));
    if (refused !== undefined) return err(refused);

    // A block body ends the fn without a semicolon, as a block ends an if.
    let next = bodyValue.next;
    const braced = opened !== undefined && ctx.tokens[next - 1]?.kind === TokenKind.CloseBrace;
    return whenResult(!braced || ctx.tokens[next]?.kind === TokenKind.Semicolon, () => {
      return expectSemicolon(ctx, next).andThen((semi) => {
        next = semi;
        return ok(undefined);
      });
    }).andThen(() => parsed({ kind: StatementKind.Fn, name: name.text, typeParams, params, returnType: placeholder, body: result, thisResult: true }, next));
  });
}

/**
 * Parses "fn NAME ( ... ) => body ;" whose body does not end in this. The fn has no return type written, so its result has the
 * type of its body, as a lambda's does. pos is the arrow.
 */
function parseValueFn(ctx: Context, name: string, typeParams: readonly string[], params: readonly FnParam[], pos: number): Step<Statement> {
  const opened = ctx.tokens[pos + 1]?.kind === TokenKind.OpenBrace;
  const body = parseExpression(opened ? { ...ctx, voidBody: pos + 1 } : ctx, pos + 1);
  return body.andThen((bodyValue) => {
    // A braced body ends the fn without a semicolon, as a block ends an if.
    let next = bodyValue.next;
    const braced = opened && ctx.tokens[next - 1]?.kind === TokenKind.CloseBrace;
    return whenResult(!braced || ctx.tokens[next]?.kind === TokenKind.Semicolon, () => {
      return expectSemicolon(ctx, next).andThen((semi) => {
        next = semi;
        return ok(undefined);
      });
    }).andThen(() => {
      // A body that ends in a statement gives no value.
      const endsInNothing = bodyValue.node.kind === ExprKind.Block && bodyValue.node.result.kind === ExprKind.Void;
      const returnType: ReturnTypeExpr = endsInNothing ? { kind: TypeKind.Void } : { kind: TypeKind.Inferred };
      return parsed({ kind: StatementKind.Fn, name, typeParams, params, returnType, body: outResults(bodyValue.node) }, next);
    });
  });
}

/** A generic fn whose body does not end in this must write its return type, since a call gives its type arguments to that type. */
function writtenResult(ctx: Context, step: Step<Statement>): Step<Statement> {
  return step.andThen(({ node }) => {
    if (node.kind !== StatementKind.Fn || node.thisResult === true || node.returnType.kind === TypeKind.Void) return step;

    return problem(ctx, `the generic fn "${echoInput(node.name)}" does not write its return type`, "the result of a generic fn depends on the type arguments of each call, so its return type is written.");
  });
}

/** The body with its result marked as the result of a fn, or undefined when the body does not end in this. */
export function markOut(body: Expr): Expr | undefined {
  if (body.kind === ExprKind.ThisScope) return outResults(body);
  if (body.kind === ExprKind.Block && body.result.kind === ExprKind.ThisScope) return outResults(body);

  return undefined;
}

/**
 * The body with each this that can give the result of the fn marked out, so the result holds only the out lets. A result place
 * is the value of the body, of an if or match leaf, of a block that holds one, and of a yield or return that leaves the body.
 * A this in a let's value is not marked, since it stays a local value.
 */
export function outResults(body: Expr): Expr {
  if (body.kind === ExprKind.ThisScope) return { kind: ExprKind.ThisScope, out: true };
  if (body.kind === ExprKind.Block) return { ...body, statements: body.statements.map(outStatement), result: outResults(body.result) };
  if (body.kind === ExprKind.If) return { ...body, thenBranch: outResults(body.thenBranch), elseBranch: outResults(body.elseBranch) };
  if (body.kind === ExprKind.Match) return { ...body, arms: body.arms.map((arm) => ({ ...arm, value: outResults(arm.value) })) };

  return body;
}

/** The statement with the results it leaves the body with marked, as outResults marks them. */
function outStatement(stmt: Statement): Statement {
  if (stmt.kind === StatementKind.Yield || stmt.kind === StatementKind.Return) return { ...stmt, value: outResults(stmt.value) };
  if (stmt.kind === StatementKind.If) return { ...stmt, thenBranch: stmt.thenBranch.map(outStatement), elseBranch: stmt.elseBranch?.map(outStatement) };
  if (stmt.kind === StatementKind.While || stmt.kind === StatementKind.For) return { ...stmt, body: stmt.body.map(outStatement) };
  if (stmt.kind === StatementKind.Block) return { ...stmt, statements: stmt.statements.map(outStatement) };

  return stmt;
}

/** Parses the parameters after "(", through the ")". There may be none. outFn marks the list of an out fn. */
export function parseParams(ctx: Context, pos: number, outFn = false): Step<readonly FnParam[]> {
  if (ctx.tokens[pos]?.kind === TokenKind.CloseParen) return parsed([], pos + 1);

  return parseParamsFrom(ctx, pos, [], outFn);
}

/** Parses one "[out] NAME : TYPE" at pos, then the rest. before holds the parameters already parsed. */
function parseParamsFrom(ctx: Context, pos: number, before: readonly FnParam[], outFn: boolean): Step<readonly FnParam[]> {
  const shorthand = (outFn || ctx.enclosing !== undefined) && isThisReceiver(ctx, pos);
  if (before.length === 0 && (shorthand || isReceiverStart(ctx, pos))) return parseReceiver(ctx, pos, outFn || shorthand);

  const first = ctx.tokens[pos];
  const marked = first?.kind === TokenKind.Identifier && first.text === "out" && ctx.tokens[pos + 1]?.kind === TokenKind.Identifier;
  const at = marked ? pos + 1 : pos;
  const name = ctx.tokens[at];
  if (name?.kind !== TokenKind.Identifier || RESERVED.has(name.text)) {
    return problem(ctx, `${describe(ctx.source, name)}, where a parameter name is required`, "each parameter starts with its name, and the token here is not a name.");
  }
  if (before.some((param) => param.name === name.text)) {
    return problem(ctx, `the parameter "${name.text}" at ${locate(ctx.source, name.index)} is declared twice`, "a parameter name can be used once in a parameter list, and this one already is.");
  }

  const taken = moduleParam(ctx, name.text, name.index);
  if (taken !== undefined) return err(taken);

  const colon = ctx.tokens[at + 1];
  if (colon?.kind !== TokenKind.Colon) {
    return problem(ctx, `${describe(ctx.source, colon)}, where ":" and a type are required after a parameter name`, "each parameter is written as its name, a colon, and its type.");
  }

  return parseDeclaredType(ctx, at + 2).andThen((written) => {
    // A refinement may end the type, as in x : I32 != 0. An out parameter is a field of its struct, and takes none yet.
    const type = parseRefinement(ctx, written.next, written.node, '"," or ")"');
    return type.andThen((typeValue) => {
      if (marked && typeValue.node.kind === TypeKind.Sized && typeValue.node.refinement !== undefined) {
        return problem(ctx, `the out parameter "${name.text}" has a refinement, which an out parameter cannot take yet`, "an out parameter is a public field of the struct its fn returns, and the refinement of such a field is not checked yet.");
      }

      const params = [...before, marked ? { name: name.text, type: typeValue.node, out: true } : { name: name.text, type: typeValue.node }];
      const next = ctx.tokens[typeValue.next];
      if (next?.kind === TokenKind.Comma) return parseParamsFrom(ctx, typeValue.next + 1, params, outFn);
      if (next?.kind === TokenKind.CloseParen) return parsed(params, typeValue.next + 1);

      return problem(ctx, `${describe(ctx.source, next)}, where "," or ")" is required after a parameter`, "the parameter list has no comma or closing parenthesis after this parameter.");
    });
  });
}

/**
 * Whether the tokens at pos start a receiver: a reference, a type followed by .this, or [ for an array type. A plain
 * parameter is NAME : TYPE, so an opening bracket, or a name followed by <, can only start a receiver.
 */
function isReceiverStart(ctx: Context, pos: number): boolean {
  if (ctx.tokens[pos]?.kind === TokenKind.Ampersand || ctx.tokens[pos]?.kind === TokenKind.OpenBracket) return true;

  const after = ctx.tokens[pos + 1];
  const generic = after?.kind === TokenKind.Operator && after.op === Operator.Less;
  return ctx.tokens[pos]?.kind === TokenKind.Identifier && (after?.kind === TokenKind.Dot || generic);
}

/** Whether the tokens at pos are this, &this, or &mut this: a receiver written without its struct. */
function isThisReceiver(ctx: Context, pos: number): boolean {
  const amp = ctx.tokens[pos]?.kind === TokenKind.Ampersand;
  const next = ctx.tokens[pos + 1];
  const at = !amp ? pos : next?.kind === TokenKind.Identifier && next.text === "mut" ? pos + 2 : pos + 1;
  const token = ctx.tokens[at];
  return token?.kind === TokenKind.Identifier && token.text === "this" && ctx.tokens[at + 1]?.kind !== TokenKind.Dot;
}

/**
 * Parses the receiver at pos, then the rest of the parameters. The receiver is written T.this for a value of any type T, &T.this for a
 * shared reference, or &mut T.this for a mutable one. It is named T.this, which no plain name can be. An out fn keeps the struct rules.
 */
function parseReceiver(ctx: Context, pos: number, outFn: boolean): Step<readonly FnParam[]> {
  if (outFn) return parseOutReceiverList(ctx, pos, ctx.enclosing !== undefined);

  const amp = ctx.tokens[pos]?.kind === TokenKind.Ampersand;
  const word = ctx.tokens[pos + 1];
  const writable = amp && word?.kind === TokenKind.Identifier && word.text === "mut";
  const at = amp ? pos + (writable ? 2 : 1) : pos;
  return parseType(ctx, at).andThen((typed) => {
    const dot = ctx.tokens[typed.next];
    const this_ = ctx.tokens[typed.next + 1];
    if (dot?.kind !== TokenKind.Dot || this_?.kind !== TokenKind.Identifier || this_.text !== "this") {
      return problem(ctx, `${describe(ctx.source, dot)}, where ".this" is required after the type of the receiver`, "a method's first parameter is the receiver, written T.this, &T.this, or &mut T.this, and the tokens after its type are not that.");
    }

    const value = typed.node;
    if (value.kind === TypeKind.Struct && value.params.length > 0) {
      return problem(ctx, `"${value.name}" is a struct with type parameters`, "a receiver has one type, and a generic struct has no single type until it is given arguments.");
    }

    const type: TypeExpr = amp ? { kind: TypeKind.Ref, referent: value, writable } : value;
    const params: readonly FnParam[] = [{ name: receiverNameOf(ctx, at, value, typed.next), type }];
    const next = ctx.tokens[typed.next + 2];
    if (next?.kind === TokenKind.Comma) return parseParamsFrom(ctx, typed.next + 3, params, outFn);
    if (next?.kind === TokenKind.CloseParen) return parsed(params, typed.next + 3);

    return problem(ctx, `${describe(ctx.source, next)}, where "," or ")" is required after the receiver`, "the receiver is the only parameter before the rest of the list, so a comma or closing parenthesis must follow it.");
  });
}

/** Parses the receiver of an out fn at pos, then the rest of its parameter list. */
function parseOutReceiverList(ctx: Context, pos: number, outParams: boolean): Step<readonly FnParam[]> {
  return parseOutReceiver(ctx, pos).andThen((receiver) => {
    const at = receiver.next;
    const next = ctx.tokens[at];
    if (next?.kind === TokenKind.Comma) return parseParamsFrom(ctx, at + 1, [receiver.node], outParams);
    if (next?.kind === TokenKind.CloseParen) return parsed([receiver.node], at + 1);

    return problem(ctx, `${describe(ctx.source, next)}, where "," or ")" is required after the receiver`, "the receiver is the only parameter before the rest of the list, so a comma or closing parenthesis must follow it.");
  });
}
