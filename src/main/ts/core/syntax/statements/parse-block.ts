import { locateToken, memberNameProblem } from "../base/parse-base.ts";
import { locate } from "../../diagnostics/locate.ts";
import { typeReceiverOperand } from "../forms/receiver-name.ts";
import { echoInput } from "../../diagnostics/diagnostic.ts";
import { moduleName } from "../base/parse-base.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import type { InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { TokenKind, Operator, type Token } from "../base/tokenize.ts";
import { ExprKind, StatementKind, TypeKind, type Body, type Expr, type Pattern, type Statement, type TypeExpr } from "../base/ast.ts";
import { parseDeclaredType, parseType } from "../types/parsing/parse-type.ts";
import { awaitDot, awaitStatement, opensFnWord, parseFnWord } from "./declarations/fns/parse-async.ts";
import { finishBody } from "./finish-body.ts";
import { parseRefinement } from "../types/parsing/parse-refinement.ts";
import {
  RESERVED,
  blockNode,
  describe,
  fail,
  malformed,
  parseExpression,
  parseOperand,
  parsed,
  continueExpression,
  type Context,
  type Step,
} from "../forms/parse-expr.ts";
import {
  STATEMENT_SEMICOLON_FIX,
  compoundTargetError,
  expectSemicolon,
  isAssignOperator,
  parseAssign,
  parseAssignDeref,
  parseAssignElement,
} from "./simple/parse-assign.ts";
import { opensNamespace } from "./declarations/parse-namespace.ts";
import { parseAfterAlias, parseAfterFn, parseAfterModuleOrExtern, parseAfterNamespace, parseAfterOutFn, parseAfterStruct } from "./declarations/dispatch.ts";
import { opensStruct } from "./declarations/parse-struct.ts";
import { opensModuleType, parseAfterModuleType, takeModuleTypes } from "./declarations/module-types.ts";
import { opensModule } from "./declarations/parse-module.ts";
import { opensExtern, opensImport } from "./declarations/parse-extern.ts";
import { ifExpression, ifStatement, parseIfParts } from "./parse-if.ts";
import { parseWhile } from "./parse-while.ts";
import { parseFor } from "./parse-for.ts";
import { parseYield } from "./simple/parse-yield.ts";
import { parseReturn } from "./simple/parse-return.ts";
import { parseAnyPattern } from "../forms/match/parse-pattern.ts";

/**
 * Parses "let PATTERN = expression ;" for a pattern in brackets or braces, which takes no type. The
 * pattern is at pos, and mut before it makes each name mutable.
 */
function parseLetPattern(ctx: Context, pos: number, mutable: boolean): Step<Statement> {
  const pattern = parseAnyPattern(ctx, pos, mutable);
  if (!pattern.ok) return pattern;

  const eq = ctx.tokens[pattern.value.next];
  if (eq?.kind !== TokenKind.Equals) {
    return fail(ctx, `${describe(ctx.source, eq)}, where "=" is required after a pattern`, "a let binds its value with =, and a pattern is followed by it directly, with no type annotation.");
  }

  // A module is read whole only by a pattern, which takes its fields and methods and never moves it, so a module name is the value here.
  const named = ctx.tokens[pattern.value.next + 1];
  if ((named?.kind === TokenKind.Identifier || named?.kind === TokenKind.Path) && ctx.modules.has(named.text) && ctx.tokens[pattern.value.next + 2]?.kind === TokenKind.Semicolon) {
    const module: Pattern = { ...pattern.value.node, module: true };
    const moduleSemi = expectSemicolon(ctx, pattern.value.next + 2);
    if (!moduleSemi.ok) return moduleSemi;

    return parsed({ kind: StatementKind.LetPattern, pattern: module, value: { kind: ExprKind.Identifier, name: named.text, alias: false } }, moduleSemi.value);
  }

  const value = parseExpression(ctx, pattern.value.next + 1);
  if (!value.ok) return value;

  const destructured = awaitDot(ctx, value.value);
  if (destructured !== undefined) {
    return err(malformed(ctx.source, `the await at ${locateToken(ctx, destructured + 1)} is bound by a pattern, where a name is required`, "the awaited value is the parameter of a closure, which takes one plain name.", "bind a name, and take it apart in the next statement, such as let x = f().await; let [a, b] = x;"));
  }

  if (pattern.value.node.borrowed === true && value.value.node.kind !== ExprKind.Identifier) {
    return fail(ctx, "the value of a borrowing let is not a name, where a name is required", "a borrowing pattern borrows the parts of a name, and this value is not one; bind the value to a name first.");
  }

  const semi = expectSemicolon(ctx, value.value.next);
  if (!semi.ok) return semi;

  return parsed({ kind: StatementKind.LetPattern, pattern: pattern.value.node, value: value.value.node }, semi.value);
}

