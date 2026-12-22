import { err } from "../../../diagnostics/result.ts";
import { echoInput } from "../../../diagnostics/diagnostic.ts";
import { opensGenericLiteral, opensStructLiteral, parseGenericLiteral, parseStructLiteral } from "./parse-struct-literal.ts";
import { RESERVED, fail, malformed, moduleName, parsed, describe, type Context, type Step } from "../parse-base.ts";
import { Operator, TokenKind, type IdentifierToken, type PathToken, type Token } from "../tokenize.ts";
import { ExprKind, StatementKind, type Expr, type Statement, type TypeExpr } from "../ast.ts";
import { parseType, parseTypeArguments } from "../types/parse-type.ts";
import { typeName } from "../types/type-name.ts";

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
  if (dotted?.kind !== TokenKind.Dot || method?.kind !== TokenKind.Identifier || ctx.tokens[pos + 3]?.kind !== TokenKind.OpenParen) {
    return undefined;
  }

  const call = parseNamedCall(ctx, method.text, pos + 2, elements);
  if (call === undefined || !call.ok || call.value.node.kind !== ExprKind.Call) return call;

  return parsed({ ...call.value.node, receiver }, call.value.next);
}

/**
 * Parses "T.this" at pos, where T is a type in brackets, such as [I32; 3].this: the receiver of that type, named as its
 * receiver is declared. Undefined when the tokens are not a type followed by .this, so an array literal is read instead.
 */
export function typeReceiverOperand(ctx: Context, pos: number): Step<Expr> | undefined {
  const typed = parseType(ctx, pos);
  if (!typed.ok) return undefined;

  const dot = ctx.tokens[typed.value.next];
  const word = ctx.tokens[typed.value.next + 1];
  if (dot?.kind !== TokenKind.Dot || word?.kind !== TokenKind.Identifier || word.text !== "this") return undefined;

  return parsed({ kind: ExprKind.Identifier, name: `${typeName(typed.value.node)}.this`, alias: false }, typed.value.next + 2);
}

/**
 * Parses "NAME.this" at pos, the receiver NAME of a method: a reference to its struct, so NAME.this.field reads a field
 * of it. Undefined when the tokens are not NAME.this.
 */
export function receiverOperand(ctx: Context, name: string, pos: number): Step<Expr> | undefined {
  const dot = ctx.tokens[pos + 1];
  const word = ctx.tokens[pos + 2];
  if (RESERVED.has(name) || dot?.kind !== TokenKind.Dot || word?.kind !== TokenKind.Identifier || word.text !== "this") return undefined;

  return parsed({ kind: ExprKind.Identifier, name: `${name}.this`, alias: false }, pos + 3);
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
  if (!args.ok) return args;

  const close = ctx.tokens[args.value.next];
  if (close?.kind !== TokenKind.CloseParen) {
    return fail(ctx, `${describe(ctx.source, close)}, where "," or ")" is required after an argument`, "the argument list has no comma or closing parenthesis after this argument.");
  }

  return parsed({ kind: ExprKind.Call, name, typeArgs, args: args.value.node }, args.value.next + 1);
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
  if (call === undefined || !call.ok) return call;
  if (call.value.node.kind !== ExprKind.Call) return undefined;

  const temp = ` receiver ${pos}`;
  const hold: Statement = { kind: StatementKind.Let, name: temp, mutable: true, value: target };
  return parsed({ hold, call: { ...call.value.node, receiver: temp } }, call.value.next);
}

/** The parsers a path value is read with. Passed in so the two modules do not import each other. */
interface PathParsers {
  readonly elements: ElementsParser;
  readonly expression: (ctx: Context, pos: number) => Step<Expr>;
}

/** Parses a path into a namespace, which calls a function or builds a struct. A path is not a value by itself. */
export function parsePathValue(ctx: Context, token: PathToken, pos: number, parsers: PathParsers): Step<Expr> {
  if (!ctx.paths.has(token.text)) {
    return err(
      malformed(
        ctx.source,
        `"${echoInput(token.text)}" at index ${token.index} is not an out member of a namespace`,
        "a path reaches only the members marked out in a namespace declared before this point.",
        `declare the namespace before this point and mark the member out, such as namespace Foo { out fn get() => 100; } Foo::get()`,
      ),
    );
  }

  if (opensGenericLiteral(ctx, pos + 1)) return parseGenericLiteral(ctx, token.text, pos, parsers.expression);
  if (opensStructLiteral(ctx, pos + 1)) return parseStructLiteral(ctx, token.text, pos, parsers.expression);

  const call = parseNamedCall(ctx, token.text, pos, parsers.elements);
  if (call !== undefined) return call;

  return err(
    malformed(
      ctx.source,
      `"${echoInput(token.text)}" at index ${token.index} is used as a value, where a call or a struct literal is required`,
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

  return err(moduleName(ctx, `"${echoInput(token.text)}" at index ${token.index} is a module, where a member or a reference is required`));
}
