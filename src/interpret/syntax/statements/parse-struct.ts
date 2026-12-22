import { err } from "../../../diagnostics/result.ts";
import { TokenKind } from "../tokenize.ts";
import { TypeKind, type FieldDecl, type StructType } from "../ast.ts";
import { parseType } from "../types/parse-type.ts";
import { RESERVED, describe, malformed, parsed, type Context, type Step } from "../parse-expr.ts";

/** The fix for a struct declaration that is not written in full. */
const STRUCT_FIX = `write a struct as struct Name { x : I32, mut y : Bool }`;

function problem<T>(ctx: Context, cause: string, why: string): Step<T> {
  return err(malformed(ctx.source, cause, why, STRUCT_FIX));
}

/** Parses "struct NAME { [mut] FIELD : TYPE, ... }". The "struct" is at pos. No ";" follows it. */
export function parseStruct(ctx: Context, pos: number): Step<StructType> {
  const name = ctx.tokens[pos + 1];
  if (name?.kind !== TokenKind.Identifier || RESERVED.has(name.text)) {
    return problem(ctx, `${describe(ctx.source, name)}, where a name is required after "struct"`, "a struct is declared by a plain name, and the token after struct is not one.");
  }

  const earlier = ctx.types.get(name.text);
  if (earlier !== undefined) {
    const cause = earlier.kind === TypeKind.Struct && earlier.name === name.text
      ? `the struct "${name.text}" at index ${name.index} is already declared`
      : `the name "${name.text}" at index ${name.index} is already declared as a type alias`;
    return problem(ctx, cause, "a name names one struct or alias in scope, and this name already does.");
  }
  if (ctx.tokens[pos + 2]?.kind !== TokenKind.OpenBrace) {
    return problem(ctx, `${describe(ctx.source, ctx.tokens[pos + 2])}, where "{" is required after the name of a struct`, "a struct's fields are in braces, and the token after the name is not an opening brace.");
  }

  const fields = parseFields(ctx, pos + 3, []);
  if (!fields.ok) return fields;

  return parsed({ kind: TypeKind.Struct, name: name.text, id: name.index, fields: fields.value.node }, fields.value.next);
}

/** Parses one "[mut] NAME : TYPE" at pos, then the rest, through the "}". before holds the fields already parsed. */
function parseFields(ctx: Context, pos: number, before: readonly FieldDecl[]): Step<readonly FieldDecl[]> {
  const first = ctx.tokens[pos];
  const mutable = first?.kind === TokenKind.Identifier && first.text === "mut";
  const at = mutable ? pos + 1 : pos;
  const name = ctx.tokens[at];
  if (name?.kind !== TokenKind.Identifier || RESERVED.has(name.text)) {
    return problem(ctx, `${describe(ctx.source, name)}, where a field name is required`, "each field starts with its name, and the token here is not a name.");
  }
  if (before.some((field) => field.name === name.text)) {
    return problem(ctx, `the field "${name.text}" at index ${name.index} is declared twice`, "a field name can be used once in a struct, and this one already is.");
  }

  const colon = ctx.tokens[at + 1];
  if (colon?.kind !== TokenKind.Colon) {
    return problem(ctx, `${describe(ctx.source, colon)}, where ":" and a type are required after a field name`, "each field is written as its name, a colon, and its type.");
  }

  const type = parseType(ctx, at + 2);
  if (!type.ok) return type;

  const fields = [...before, { name: name.text, type: type.value.node, mutable }];
  const next = ctx.tokens[type.value.next];
  if (next?.kind === TokenKind.Comma) return parseFields(ctx, type.value.next + 1, fields);
  if (next?.kind === TokenKind.CloseBrace) return parsed(fields, type.value.next + 1);

  return problem(ctx, `${describe(ctx.source, next)}, where "," or "}" is required after a field`, "the struct has no comma or closing brace after this field.");
}