/** Parses "let [mut] NAME [: TYPE] = expression ;". The "let" is at pos. */
function parseLet(ctx: Context, pos: number, blockOpener?: Token): Step<Statement | readonly Statement[]> {
  let p = pos + 1;
  let mutable = false;
  const maybeMut = ctx.tokens[p];
  if (maybeMut?.kind === TokenKind.Identifier && maybeMut.text === "mut") {
    mutable = true;
    p++;
  }

  const opener = ctx.tokens[p];
  if (opener?.kind === TokenKind.OpenBracket || opener?.kind === TokenKind.OpenBrace || opener?.kind === TokenKind.Ampersand) {
    return parseLetPattern(ctx, p, mutable);
  }

  const nameTok = ctx.tokens[p];
  if (
    nameTok === undefined ||
    nameTok.kind !== TokenKind.Identifier ||
    RESERVED.has(nameTok.text)
  ) {
    return fail(
      ctx,
      `${describe(ctx.source, nameTok)}, where a name is required after "let"`,
      "a let declares a plain name, and the token after let is not one.",
    );
  }

  if (ctx.modules.has(nameTok.text)) {
    return err(moduleName(ctx, `"${echoInput(nameTok.text)}" at ${locate(ctx.source, nameTok.index)} is a module, so a let cannot declare its name again`));
  }

  const annotated = ctx.tokens[p + 1]?.kind === TokenKind.Colon ? parseDeclaredType(ctx, p + 2) : undefined;
  if (annotated !== undefined && !annotated.ok) return annotated;

  // A let annotation may end with a refinement, such as != 0 in I32 != 0.
  const refined = annotated?.ok ? parseRefinement(ctx, annotated.value.next, annotated.value.node, '"="') : undefined;
  if (refined !== undefined && !refined.ok) return refined;

  const annotation: TypeExpr | undefined = refined?.ok ? refined.value.node : undefined;
  // A mut let may be assigned any value of its type, which the refinement could not check, so it takes none yet.
  if (mutable && annotation?.kind === TypeKind.Sized && annotation.refinement !== undefined) {
    return fail(ctx, `"${echoInput(nameTok.text)}" is declared mut with a refinement, which a mut let cannot take yet`, "a mut let is assigned again later, and an assignment is not checked against a refinement.");
  }

  const eqPos = refined?.ok ? refined.value.next : p + 1;
  const eq = ctx.tokens[eqPos];
  if (eq?.kind !== TokenKind.Equals) {
    return fail(ctx, `${describe(ctx.source, eq)}, where "=" is required`, "a let binds its value with =, and the = is missing after the name or the type.");
  }

  const value = parseExpression(ctx, eqPos + 1);
  if (!value.ok) return value;

  if (awaitDot(ctx, value.value) !== undefined) {
    const refinement = annotation?.kind === TypeKind.Sized && annotation.refinement !== undefined;
    if (mutable || refinement) {
      return err(malformed(ctx.source, `the await bound to "${echoInput(nameTok.text)}" at ${locate(ctx.source, nameTok.index)} is ${mutable ? "declared mut" : "given a refinement"}, where a name is required without either`, "the awaited value is the parameter of a closure, which cannot be mut or refined.", "bind a plain name, and copy it into a mut or refined let after it, such as let x = f().await; let mut y = x;"));
    }

    return awaitStatement(ctx, blockOpener, value.value, { name: nameTok.text, type: annotation });
  }

  const semi = expectSemicolon(ctx, value.value.next);
  if (!semi.ok) return semi;

  return parsed(
    { kind: StatementKind.Let, name: nameTok.text, mutable, value: value.value.node, annotation },
    semi.value,
  );
}

