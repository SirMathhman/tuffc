// An out fn declaration: a method of the struct that the fn whose body holds it returns.
import { locate } from "../../../../diagnostics/locate.ts";
import { echoInput } from "../../../../diagnostics/diagnostic.ts";
import { err, ok } from "../../../../diagnostics/result.ts";
import { TokenKind, type Token } from "../../../base/tokenize.ts";
import { ExprKind, StatementKind, TypeKind, type Expr, type FnParam, type Statement, type TypeExpr } from "../../../base/ast.ts";
import { parseType } from "../../../types/parsing/parse-type.ts";
import { isObjectType } from "../../../types/object-type.ts";
import { closingBrace, memberNameProblem, moduleName, voidResult } from "../../../base/parse-base.ts";
import { RESERVED, describe, parseExpression, parsed, type Context, type Step } from "../../../forms/parse-expr.ts";
import { expectSemicolon } from "../../simple/parse-assign.ts";
import { isReceiver, parseParams, parseThisFn, problem } from "./parse-fn.ts";
import { changesStruct } from "./members.ts";
import { whenResult } from "../../../../diagnostics/result-loops.ts";

/**
 * Parses "fn NAME ( PARAM : TYPE, ... ) [: TYPE] => expression ;" as an out fn. The "fn" is at pos.
 */
