import { echoInput } from "../../diagnostics/diagnostic.ts";
import { ownedName } from "../types/owned-chain.ts";
import { err } from "../../diagnostics/result.ts";
import { TokenKind } from "../base/tokenize.ts";
import { ExprKind, TypeKind, type Expr, type FieldValue, type StructType, type TypeExpr } from "../base/ast.ts";
import { describe, isAlias, isNameToken, malformed, parsed, plainType, type Context, type Step } from "../base/parse-base.ts";
import { parseInstance, parseTypeArguments } from "../types/parsing/parse-type.ts";

/** Parses a whole expression, as parseExpression does in parse-expr.ts. Passed in so the two modules do not import each other. */
type ExpressionParser = (ctx: Context, pos: number) => Step<Expr>;

/**
 * Whether the "{" at pos starts the fields of a struct literal and not a block: it follows a
 * name and is followed by "field :", or by "}" when the name is a struct.
 */
export function opensStructLiteral(ctx: Context, pos: number): boolean {
  const name = ctx.tokens[pos - 1];
  if (!isNameToken(name) || ctx.tokens[pos]?.kind !== TokenKind.OpenBrace) return false;
  if (ctx.tokens[pos + 1]?.kind === TokenKind.CloseBrace) return ctx.types.has(name.text);

  return ctx.tokens[pos + 1]?.kind === TokenKind.Identifier && ctx.tokens[pos + 2]?.kind === TokenKind.Colon;
}

/**
 * Whether the "<" at pos starts the type arguments of a generic struct literal. The arguments are
 * read as a lookahead, and only a list followed by "{" counts, so "Name < value" stays a comparison
 * when Name is also a variable.
 */
export function opensGenericLiteral(ctx: Context, pos: number): boolean {
  const name = ctx.tokens[pos - 1];
  if (!isNameToken(name)) return false;
  if (ctx.aliasParams.has(name.text)) return argumentsThenBrace(ctx, pos);

  const generic = plainType(ctx, name.text);
  if (generic?.kind !== TypeKind.Struct || generic.params.length === 0 || generic.fromFn === true) return false;

  const instance = parseInstance(ctx, generic, pos);

  // A struct with no fields is also written without braces, such as None<I32>.
  return instance.match(({ next }) => ctx.tokens[next]?.kind === TokenKind.OpenBrace || generic.fields.length === 0, () => false);
}

/** Whether the "<" at pos starts a list of type arguments that is followed by "{". */
function argumentsThenBrace(ctx: Context, pos: number): boolean {
  const args = parseTypeArguments(ctx, pos);

  return args.match(({ next }) => ctx.tokens[next]?.kind === TokenKind.OpenBrace, () => false);
}

/** The struct under a name a literal can write: its own, or the path it was taken from when its own name is not in scope. */
function reachable(ctx: Context, declared: StructType): StructType {
  const own = ctx.types.get(declared.name);
  if (own?.kind === TypeKind.Struct && own.id === declared.id) return declared;

  return declared.display === undefined ? declared : { ...declared, name: declared.display };
}

/** The error for a literal that names a type alias, which builds no struct. declared is the type of a plain alias. */
function aliasLiteral<T>(ctx: Context, name: string, declared: TypeExpr | undefined): Step<T> {
  const fix = declared === undefined
    ? `write the struct's own name with its type arguments, such as Box<U8> { ... }`
    : declared.kind === TypeKind.Struct
      ? `write the struct's own name, such as ${example(reachable(ctx, declared))}`
      : `write the name of a struct declared with struct, such as struct P { x : I32 } and P { x : 1 }.`;

  return problem(
    ctx,
    `"${name}" is a type alias, and a struct literal needs the struct's own name`,
    "a literal builds a struct value, and an alias names a type, not the struct's own name.",
    fix,
  );
}

/** The error for a literal that names an owned type. A value of its base becomes one where the owned type is declared. */
function ownedLiteral<T>(ctx: Context, name: string, declared: StructType): Step<T> {
  return problem(
    ctx,
    `"${name}" is an owned type, and a struct literal needs the struct's own name`,
    "a literal builds a value of a struct, which becomes the owned type where a place declares that type.",
    `write the struct's literal under the owned type, such as let x : ${name} = ${example(declared)};`,
  );
}

function problem<T>(ctx: Context, cause: string, why: string, fix: string): Step<T> {
  return err(malformed(ctx.source, cause, why, fix));
}

/** A struct literal written in full, for a fix message. */
function example(type: StructType): string {
  return `${type.name} { ${type.fields.map((field) => `${field.name} : ...`).join(", ")} }`;
}

/** Parses "NAME { field : expression, ... }", which gives every field of the struct once. The name is at pos. */
export function parseStructLiteral(ctx: Context, name: string, pos: number, expression: ExpressionParser): Step<Expr> {
  const declared = plainType(ctx, name);
  if (declared?.kind === TypeKind.Struct && declared.opaque === true) return builtByHost(ctx, name);
  if (declared?.kind === TypeKind.Struct && declared.owned?.[0] !== undefined && ownedName(declared.owned[0]) === name) return ownedLiteral(ctx, name, declared);
  if (isAlias(ctx, name)) return aliasLiteral(ctx, name, declared);

  if (declared?.kind !== TypeKind.Struct) {
    return problem(
      ctx,
      `no struct named "${name}" is declared before this literal`,
      "a literal builds a value of a struct, and no struct of that name is declared before this point.",
      `declare it first, such as struct ${name} { x : I32 }`,
    );
  }

  if (declared.params.length > 0) {
    return problem(
      ctx,
      `the struct "${name}" takes type arguments, but the literal gives none`,
      "a generic struct's fields depend on its type arguments, so a literal must name them.",
      `write the arguments in angle brackets, such as ${name}<${declared.params.map(() => "U8").join(", ")}> { ... }`,
    );
  }

  return buildLiteral(ctx, name, declared, pos + 2, expression);
}