/**
 * Parses "{ statements final-expression }" used as an operand or a final
 * expression. The opening brace is at pos. A block with no final expression is
 * a block statement, which cannot be an operand.
 */
export function parseBraced(ctx: Context, pos: number): Step<Expr> {
  const opener = ctx.tokens[pos];
  if (opener === undefined) {
    return fail(
      ctx,
      `input ends at ${locate(ctx.source, ctx.source.length)}, where "{" is required`,
      "a block or a body opens with a brace, and the input ends before one.",
    );
  }

  const body = parseBody(ctx, opener, pos + 1, []);
  if (!body.ok) return body;

  const { statements, result } = body.value.node;
  // The body of a Void fn may end in no expression: its block then has the Void value.
  if (result === undefined && ctx.voidBody !== pos) {
    return fail(
      ctx,
      `block at ${locate(ctx.source, opener.index)} has no final expression, where a value is required`,
      "a block yields a value only through its final expression, and this block ends in a statement.",
    );
  }

  return parsed(blockNode(statements, result ?? { kind: ExprKind.Void }), body.value.next + 1);
}

/** Parses a while or for loop and then the rest of the sequence. pos is the word while or for. */
function parseLeadingKeyword(ctx: Context, opener: Token | undefined, statements: readonly Statement[], pos: number): Step<Body> {
  const word = ctx.tokens[pos];
  const stmt = word?.kind === TokenKind.Identifier && word.text === "for" ? parseFor(ctx, pos, parseBody)
    : word?.kind === TokenKind.Identifier && word.text === "yield" ? parseYield(ctx, pos)
    : word?.kind === TokenKind.Identifier && word.text === "return" ? parseReturn(ctx, pos)
    : parseWhile(ctx, pos, parseBody);
  if (!stmt.ok) return stmt;

  return parseBody(ctx, opener, stmt.value.next, [...statements, stmt.value.node]);
}

/**
 * Parses an if that starts a statement. It is a statement when its branches
 * allow, and otherwise the start of an expression that continues like any other.
 */
function parseLeadingIf(
  ctx: Context,
  opener: Token | undefined,
  statements: readonly Statement[],
  pos: number,
): Step<Body> {
  const parts = parseIfParts(ctx, pos, parseBody, true);
  if (!parts.ok) return parts;

  const statement = ifStatement(parts.value);
  if (statement !== undefined) {
    return parseBody(ctx, opener, parts.value.next, [...statements, statement]);
  }

  const value = ifExpression(ctx, parts.value, true);
  return finishBody(
    ctx,
    opener,
    statements,
    pos,
    value.ok ? continueExpression(ctx, value.value) : value,
    parseBody,
  );
}

/** The error for braces, closed at pos, that have no statement and no value. They may still hold declarations. */
function noValue(ctx: Context, opener: Token, pos: number): Step<Body> {
  if (ctx.tokens[pos - 1] !== opener) {
    return err(
      malformed(
        ctx.source,
        `the braces starting at ${locate(ctx.source, opener.index)} hold only declarations, where an expression is required`,
        "a braced expression yields a value, and a declaration gives none.",
        "add an expression after the declarations, or remove the braces and keep the declarations.",
      ),
    );
  }

  return fail(
    ctx,
    `empty braces starting at ${locate(ctx.source, opener.index)}, where an expression is required inside "{}"`,
    "a braced expression yields a value, and nothing is between the braces.",
  );
}

/** The body of a block that ends in no expression. A fn body may end in a return, whose value is then its final value. */
function closedBody(ctx: Context, opener: Token | undefined, statements: readonly Statement[]): Body {
  const last = statements.at(-1);
  if (last?.kind === StatementKind.Return && opener !== undefined && ctx.tokens[ctx.returnBody ?? -1] === opener) {
    return { statements: statements.slice(0, -1), result: last.value };
  }

  return { statements, result: undefined };
}

/**
 * Parses statements and an optional final expression, up to the "}" of a
 * block (opener set) or the end of input (opener undefined). The returned
 * position is the terminator, not consumed. A block with no final expression
 * is a block statement; a block with one is a block expression, which may be
 * the final expression but never starts a statement.
 */