export function parseOutFn(ctx: Context, pos: number): Step<Statement> {
  const name = ctx.tokens[pos + 1];
  if (name?.kind !== TokenKind.Identifier || RESERVED.has(name.text)) {
    return problem(ctx, `${describe(ctx.source, name)}, where a name is required after "out fn"`, "an out fn is declared by a plain name, and the token after fn is not one.");
  }

  const refused = memberNameProblem(ctx, name);
  if (refused !== undefined) return err(refused);
  if (ctx.modules.has(name.text)) {
    return err(moduleName(ctx, `the out fn "${echoInput(name.text)}" at ${locate(ctx.source, name.index)} is named as a module, so it cannot be declared`));
  }

  const open = ctx.tokens[pos + 2];
  if (open?.kind !== TokenKind.OpenParen) {
    return problem(ctx, `${describe(ctx.source, open)}, where "(" is required after the name of an out fn`, "an out fn's parameters are a parenthesized list, and the token after the name is not an opening parenthesis.");
  }

  const params = parseParams(ctx, pos + 3, true);
  return params.andThen((paramsValue) => {
    const listed = withModuleReceiver(ctx, paramsValue.node);

    if (ctx.tokens[paramsValue.next]?.kind === TokenKind.FatArrow && endsInThis(ctx, paramsValue.next + 1)) return parseStructOutFn(ctx, name, listed, paramsValue.next);

    if (ctx.tokens[paramsValue.next]?.kind === TokenKind.Colon) return parseVoidOutFn(ctx, name.text, listed, paramsValue.next + 1);

    const arrow = ctx.tokens[paramsValue.next];
    if (arrow?.kind !== TokenKind.FatArrow) {
      return problem(ctx, `${describe(ctx.source, arrow)}, where "=>" is required after the parameters of an out fn`, "an out fn has no return type, since its type is the type of its body, so the arrow follows the parameters directly.");
    }

    const opened = ctx.tokens[paramsValue.next + 1]?.kind === TokenKind.OpenBrace;
    const body = parseExpression(opened ? { ...ctx, voidBody: paramsValue.next + 1 } : ctx, paramsValue.next + 1);
    return body.andThen((bodyValue) => {
      // A braced body that ends in no value is a Void method, and it needs no ";", as in a module.
      const empty = bodyValue.node.kind === ExprKind.Block && bodyValue.node.result.kind === ExprKind.Void;
      const braced = opened && (ctx.moduleBody === true || empty);
      return (braced && ctx.tokens[bodyValue.next]?.kind !== TokenKind.Semicolon ? ok(bodyValue.next) : expectSemicolon(ctx, bodyValue.next)).andThen((end): Step<Statement> => {
        const receiver = isReceiver(listed) ? listed[0] : undefined;
        const rest = receiver === undefined ? listed : listed.slice(1);
        const returned = moduleReturn(ctx, bodyValue.node);
        if (returned !== undefined) {
          return parsed({ kind: StatementKind.OutFn, name: name.text, receiver, params: rest, body: bodyValue.node, mutates: true, returnType: returned }, end);
        }

        const returnType: TypeExpr | undefined = empty ? { kind: TypeKind.Void } : undefined;
        return parsed({ kind: StatementKind.OutFn, name: name.text, receiver, params: rest, body: bodyValue.node, mutates: changesStruct(receiver, returnType), returnType }, end);
      });
    });
  });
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
  return outReturn(ctx, pos).andThen((returned): Step<Statement> => {
    const receiver = isReceiver(params) ? params[0] : undefined;
    if (returned.node.kind === TypeKind.Ref && !isObjectType(returned.node) && !(receiver?.type.kind === TypeKind.Ref && receiver.type.writable)) {
      return problem(ctx, `the out fn "${name}" returns &mut ${ctx.enclosing?.name ?? ""}.this, so its receiver must be &mut ${ctx.enclosing?.name ?? ""}.this`, "a reference to the struct can be returned only from a receiver that is itself a mutable reference to it.");
    }

    const arrow = ctx.tokens[returned.next];
    if (arrow?.kind !== TokenKind.FatArrow) {
      return problem(ctx, `${describe(ctx.source, arrow)}, where "=>" is required after the return type`, "the body follows =>, and the arrow is missing after the return type.");
    }

    const opener = ctx.tokens[returned.next + 1];
    const inside: Context = opener?.kind === TokenKind.OpenBrace ? { ...ctx, voidBody: returned.next + 1 } : ctx;
    const body = parseExpression(inside, returned.next + 1);
    return body.andThen((bodyValue) => {
      // A braced body ends the fn without a semicolon, as a block ends an if.
      let next = bodyValue.next;
      return whenResult(bodyValue.node.kind !== ExprKind.Block || ctx.tokens[next]?.kind === TokenKind.Semicolon, () => {
        return expectSemicolon(ctx, next).andThen((semi) => {
          next = semi;
          return ok(undefined);
        });
      }).andThen(() => {
        const rest = receiver === undefined ? params : params.slice(1);
        // A Void or chaining method changes the struct, and so does one that takes it by &mut.
        const type = returned.node;
        return parsed({ kind: StatementKind.OutFn, name, receiver, params: rest, body: bodyValue.node, mutates: changesStruct(receiver, type), returnType: returned.node }, next);
      });
    });
  });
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
  const nothing = voidResult(ctx, pos);
  if (nothing !== undefined) return nothing;

  const reference = word?.kind === TokenKind.Ampersand && mut?.kind === TokenKind.Identifier && mut.text === "mut";
  const ofEnclosing = enclosing !== undefined && struct?.kind === TokenKind.Identifier && struct.text === enclosing.name;
  const isSelf = dot?.kind === TokenKind.Dot && self?.kind === TokenKind.Identifier && self.text === "this";
  if (reference && ofEnclosing && isSelf && enclosing !== undefined) return parsed({ kind: TypeKind.Ref, referent: enclosing, writable: true }, pos + 5);

  return parseType(ctx, pos);
}

/** Whether the braces that open at pos end in this, so the body builds a struct. */
function endsInThis(ctx: Context, pos: number): boolean {
  const close = closingBrace(ctx.tokens, pos);
  if (close === undefined) return false;

  const last = ctx.tokens[close - 1];
  // NAME.this is a receiver, not a bare this.
  return last?.kind === TokenKind.Identifier && last.text === "this" && ctx.tokens[close - 2]?.kind !== TokenKind.Dot;
}

/** Parses an out fn whose body ends in this, a method that builds a struct of its own. pos is the arrow. */
function parseStructOutFn(ctx: Context, name: Token, params: readonly FnParam[], pos: number): Step<Statement> {
  const built = parseThisFn(ctx, name, [], params, pos);
  return built.andThen(({ node: fn, next }): Step<Statement> => {
    if (fn.kind !== StatementKind.Fn) return built;

    const receiver = isReceiver(params) ? params[0] : undefined;
    return parsed({ kind: StatementKind.OutFn, name: fn.name, receiver, params: receiver === undefined ? params : params.slice(1), body: fn.body, mutates: changesStruct(receiver, undefined), returnType: fn.returnType.kind === TypeKind.Inferred ? undefined : fn.returnType, thisResult: true }, next);
  });
}
