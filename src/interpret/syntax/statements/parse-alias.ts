import { err } from "../../../diagnostics/result.ts";
import { TokenKind } from "../tokenize.ts";
import type { TypeExpr } from "../ast.ts";
import { parseType } from "../types/parse-type.ts";
import { RESERVED, describe, malformed, parsed, type Context, type Step } from "../parse-expr.ts";

/** The fix for a type alias that is not written in full. */
const ALIAS_FIX = `write a type alias as type Byte = U8;`;

/** The name and the type of one alias declaration. */
// eslint-disable-next-line functional/type-declaration-immutability -- part of the parsed tree, which is built once and never mutated
export interface AliasDecl {
  readonly name: string;
  readonly type: TypeExpr;
}

/**
 * Parses "type NAME = TYPE ;". The "type" is at pos. The type is parsed before NAME is declared,
 * so an alias cannot name itself. An alias is transparent: NAME stands for exactly TYPE.
 */
export function parseAlias(ctx: Context, pos: number): Step<AliasDecl> {
  const name = ctx.tokens[pos + 1];
  if (name?.kind !== TokenKind.Identifier || RESERVED.has(name.text)) {
    return err(malformed(ctx.source, `${describe(ctx.source, name)}, where a name is required after "type"`, "an alias is declared by a plain name, and the token after type is not one.", ALIAS_FIX));
  }
  if (ctx.types.has(name.text)) {
    return err(
      malformed(
        ctx.source,
        `the name "${name.text}" at index ${name.index} is already declared as a type`,
        "a name can name only one type in a block and the blocks inside it, and this name already names one.",
        `choose a name that no struct or type alias already uses, or remove the earlier declaration.`,
      ),
    );
  }
  if (ctx.tokens[pos + 2]?.kind !== TokenKind.Equals) {
    return err(malformed(ctx.source, `${describe(ctx.source, ctx.tokens[pos + 2])}, where "=" is required after the name of a type alias`, "an alias is the name, then =, then the type it stands for.", ALIAS_FIX));
  }

  const type = parseType(ctx, pos + 3);
  if (!type.ok) return type;

  const semi = ctx.tokens[type.value.next];
  if (semi?.kind !== TokenKind.Semicolon) {
    return err(malformed(ctx.source, `${describe(ctx.source, semi)}, where ";" is required after a type alias`, "an alias ends with a semicolon, and the token after its type is not one.", ALIAS_FIX));
  }

  return parsed({ name: name.text, type: type.value.node }, type.value.next + 1);
}