/**
 * Parses "NAME<A, ...> { field : expression, ... }", the literal of a generic struct, which gives
 * the type arguments first. The name is at pos, and "<" follows it.
 */
export function parseGenericLiteral(ctx: Context, name: string, pos: number, expression: ExpressionParser): Step<Expr> {
  if (isAlias(ctx, name)) return aliasLiteral(ctx, name, plainType(ctx, name));

  const generic = plainType(ctx, name);
  if (generic?.kind === TypeKind.Struct && generic.opaque === true) return builtByHost(ctx, name);
  if (generic?.kind !== TypeKind.Struct || generic.params.length === 0) {
    return problem(
      ctx,
      `"${name}" is not a generic struct, so it takes no type arguments`,
      "only a struct declared with type parameters takes an argument list after its name.",
      `write the struct's name alone, such as ${name} { ... }`,
    );
  }

  return parseInstance(ctx, generic, pos + 1).andThen((instance) => {
    const open = ctx.tokens[instance.next];
    if (open?.kind !== TokenKind.OpenBrace && generic.fields.length === 0) return parsed({ kind: ExprKind.Struct, type: instance.node, fields: [] }, instance.next);
    if (open?.kind !== TokenKind.OpenBrace) {
      return problem(
        ctx,
        `${describe(ctx.source, open)}, where "{" is required after the type arguments of a struct literal`,
        "a literal of a generic struct gives its type arguments, then its fields in braces.",
        `write the literal as ${name}<U8> { ... }`,
      );
    }

    return buildLiteral(ctx, name, instance.node, instance.next + 1, expression);
  });
}

/** Parses the fields of a literal from fieldsAt through the "}", and checks that each field has one value. */
function buildLiteral(ctx: Context, name: string, type: StructType, fieldsAt: number, expression: ExpressionParser): Step<Expr> {
  const fields = parseFieldValues(ctx, type, fieldsAt, [], expression);
  return fields.andThen((fieldsValue) => {
    const missing = type.fields.find((field) => !fieldsValue.node.some((given) => given.name === field.name));
    if (missing !== undefined) {
      return problem(ctx, `the literal of "${name}" gives no value for the field "${missing.name}"`, "every field of the struct needs a value, and this one has none.", `give every field, as in ${example(type)}`);
    }

    return parsed({ kind: ExprKind.Struct, type, fields: fieldsValue.node }, fieldsValue.next);
  });
}

/** Parses the fields from pos through the "}". before holds the fields already parsed. */
function parseFieldValues(
  ctx: Context,
  type: StructType,
  pos: number,
  before: readonly FieldValue[],
  expression: ExpressionParser,
): Step<readonly FieldValue[]> {
  if (before.length === 0 && ctx.tokens[pos]?.kind === TokenKind.CloseBrace) return parsed(before, pos + 1);

  const name = ctx.tokens[pos];
  const fix = `write the literal as ${example(type)}`;
  if (name?.kind !== TokenKind.Identifier) return problem(ctx, `${describe(ctx.source, name)}, where a field name is required`, "each field of a literal starts with its name.", fix);
  if (!type.fields.some((field) => field.name === name.text)) {
    return problem(ctx, `the struct "${type.name}" has no field "${name.text}"`, "a literal can only give fields that the struct declares.", fix);
  }
  if (before.some((given) => given.name === name.text)) {
    return problem(ctx, `the field "${name.text}" is given twice in the literal of "${type.name}"`, "a field can take only one value, and the literal already gives it one.", fix);
  }
  if (ctx.tokens[pos + 1]?.kind !== TokenKind.Colon) {
    return problem(ctx, `${describe(ctx.source, ctx.tokens[pos + 1])}, where ":" is required after a field name`, "a field is written as its name, a colon, and its value.", fix);
  }

  const value = expression(ctx, pos + 2);
  return value.andThen((valueValue) => {
    const fields = [...before, { name: name.text, value: valueValue.node }];
    const next = ctx.tokens[valueValue.next];
    if (next?.kind === TokenKind.Comma) return parseFieldValues(ctx, type, valueValue.next + 1, fields, expression);
    if (next?.kind === TokenKind.CloseBrace) return parsed(fields, valueValue.next + 1);

    return problem(ctx, `${describe(ctx.source, next)}, where "," or "}" is required after a field`, "the literal has no comma or closing brace after this field.", fix);
  });
}

/** The error for a literal of an extern type, whose values only a host builds. */
function builtByHost<T>(ctx: Context, name: string): Step<T> {
  return err(malformed(ctx.source, `a literal builds "${echoInput(name)}", which is an extern type`, "an extern type has no fields, and only the host knows what its value holds.", `get the value from an extern fn that returns it, such as extern fn make() : ${echoInput(name)};.`));
}
