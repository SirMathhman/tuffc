import { locate } from "../../../diagnostics/locate.ts";
import { err } from "../../../diagnostics/result.ts";
import { Operator, TokenKind } from "../../base/tokenize.ts";
import { TypeKind, type TypeExpr } from "../../base/ast.ts";
import { parseDeclaredType } from "../../types/parsing/parse-type.ts";
import { ownedEntry } from "../../types/owned-chain.ts";
import { paramNames } from "../../types/same-type.ts";
import { typeName } from "../../types/type-name.ts";
import { RESERVED, describe, malformed, parsed, type Context, type Step } from "../../forms/parse-expr.ts";
import { parseTypeParams } from "./generics/parse-type-params.ts";

/** The fix for a type alias that is not written in full. */
const ALIAS_FIX = `write a type alias as type Byte = U8;`;

/** The parameters of an alias that takes none. */
const NO_PARAMS: readonly string[] = [];

/** The drop that a type declaration names: the fn that ends a value, and the owned type that the declaration makes. */
export interface DropDecl {
  readonly fn: string;
  readonly base: TypeExpr;
  readonly owned: string;
}

/** The name, the type parameters, and the type of one alias declaration. */
export interface AliasDecl {
  readonly name: string;
  readonly params: readonly string[];
  readonly type: TypeExpr;
  readonly drop?: DropDecl;
}

/**
 * Parses "type NAME [<T, ...>] = TYPE ;". The "type" is at pos. The type is parsed before NAME is declared,
 * so an alias cannot name itself. An alias is transparent: NAME stands for exactly TYPE, with each
 * parameter replaced by its argument at each use. Each parameter must be used by TYPE.
 *
 * "type NAME = TYPE drop f;", where TYPE is a struct or array, makes NAME an owned type of TYPE, which f drops.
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
        `the name "${name.text}" at ${locate(ctx.source, name.index)} is already declared as a type`,
        "a name can name only one type in a block and the blocks inside it, and this name already names one.",
        `choose a name that no struct or type alias already uses, or remove the earlier declaration.`,
      ),
    );
  }

  const angle = ctx.tokens[pos + 2];
  const params = angle?.kind === TokenKind.Operator && angle.op === Operator.Less ? parseTypeParams(ctx, pos + 3, []) : parsed(NO_PARAMS, pos + 2);
  return params.andThen((paramsValue) => {
    const equals = ctx.tokens[paramsValue.next];
    if (equals?.kind !== TokenKind.Equals) {
      return err(malformed(ctx.source, `${describe(ctx.source, equals)}, where "=" is required after the name of a type alias`, "an alias is the name, then =, then the type it stands for.", ALIAS_FIX));
    }

    const inside = new Map(ctx.types);
    for (const param of paramsValue.node) inside.set(param, { kind: TypeKind.Param, name: param });

    const type = parseDeclaredType({ ...ctx, types: inside }, paramsValue.next + 1);
    return type.andThen((typeValue) => {
      const unused = paramsValue.node.find((param) => !paramNames(typeValue.node).includes(param));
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

      const word = ctx.tokens[typeValue.next];
      const dropWord = word?.kind === TokenKind.Identifier && word.text === "drop";
      const fn = ctx.tokens[typeValue.next + 1];
      if (dropWord && (fn?.kind !== TokenKind.Identifier || RESERVED.has(fn.text))) {
        return err(malformed(ctx.source, `${describe(ctx.source, fn)}, where the name of a fn is required after "drop"`, "an owned type is dropped by a fn that is named after drop.", `name a fn that takes ${typeName(typeValue.node)}, such as type ${name.text} = ${typeName(typeValue.node)} drop close;`));
      }

      const end = dropWord ? typeValue.next + 2 : typeValue.next;
      const semi = ctx.tokens[end];
      if (semi?.kind !== TokenKind.Semicolon) {
        return err(malformed(ctx.source, `${describe(ctx.source, semi)}, where ";" is required after a type alias`, "an alias ends with a semicolon, and the token after its type is not one.", ALIAS_FIX));
      }

      if (!dropWord || fn?.kind !== TokenKind.Identifier) return parsed({ name: name.text, params: paramsValue.node, type: typeValue.node }, end + 1);

      const owned = ownedEntry(name.text, name.index);
      return asOwnedType(ctx, name.text, owned, typeValue.node).andThen((named) => parsed({ name: name.text, params: paramsValue.node, type: named.node, drop: { fn: fn.text, base: typeValue.node, owned } }, end + 1));
    });
  });
}

/** The base type with the entry added to its chain. Only a struct or an array moves, so only they can have a drop of their own. */
function asOwnedType(ctx: Context, name: string, entry: string, base: TypeExpr): Step<TypeExpr> {
  if ((base.kind === TypeKind.Struct && base.copy !== true && base.opaque !== true) || (base.kind === TypeKind.Array && base.slice !== true)) {
    return parsed({ ...base, owned: [entry, ...(base.owned ?? [])] }, 0);
  }

  return err(
    malformed(
      ctx.source,
      `the base of the owned type "${name}" is ${typeName(base)}, which is not a struct that moves or an array`,
      "an owned type has its own drop, and only an array or a struct that is not copy is moved, so only they can be dropped once.",
      `use a struct or an array as the base, such as type ${name} = [I32; 2] drop f;, or write type ${name} = ${typeName(base)}; for an alias.`,
    ),
  );
}
