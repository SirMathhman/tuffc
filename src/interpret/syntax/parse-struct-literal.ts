import { err } from "../../diagnostics/result.ts";
import { TokenKind } from "./tokenize.ts";
import { ExprKind, TypeKind, type Expr, type FieldValue, type StructType } from "./ast.ts";
import { describe, malformed, parsed, type Context, type Step } from "./parse-base.ts";

/** Parses a whole expression, as parseExpression does in parse-expr.ts. Passed in so the two modules do not import each other. */
type ExpressionParser = (ctx: Context, pos: number) => Step<Expr>;

/**
 * Whether the "{" at pos starts the fields of a struct literal and not a block: it follows a
 * name and is followed by "field :", or by "}" when the name is a struct.
 */
export function opensStructLiteral(ctx: Context, pos: number): boolean {
  const name = ctx.tokens[pos - 1];
  if (name?.kind !== TokenKind.Identifier || ctx.tokens[pos]?.kind !== TokenKind.OpenBrace) return false;
  if (ctx.tokens[pos + 1]?.kind === TokenKind.CloseBrace) return ctx.types.has(name.text);

  return ctx.tokens[pos + 1]?.kind === TokenKind.Identifier && ctx.tokens[pos + 2]?.kind === TokenKind.Colon;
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
  const declared = ctx.types.get(name);
  if (declared === undefined) {
    return problem(
      ctx,
      `no struct named "${name}" is declared before this literal`,
      "a literal builds a value of a struct, and no struct of that name is declared before this point.",
      `declare it first, such as struct ${name} { x : I32 }`,
    );
  }
  if (declared.kind !== TypeKind.Struct || declared.name !== name) {
    return problem(
      ctx,
      `"${name}" is a type alias, and a struct literal needs the struct's own name`,
      "a literal builds a struct value, and an alias names a type, not the struct's own name.",
      declared.kind === TypeKind.Struct
        ? `write the struct's own name, such as ${example(declared)}`
        : `write the name of a struct declared with struct, such as struct P { x : I32 } and P { x : 1 }.`,
    );
  }

  const type = declared;

  const fields = parseFieldValues(ctx, type, pos + 2, [], expression);
  if (!fields.ok) return fields;

  const missing = type.fields.find((field) => !fields.value.node.some((given) => given.name === field.name));
  if (missing !== undefined) {
    return problem(ctx, `the literal of "${name}" gives no value for the field "${missing.name}"`, "every field of the struct needs a value, and this one has none.", `give every field, as in ${example(type)}`);
  }

  return parsed({ kind: ExprKind.Struct, type, fields: fields.value.node }, fields.value.next);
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
  if (!value.ok) return value;

  const fields = [...before, { name: name.text, value: value.value.node }];
  const next = ctx.tokens[value.value.next];
  if (next?.kind === TokenKind.Comma) return parseFieldValues(ctx, type, value.value.next + 1, fields, expression);
  if (next?.kind === TokenKind.CloseBrace) return parsed(fields, value.value.next + 1);

  return problem(ctx, `${describe(ctx.source, next)}, where "," or "}" is required after a field`, "the literal has no comma or closing brace after this field.", fix);
}
