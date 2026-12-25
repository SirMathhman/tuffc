import { locate } from "../../diagnostics/locate.ts";
import { err } from "../../diagnostics/result.ts";
import { echoInput } from "../../diagnostics/diagnostic.ts";
import { opensGenericLiteral, opensStructLiteral, parseGenericLiteral, parseStructLiteral } from "./parse-struct-literal.ts";
import { RESERVED, fail, malformed, moduleName, parsed, describe, type Context, type Step } from "../base/parse-base.ts";
import { Operator, TokenKind, type IdentifierToken, type PathToken, type Token } from "../base/tokenize.ts";
import { ExprKind, StatementKind, type Expr, type Statement, type TypeExpr, type LambdaExpr } from "../base/ast.ts";
import { parseTypeArguments } from "../types/parsing/parse-type.ts";
import { PATH_SEPARATOR, isPlaceholder, sizedBound } from "../nodes/ast-kinds.ts";
import { freePlaceholders } from "../base/names.ts";

/** Parses a list of expressions after "(", through the ")". Passed in so the two modules do not import each other. */
type ElementsParser = (ctx: Context, pos: number) => Step<readonly Expr[]>;

/**
 * Parses "name(argument, ...)" or "name<T, ...>(argument, ...)" when the name at pos is followed by
 * one of them. Otherwise it gives undefined, and the name is read as a variable, so "a < b" stays a comparison.
 */
export function parseNamedCall(ctx: Context, name: string, pos: number, elements: ElementsParser): Step<Expr> | undefined {
  const after: Token | undefined = ctx.tokens[pos + 1];
  if (after?.kind === TokenKind.OpenParen) return parseArgs(ctx, name, [], pos + 1, elements);
  if (after?.kind !== TokenKind.Operator || after.op !== Operator.Less) return undefined;

  const typeArgs = parseTypeArguments(ctx, pos + 1);
  if (typeArgs.ok) {
    if (ctx.tokens[typeArgs.value.next]?.kind !== TokenKind.OpenParen) return undefined;

    return parseArgs(ctx, name, typeArgs.value.node, typeArgs.value.next, elements);
  }

  return namesCallWithBadType(ctx, pos) ? typeArgs : undefined;
}

/**
 * Parses "receiver.name(argument, ...)" when the receiver at pos is followed by a dot and a call. Any other dot is a
 * field, so the result is undefined and the receiver is read as a variable. The call names its receiver.
 */
export function parseMethodCall(ctx: Context, receiver: string, pos: number, elements: ElementsParser): Step<Expr> | undefined {
  const dotted = ctx.tokens[pos + 1];
  const method = ctx.tokens[pos + 2];
  const angle = ctx.tokens[pos + 3];
  const generic = angle?.kind === TokenKind.Operator && angle.op === Operator.Less;
  if (dotted?.kind !== TokenKind.Dot || method?.kind !== TokenKind.Identifier || (ctx.tokens[pos + 3]?.kind !== TokenKind.OpenParen && !generic)) {
    return undefined;
  }

  const call = parseNamedCall(ctx, method.text, pos + 2, elements);
  if (call === undefined || !call.ok || call.value.node.kind !== ExprKind.Call) return call;

  return parsed({ ...call.value.node, receiver }, call.value.next);
}

/**
 * Whether the tokens at pos read as "name<Word>(", a call whose one type argument is a word.
 * Such a call is reported as a bad type argument, not as a comparison, when the word is not a type.
 */
function namesCallWithBadType(ctx: Context, pos: number): boolean {
  const word = ctx.tokens[pos + 2];
  const greater = ctx.tokens[pos + 3];
  const open = ctx.tokens[pos + 4];

  return word?.kind === TokenKind.Identifier
    && greater?.kind === TokenKind.Operator && greater.op === Operator.Greater
    && open?.kind === TokenKind.OpenParen;
}

