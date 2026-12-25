import { memberNameProblem } from "../../base/parse-base.ts";
import { locate } from "../../../diagnostics/locate.ts";
import { err } from "../../../diagnostics/result.ts";
import { Operator, TokenKind } from "../../base/tokenize.ts";
import { TypeKind, type FieldDecl, type StructType } from "../../base/ast.ts";
import { typeName } from "../../types/type-name.ts";
import { parseType } from "../../types/parsing/parse-type.ts";
import { parseRefinement } from "../../types/parsing/parse-refinement.ts";
import { parseTypeParams } from "./generics/parse-type-params.ts";
import { RESERVED, describe, isFieldName, malformed, parsed, type Context, type Step } from "../../forms/parse-expr.ts";

/** The fix for a struct declaration that is not written in full. */
const STRUCT_FIX = `write a struct as struct Name { x : I32, mut y : Bool }`;

function problem<T>(ctx: Context, cause: string, why: string): Step<T> {
  return err(malformed(ctx.source, cause, why, STRUCT_FIX));
}

/**
 * Parses "struct NAME { [mut] FIELD : TYPE, ... }", or "struct NAME<T, ...> { ... }" for a generic
 * struct, whose fields may use each parameter as a type. The "struct" is at pos. No ";" follows it.
 */
export function parseStruct(ctx: Context, pos: number, copied = false): Step<StructType> {
  const name = ctx.tokens[pos + 1];
  if (name?.kind !== TokenKind.Identifier || RESERVED.has(name.text)) {
    return problem(ctx, `${describe(ctx.source, name)}, where a name is required after "struct"`, "a struct is declared by a plain name, and the token after struct is not one.");
  }

  const earlier = ctx.types.get(name.text);
  if (earlier !== undefined) {
    const cause = earlier.kind === TypeKind.Struct && earlier.name === name.text
      ? `the struct "${name.text}" at ${locate(ctx.source, name.index)} is already declared`
      : `the name "${name.text}" at ${locate(ctx.source, name.index)} is already declared as a type alias`;
    return problem(ctx, cause, "a name names one struct or alias in scope, and this name already does.");
  }

  const generic = ctx.tokens[pos + 2];
  const params = generic?.kind === TokenKind.Operator && generic.op === Operator.Less ? parseTypeParams(ctx, pos + 3, []) : parsed([], pos + 2);
  return params.andThen((paramsValue) => {
    const open = ctx.tokens[paramsValue.next];
    if (open?.kind !== TokenKind.OpenBrace) {
      return problem(ctx, `${describe(ctx.source, open)}, where "{" is required after the name of a struct`, "a struct's fields are in braces, and the token after the name is not an opening brace.");
    }

    // Inside the fields, each parameter names a type parameter, which every use replaces with its argument.
    const types = new Map(ctx.types);
    for (const param of paramsValue.node) types.set(param, { kind: TypeKind.Param, name: param });

    const fields = parseFields({ ...ctx, types, declaringStruct: name.text }, paramsValue.next + 1, []);
    return fields.andThen((fieldsValue) => {
      const struct: StructType = { kind: TypeKind.Struct, name: name.text, id: name.index, params: paramsValue.node, args: [], fields: fieldsValue.node };
      if (!copied) return parsed(struct, fieldsValue.next);

      // A copy struct is copied on every read, so each field must be copied with it: a number, a boolean, or a copy struct.
      for (const field of fieldsValue.node) {
        const copyable = field.type.kind === TypeKind.Sized || field.type.kind === TypeKind.Bool || field.type.kind === TypeKind.Char || (field.type.kind === TypeKind.Struct && field.type.copy === true);
        if (!copyable) {
          return err(
            malformed(
              ctx.source,
              `the field "${field.name}" of the copy struct "${name.text}" has type ${typeName(field.type)}, which is not copied`,
              "a copy struct is copied instead of moved, so each of its fields must be copied too: a number, a boolean, or another copy struct.",
              `make the field "${field.name}" a number, a boolean, or a copy struct, or remove copy from struct "${name.text}".`,
            ),
          );
        }
      }

      return parsed({ ...struct, copy: true }, fieldsValue.next);
    });
  });
}

/** Whether a struct declaration starts at pos: the word struct, or copy just before it. */
export function opensStruct(ctx: Context, pos: number): boolean {
  const token = ctx.tokens[pos];
  if (token?.kind !== TokenKind.Identifier) return false;
  if (token.text === "struct") return true;

  const following = ctx.tokens[pos + 1];
  return token.text === "copy" && following?.kind === TokenKind.Identifier && following.text === "struct";
}

/** Parses a struct declaration that opensStruct accepts: the optional copy word, then the struct at pos. */
export function parseStructDeclaration(ctx: Context, pos: number): Step<StructType> {
  const first = ctx.tokens[pos];
  const copied = first?.kind === TokenKind.Identifier && first.text === "copy";

  return parseStruct(ctx, copied ? pos + 1 : pos, copied);
}

/** Parses one "[mut] NAME : TYPE" at pos, then the rest, through the "}". before holds the fields already parsed. */
function parseFields(ctx: Context, pos: number, before: readonly FieldDecl[]): Step<readonly FieldDecl[]> {
  if (before.length === 0 && ctx.tokens[pos]?.kind === TokenKind.CloseBrace) return parsed([], pos + 1);

  const first = ctx.tokens[pos];
  const mutable = first?.kind === TokenKind.Identifier && first.text === "mut";
  const at = mutable ? pos + 1 : pos;
  const name = ctx.tokens[at];
  const refused = memberNameProblem(ctx, name, undefined, "field");
  if (refused !== undefined) return err(refused);
  if (name?.kind !== TokenKind.Identifier || !isFieldName(name.text)) {
    return problem(ctx, `${describe(ctx.source, name)}, where a field name is required`, "each field starts with its name, and the token here is not a name.");
  }
  if (before.some((field) => field.name === name.text)) {
    return problem(ctx, `the field "${name.text}" at ${locate(ctx.source, name.index)} is declared twice`, "a field name can be used once in a struct, and this one already is.");
  }

  const colon = ctx.tokens[at + 1];
  if (colon?.kind !== TokenKind.Colon) {
    return problem(ctx, `${describe(ctx.source, colon)}, where ":" and a type are required after a field name`, "each field is written as its name, a colon, and its type.");
  }

  const type = parseType(ctx, at + 2);
  return type.andThen((typeValue) => {
    // A field may end with a refinement, such as != 0 in I32 != 0. A mut field takes none, since an assignment to it is not checked.
    return parseRefinement(ctx, typeValue.next, typeValue.node, '"," or "}"').andThen((refined) => {
      if (mutable && refined.node.kind === TypeKind.Sized && refined.node.refinement !== undefined) {
        return problem(ctx, `the field "${name.text}" is mut with a refinement, which a mut field cannot take yet`, "a mut field is assigned again later, and an assignment is not checked against a refinement.");
      }

      const fields = [...before, { name: name.text, type: refined.node, mutable }];
      const next = ctx.tokens[refined.next];
      if (next?.kind === TokenKind.Comma) return parseFields(ctx, refined.next + 1, fields);
      if (next?.kind === TokenKind.CloseBrace) return parsed(fields, refined.next + 1);

      return problem(ctx, `${describe(ctx.source, next)}, where "," or "}" is required after a field`, "the struct has no comma or closing brace after this field.");
    });
  });
}
