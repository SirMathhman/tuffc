import { locate } from "../../../diagnostics/locate.ts";
import { echoInput } from "../../../diagnostics/diagnostic.ts";
import { locateToken, moduleName } from "../../base/parse-base.ts";
import { err, ok, type Result } from "../../../diagnostics/result.ts";
import type { InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { TokenKind, type Token } from "../../base/tokenize.ts";
import { ExprKind, StatementKind, type DerefExpr, type Expr, type Statement } from "../../base/ast.ts";
import { accessChain } from "../../base/access.ts";
import {
  RESERVED,
  type Context,
  describe,
  fail,
  malformed,
  parseExpression,
  parsed,
  type Parsed,
  type Step,
} from "../../forms/parse-expr.ts";

/** The fix for an assignment statement that is not ended by ";". */
export const STATEMENT_SEMICOLON_FIX = `end the assignment with ";", such as x += 2;`;

/** The fix for a compound assignment used where a value is expected. */
export const COMPOUND_VALUE_FIX = `compound assignments are statements, not values; write x -= 2; on its own line`;

/** The error for a compound assignment at pos whose target is a part of a value, not a name. */
export function compoundTargetError(ctx: Context, pos: number, target: Expr): InterpretTuffError {
  return malformed(
    ctx.source,
    `found a compound assignment operator at ${locateToken(ctx, pos)}, where "=" is required after ${target.kind === ExprKind.Field ? "a field" : "an array element"}`,
    "a compound operator reads its target and then writes it, and only a name is supported for that.",
    "compound assignment works on names only, so write the element as a plain assignment, such as a[0] = a[0] + 1;",
  );
}

/** Consumes ";" at pos and returns the position after it. */
export function expectSemicolon(
  ctx: Context,
  pos: number,
  fix?: string,
): Result<number, InterpretTuffError> {
  const semi = ctx.tokens[pos];
  if (semi?.kind !== TokenKind.Semicolon) {
    const usedFix = semi?.kind === TokenKind.CompoundAssign ? COMPOUND_VALUE_FIX : fix;
    return err(
      malformed(
        ctx.source,
        `${describe(ctx.source, semi)}, where ";" is required after the statement`,
        "a statement ends at a semicolon, and the token after it is not one.",
        usedFix,
      ),
    );
  }

  return ok(pos + 1);
}


/** True for "=" and for a compound assignment such as "+=". */
export function isAssignOperator(token: Token | undefined): boolean {
  return token?.kind === TokenKind.Equals || token?.kind === TokenKind.CompoundAssign;
}

/**
 * The value an assignment stores. A compound assignment "x op= e" stores
 * "x op e", so the target is read first. A plain "=" stores e.
 */
function storedValue(operator: Token | undefined, target: Expr, value: Expr): Expr {
  if (operator?.kind === TokenKind.CompoundAssign) {
    return { kind: ExprKind.Binary, op: operator.op, left: target, right: value };
  }

  return value;
}

/**
 * Parses the rest of "*TARGET = expression ;". The target was parsed up to the "=", so
 * target.next is the position of that "=". A compound assignment needs a name after the
 * "*", since it reads the target a second time.
 */
export function parseAssignDeref(
  ctx: Context,
  target: Parsed<DerefExpr>,
  fix?: string,
): Step<Statement> {
  const operator = ctx.tokens[target.next];
  const { operand, levels } = target.node;
  if (operator?.kind === TokenKind.CompoundAssign && operand.kind !== ExprKind.Identifier) {
    return err(
      malformed(
        ctx.source,
        `found a compound assignment operator at ${locate(ctx.source, operator.index)}, where "=" is required after this target of "*"`,
        "a compound operator reads its target before it writes it, and a target reached through * is not read that way.",
        "compound assignment through * works on a name only, so write a plain assignment, such as *p.r = *p.r + 1;",
      ),
    );
  }

  const value = parseExpression(ctx, target.next + 1);
  return value.andThen((valueValue) => {
    const awaited = awaitedAssignment(ctx, valueValue);
    if (awaited !== undefined) return err(awaited);

    return expectSemicolon(ctx, valueValue.next, fix).andThen((semi) => parsed(
      {
        kind: StatementKind.AssignDeref,
        target: operand,
        levels,
        value: storedValue(operator, target.node, valueValue.node),
      },
      semi,
    ));
  });
}

/** The error for an assignment whose value ends in ".await", or undefined when it does not. */
function awaitedAssignment(ctx: Context, value: Parsed<Expr>): InterpretTuffError | undefined {
  if (!ctx.suffixAwaits.has(value.next - 2)) return undefined;

  return malformed(
    ctx.source,
    `the await at ${locateToken(ctx, value.next - 1)} is the value of an assignment`,
    "await binds the value it waits for to a new name, and an assignment writes one that already exists.",
    "bind it first, then assign it, such as let y = f().await; x = y;",
  );
}

/** Parses "NAME = expression ;". The name is at pos. */
export function parseAssign(
  ctx: Context,
  pos: number,
  fix?: string,
): Step<Statement> {
  const nameTok = ctx.tokens[pos];
  if (nameTok?.kind !== TokenKind.Identifier || RESERVED.has(nameTok.text)) {
    return fail(
      ctx,
      `${describe(ctx.source, nameTok)}, where a name is required before "="`,
      "an assignment writes a named value, and the token before = is not a name.",
    );
  }
  if (ctx.modules.has(nameTok.text)) {
    return err(moduleName(ctx, `"${echoInput(nameTok.text)}" at ${locate(ctx.source, nameTok.index)} is a module, so it cannot be assigned`));
  }

  const value = parseExpression(ctx, pos + 2);
  return value.andThen((valueValue) => {
    const awaited = awaitedAssignment(ctx, valueValue);
    if (awaited !== undefined) return err(awaited);

    return expectSemicolon(ctx, valueValue.next, fix).andThen((semi) => {
      const target: Expr = { kind: ExprKind.Identifier, name: nameTok.text };
      return parsed(
        {
          kind: StatementKind.Assign,
          name: nameTok.text,
          value: storedValue(ctx.tokens[pos + 1], target, valueValue.node),
        },
        semi,
      );
    });
  });
}


/**
 * Parses the rest of NAME[index]... = value ;. The target was parsed up to the
 * "=", so target.next is the position of that "=".
 */
export function parseAssignElement(
  ctx: Context,
  target: Parsed<Expr>,
  fix?: string,
): Step<Statement> {
  const { root, path } = accessChain(target.node);
  if (root.kind !== ExprKind.Identifier) {
    return fail(
      ctx,
      `the target before "=" is not a name followed by [index] or .field, where a part of a named value is required`,
      "only a named value, or a part of one, can be assigned, and the target has another form.",
    );
  }

  const value = parseExpression(ctx, target.next + 1);
  return value.andThen((valueValue) => {
    const awaited = awaitedAssignment(ctx, valueValue);
    if (awaited !== undefined) return err(awaited);

    return expectSemicolon(ctx, valueValue.next, fix).andThen((semi) => parsed(
      {
        kind: StatementKind.AssignElement,
        name: root.name,
        path,
        value: valueValue.node,
      },
      semi,
    ));
  });
}