/** Parses the arguments of a call, with the "(" at open. The name and its type arguments are already read. */
function parseArgs(
  ctx: Context,
  name: string,
  typeArgs: readonly TypeExpr[],
  open: number,
  elements: ElementsParser,
): Step<Expr> {
  if (ctx.tokens[open + 1]?.kind === TokenKind.CloseParen) {
    return parsed({ kind: ExprKind.Call, name, typeArgs, args: [] }, open + 2);
  }

  const args = elements(ctx, open + 1);
  return args.andThen((argsValue) => {
    const close = ctx.tokens[argsValue.next];
    if (close?.kind !== TokenKind.CloseParen) {
      return fail(ctx, `${describe(ctx.source, close)}, where "," or ")" is required after an argument`, "the argument list has no comma or closing parenthesis after this argument.");
    }

    return parsed({ kind: ExprKind.Call, name, typeArgs, args: argsValue.node }, argsValue.next + 1);
  });
}

/** A call on a value that is not a name, split into the mut temporary that holds the value and the call on it. */
export interface CalledOnValue {
  readonly hold: Statement;
  readonly call: Expr;
}

/**
 * Parses ".f(...)" after an operand that is not a name: a call on the value of the operand. The value is held by a mut
 * temporary, so the call runs on it. The caller keeps the temporary's let in the block that wraps the whole suffix chain,
 * so a reference returned by the call stays valid until the chain ends. pos is the dot.
 */
export function callOnValue(
  ctx: Context,
  target: Expr,
  pos: number,
  elements: ElementsParser,
): Step<CalledOnValue> | undefined {
  const method = ctx.tokens[pos + 1];
  if (method?.kind !== TokenKind.Identifier || RESERVED.has(method.text) || ctx.tokens[pos + 2]?.kind !== TokenKind.OpenParen) return undefined;

  const call = parseNamedCall(ctx, method.text, pos + 1, elements);
  if (call === undefined) return undefined;

  return call.match<Step<CalledOnValue> | undefined>(
    ({ node, next }) => {
      if (node.kind !== ExprKind.Call) return undefined;

      const temp = ` receiver ${pos}`;
      const hold: Statement = { kind: StatementKind.Let, name: temp, mutable: true, value: target };
      return parsed({ hold, call: { ...node, receiver: temp } }, next);
    },
    (error) => err(error),
  );
}

/** The parsers a path value is read with. Passed in so the two modules do not import each other. */
interface PathParsers {
  readonly elements: ElementsParser;
  readonly expression: (ctx: Context, pos: number) => Step<Expr>;
}

/** Parses a path into a namespace, which calls a function or builds a struct. A path is not a value by itself. */
export function parsePathValue(ctx: Context, token: PathToken, pos: number, parsers: PathParsers): Step<Expr> {
  // A sized type's bound, such as I32::MAX, is a typed number, which needs no namespace.
  const bound = sizedBound(token.text);
  if (bound !== undefined) return parsed({ kind: ExprKind.Literal, value: bound.value, suffix: bound.suffix }, pos + 1);
  // A method that changes its struct is called on a value, so its path has no value and no call.
  if (ctx.mutatingPaths?.has(token.text)) {
    return err(
      malformed(
        ctx.source,
        `"${echoInput(token.text)}" at ${locate(ctx.source, token.index)} changes the struct it is called on, so it has no function value and no call by its path`,
        "a method that changes its struct needs a struct to change, and a path names no struct.",
        `call it on a value, such as p.${token.text.slice(token.text.lastIndexOf(PATH_SEPARATOR) + PATH_SEPARATOR.length)}(), where p holds the struct`,
      ),
    );
  }
  // A method of a struct-fn is a function value, read by its path as a plain fn is, or called with its receiver first.
  if (ctx.methodPaths?.has(token.text)) {
    return parseNamedCall(ctx, token.text, pos, parsers.elements) ?? parsed({ kind: ExprKind.Identifier, name: token.text, alias: false }, pos + 1);
  }
  // An out module read without a member is the same error as a module of the top level, which a path shares.
  if (ctx.modules.has(token.text) && ctx.tokens[pos + 1]?.kind !== TokenKind.Dot) return err(moduleName(ctx, `"${echoInput(token.text)}" at ${locate(ctx.source, token.index)} is a module, where a member or a reference is required`));

  if (!ctx.paths.has(token.text)) {
    return err(
      malformed(
        ctx.source,
        `"${echoInput(token.text)}" at ${locate(ctx.source, token.index)} is not an out member of a namespace`,
        "a path reaches only the members marked out in a namespace declared before this point.",
        `declare the namespace before this point and mark the member out, such as namespace Foo { out fn get() => 100; } Foo::get()`,
      ),
    );
  }

  // An out module of a namespace is a value, read through its members, as a module of the top level is.
  if (ctx.modules.has(token.text) && ctx.tokens[pos + 1]?.kind === TokenKind.Dot) return parsed({ kind: ExprKind.Identifier, name: token.text, alias: false }, pos + 1);
  if (opensGenericLiteral(ctx, pos + 1)) return parseGenericLiteral(ctx, token.text, pos, parsers.expression);
  if (opensStructLiteral(ctx, pos + 1)) return parseStructLiteral(ctx, token.text, pos, parsers.expression);

  const call = parseNamedCall(ctx, token.text, pos, parsers.elements);
  if (call !== undefined) return call;

  return err(
    malformed(
      ctx.source,
      `"${echoInput(token.text)}" at ${locate(ctx.source, token.index)} is used as a value, where a call or a struct literal is required`,
      "a namespace member is only called or built, so its path alone has no value.",
      `call it, such as ${echoInput(token.text)}(...), or build it, such as ${echoInput(token.text)} { ... }, when it is a struct.`,
    ),
  );
}