export function parseBody(
  ctx: Context,
  opener: Token | undefined,
  pos: number,
  statements: readonly Statement[],
): Step<Body> {
  const token = ctx.tokens[pos];
  const atEnd =
    opener === undefined ? token === undefined : token?.kind === TokenKind.CloseBrace;
  if (atEnd) {
    if (statements.length === 0 && opener === undefined) {
      return fail(ctx, `input has no expression, where a value is required`, "the input has statements but no value, so the program has no result.");
    }

    // The braces of a Void fn's body may hold no statement: the body then gives the Void value.
    if (statements.length === 0 && opener !== undefined && ctx.tokens[ctx.voidBody ?? -1] !== opener) return noValue(ctx, opener, pos);

    return parsed(closedBody(ctx, opener, statements), pos);
  }
  if (token === undefined) {
    return fail(
      ctx,
      `input ends at ${locate(ctx.source, ctx.source.length)}, where "}" is required`,
      "the block is opened but not closed before the input ends.",
    );
  }
  if (opensNamespace(ctx, pos)) return parseAfterNamespace(ctx, opener, pos, statements, parseBody);
  if (opensModule(ctx, pos) || opensExtern(ctx, pos) || opensImport(ctx, pos)) return parseAfterModuleOrExtern(ctx, opener, pos, statements, parseBody);
  if (opensStruct(ctx, pos)) return parseAfterStruct(ctx, opener, pos, statements, parseBody);
  if (token.kind === TokenKind.Identifier && (token.text === "type" || (token.text === "contract" && ctx.tokens[pos + 1]?.kind === TokenKind.Identifier))) {
    return parseAfterAlias(ctx, opener, pos, statements, parseBody);
  }
  if (token.kind === TokenKind.Identifier && (token.text === "while" || token.text === "for" || token.text === "yield" || token.text === "return")) {
    return parseLeadingKeyword(ctx, opener, statements, pos);
  }
  if (opensFnWord(ctx, pos)) return parseFnWord(ctx, opener, pos, statements, parseAfterFn, parseBody);
  if (token.kind === TokenKind.Identifier && token.text === "out" && isFnWord(ctx.tokens[pos + 1])) return parseAfterOutFn(ctx, opener, pos, statements, parseBody);
  if (token.kind === TokenKind.Identifier && token.text === "out" && isLetWord(ctx.tokens[pos + 1])) return parseOutLet(ctx, opener, pos, statements);
  if (token.kind === TokenKind.Identifier && token.text === "let") return parseAfterLet(ctx, opener, pos, statements);
  if (opensModuleType(ctx, opener, pos)) return parseAfterModuleType(ctx, opener, pos, statements, parseBody);
  if (token.kind === TokenKind.Identifier && isAssignOperator(ctx.tokens[pos + 1])) {
    const stmt = parseAssign(ctx, pos, STATEMENT_SEMICOLON_FIX);
    if (!stmt.ok) return stmt;

    return parseBody(ctx, opener, stmt.value.next, [
      ...statements,
      stmt.value.node,
    ]);
  }

  const after = ctx.tokens[pos + 1]?.kind;
  const receiverStart = token.kind === TokenKind.OpenBracket && typeReceiverOperand(ctx, pos) !== undefined;
  // An out module of a namespace is a path that names a value, so its members are assigned as those of a module of the top level.
  const modulePath = token.kind === TokenKind.Path && ctx.modules.has(token.text) && after === TokenKind.Dot;
  if (receiverStart || modulePath || (token.kind === TokenKind.Identifier && (after === TokenKind.OpenBracket || after === TokenKind.Dot))) {
    return parseIndexStart(ctx, opener, statements, pos);
  }
  if (token.kind === TokenKind.Operator && token.op === Operator.Times) {
    return parseDerefStart(ctx, opener, statements, pos);
  }
  if (token.kind === TokenKind.Identifier && token.text === "if") {
    return parseLeadingIf(ctx, opener, statements, pos);
  }
  if (token.kind === TokenKind.OpenBrace) {
    const braced = parseBody(ctx, token, pos + 1, []);
    if (!braced.ok) return braced;

    const inner = braced.value.node;
    const end = braced.value.next + 1;
    if (inner.result === undefined) {
      return parseBody(ctx, opener, end, [
        ...statements,
        { kind: StatementKind.Block, statements: inner.statements },
      ]);
    }

    const expr = continueExpression(ctx, {
      node: blockNode(inner.statements, inner.result),
      next: end,
    });
    return finishBody(ctx, opener, statements, pos, expr, parseBody);
  }

  return finishBody(ctx, opener, statements, pos, parseExpression(ctx, pos), parseBody);
}

