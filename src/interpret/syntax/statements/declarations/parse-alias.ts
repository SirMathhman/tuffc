import { err } from "../../../../diagnostics/result.ts";
import { Operator, TokenKind } from "../../tokenize.ts";
import { TypeKind, type TypeExpr } from "../../ast.ts";
import { parseType } from "../../types/parse-type.ts";
import { paramNames } from "../../types/same-type.ts";
import { typeName } from "../../types/type-name.ts";
import { RESERVED, describe, malformed, parsed, type Context, type Step } from "../../parse-expr.ts";
import { parseTypeParams } from "./generics/parse-type-params.ts";

/** The fix for a type alias that is not written in full. */
const ALIAS_FIX = `write a type alias as type Byte = U8;`;

/** The parameters of an alias that takes none. */
const NO_PARAMS: readonly string[] = [];

/** The name, the type parameters, and the type of one alias declaration. */
export interface AliasDecl {
  readonly name: string;
  readonly params: readonly string[];
  readonly type: TypeExpr;
}

/**
 * Parses "type NAME [<T, ...>] = TYPE ;". The "type" is at pos. The type is parsed before NAME is declared,
 * so an alias cannot name itself. An alias is transparent: NAME stands for exactly TYPE, with each
 * parameter replaced by its argument at each use. Each parameter must be used by TYPE.
 *
 * With owned, the declaration is "owned type NAME = TYPE;", where TYPE is a struct or array and NAME stands for TYPE as a
 * owned type of it.
 */
export function parseAlias(ctx: Context, pos: number, owned = false): Step<AliasDecl> {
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

  const angle = ctx.tokens[pos + 2];
  const params = angle?.kind === TokenKind.Operator && angle.op === Operator.Less ? parseTypeParams(ctx, pos + 3, []) : parsed(NO_PARAMS, pos + 2);
  if (!params.ok) return params;

  const equals = ctx.tokens[params.value.next];
  if (equals?.kind !== TokenKind.Equals) {
    return err(malformed(ctx.source, `${describe(ctx.source, equals)}, where "=" is required after the name of a type alias`, "an alias is the name, then =, then the type it stands for.", ALIAS_FIX));
  }

  const inside = new Map(ctx.types);
  for (const param of params.value.node) inside.set(param, { kind: TypeKind.Param, name: param });

  const type = parseType({ ...ctx, types: inside }, params.value.next + 1);
  if (!type.ok) return type;

  const unused = params.value.node.find((param) => !paramNames(type.value.node).includes(param));
  if (unused !== undefined) {
    return err(
      malformed(
        ctx.source,
        `the type parameter "${unused}" of the alias "${name.text}" is not used by the type it stands for`,
        "a type parameter must appear in the type, so that each argument changes the type the alias names.",
        `use "${unused}" in the type after =, or remove it from the parameters of "${name.text}".`,
      ),
    );
  }

  const semi = ctx.tokens[type.value.next];
  if (semi?.kind !== TokenKind.Semicolon) {
    return err(malformed(ctx.source, `${describe(ctx.source, semi)}, where ";" is required after a type alias`, "an alias ends with a semicolon, and the token after its type is not one.", ALIAS_FIX));
  }

  const named = owned ? asOwnedType(ctx, name.text, type.value.node) : parsed(type.value.node, 0);
  if (!named.ok) return named;

  return parsed({ name: name.text, params: params.value.node, type: named.value.node }, type.value.next + 1);
}

/** The base type with name added to its chain. Only a struct or an array moves, so only they can have a drop of their own. */
function asOwnedType(ctx: Context, name: string, base: TypeExpr): Step<TypeExpr> {
  if ((base.kind === TypeKind.Struct && base.copy !== true) || (base.kind === TypeKind.Array && base.slice !== true)) {
    return parsed({ ...base, owned: [name, ...(base.owned ?? [])] }, 0);
  }

  return err(
    malformed(
      ctx.source,
      `the base of the owned type "${name}" is ${typeName(base)}, which is not a struct that moves or an array`,
      "an owned type has its own drop, and only an array or a struct that is not copy is moved, so only they can be dropped once.",
      `use a struct or an array as the base, such as owned type ${name} = [I32; 2];, or write type ${name} = ${typeName(base)}; for an alias.`,
    ),
  );
}