/**
 * A module's name read as a value, which is rejected: a module is one value, read only through its members or a reference, so
 * its name must be followed by a dot. Undefined when the name is not a module or is followed by a dot.
 */
export function bareModule(ctx: Context, token: IdentifierToken, pos: number): Step<Expr> | undefined {
  if (!ctx.modules.has(token.text) || ctx.tokens[pos + 1]?.kind === TokenKind.Dot) return undefined;

  return err(moduleName(ctx, `"${echoInput(token.text)}" at ${locate(ctx.source, token.index)} is a module, where a member or a reference is required`));
}

/** Parses comma-separated items from pos, each read by one. */
export function parseList(ctx: Context, pos: number, one: (ctx: Context, pos: number) => Step<Expr>): Step<readonly Expr[]> {
  return one(ctx, pos).andThen((first) => {
    if (ctx.tokens[first.next]?.kind !== TokenKind.Comma) return parsed([first.node], first.next);

    return parseList(ctx, first.next + 1, one).andThen((rest) => parsed([first.node, ...rest.node], rest.next));
  });
}

/** Parses one expression. Passed in so the two modules do not import each other. */
type ArgumentParser = (ctx: Context, pos: number) => Step<Expr>;

/**
 * Parses one argument of a call at pos. An argument that reads "_", and is more than the "_" itself, is a closure with one
 * parameter for each, in order, so map(_ + 1) is map(x => x + 1). The innermost such argument takes them. A bare "_" inside another
 * argument passes to that one, so map(twice(_)) is map(x => twice(x)).
 */
export function parseCallArgument(ctx: Context, pos: number, parseExpression: ArgumentParser): Step<Expr> {
  const argument = parseExpression({ ...ctx, inArgument: true }, pos);
  return argument.andThen((argumentValue) => {
    const node = argumentValue.node;
    const free = freePlaceholders(node);
    if (free.length === 0 || (ctx.inArgument === true && node.kind === ExprKind.Identifier && isPlaceholder(node.name))) return argument;

    const lambda: LambdaExpr = { kind: ExprKind.Lambda, params: free.map((name) => ({ name })), body: node };
    return parsed(lambda, argumentValue.next);
  });
}

/** The start of the name of a temporary that holds a called result, which no source can write. */
export const CALLED_PREFIX = " called ";

/**
 * Parses the "(...)" after a call, which calls the function that the call gives, as in f(a)(b). The function is held by a
 * temporary, which is called by its name. pos is the "(".
 */
export function callOnResult(ctx: Context, target: Expr, pos: number, elements: ElementsParser): Step<CalledOnValue> {
  const temp = `${CALLED_PREFIX}${pos}`;
  const call = parseArgs(ctx, temp, [], pos, elements);
  return call.andThen((callValue) => {
    const hold: Statement = { kind: StatementKind.Let, name: temp, mutable: true, value: target };
    return parsed({ hold, call: callValue.node }, callValue.next);
  });
}