/** Whether a token is the word fn. */
function isFnWord(token: Token | undefined): boolean {
  return token?.kind === TokenKind.Identifier && token.text === "fn";
}

/** Whether a token is the word let. */
function isLetWord(token: Token | undefined): boolean {
  return token?.kind === TokenKind.Identifier && token.text === "let";
}

/** Parses a let and then the rest of the sequence. A pattern on a module may name types, which the rest of the sequence sees. */
function parseAfterLet(ctx: Context, opener: Token | undefined, pos: number, statements: readonly Statement[]): Step<Body> {
  const stmt = parseLet(ctx, pos, opener);
  if (!stmt.ok) return stmt;

  const node = stmt.value.node;
  if (!("kind" in node)) return parseBody(ctx, opener, stmt.value.next, [...statements, ...node]);

  const taken = takeModuleTypes(ctx, node, pos);
  if (!taken.ok) return taken;

  return parseBody(taken.value.ctx, opener, stmt.value.next, [...statements, ...taken.value.statements]);
}

/** Parses "out let ...": a let whose name is a field of the struct that the fn of its body returns. */
function parseOutLet(ctx: Context, opener: Token | undefined, pos: number, statements: readonly Statement[]): Step<Body> {
  const stmt = parseLet(ctx, pos + 1);
  if (!stmt.ok) return stmt;

  const node = stmt.value.node;
  if (!("kind" in node) || node.kind !== StatementKind.Let) {
    return fail(ctx, `"out" is written before a let of a pattern, and out takes one name`, "out marks one name as a field of the struct a fn returns, and a pattern binds several names.");
  }

  const refused = memberNameProblem(ctx, ctx.tokens[pos + 2], node.name);
  if (refused !== undefined) return err(refused);

  return parseBody(ctx, opener, stmt.value.next, [...statements, { ...node, out: true }]);
}

/**
 * Parses a statement that starts with "*": an assignment through a reference when "="
 * follows the operand, otherwise an expression that reads through it.
 */
function parseDerefStart(
  ctx: Context,
  opener: Token | undefined,
  statements: readonly Statement[],
  pos: number,
): Step<Body> {
  const target = parseOperand(ctx, pos);
  if (!target.ok) return target;

  const node = target.value.node;
  if (node.kind !== ExprKind.Deref || !isAssignOperator(ctx.tokens[target.value.next])) {
    return finishBody(ctx, opener, statements, pos, continueExpression(ctx, target.value), parseBody);
  }

  const stmt = parseAssignDeref(ctx, { node, next: target.value.next }, STATEMENT_SEMICOLON_FIX);
  if (!stmt.ok) return stmt;

  return parseBody(ctx, opener, stmt.value.next, [...statements, stmt.value.node]);
}

/**
 * Parses a statement that starts with NAME[ or NAME.: an assignment to a part when "="
 * follows it, otherwise an expression that reads the part.
 */
function parseIndexStart(
  ctx: Context,
  opener: Token | undefined,
  statements: readonly Statement[],
  pos: number,
): Step<Body> {
  const target = parseExpression(ctx, pos);
  if (!target.ok) return target;
  if (ctx.tokens[target.value.next]?.kind === TokenKind.CompoundAssign) {
    return err(compoundTargetError(ctx, target.value.next, target.value.node));
  }
  if (ctx.tokens[target.value.next]?.kind !== TokenKind.Equals) {
    return finishBody(ctx, opener, statements, pos, target, parseBody);
  }

  const stmt = parseAssignElement(ctx, target.value, STATEMENT_SEMICOLON_FIX);
  if (!stmt.ok) return stmt;

  return parseBody(ctx, opener, stmt.value.next, [...statements, stmt.value.node]);
}
