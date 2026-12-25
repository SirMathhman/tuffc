// The errors for a name that is read as a type, or as a length, and cannot be one.
import { echoInput, type InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { TypeKind, type TypeExpr } from "../../base/ast.ts";
import { locateToken, malformed, type Context } from "../../base/parse-base.ts";

/** The error for a length parameter that is used where a type is required, or undefined when the name is not one. */
export function lengthAsTypeProblem(ctx: Context, word: string | undefined, named: TypeExpr | undefined): InterpretTuffError | undefined {
  if (word === undefined || named?.kind !== TypeKind.Param || named.bound !== "USize") return undefined;

  return malformed(
    ctx.source,
    `${word} is a length parameter, where a type is required`,
    "a parameter with the bound USize stands for a length, such as the 3 in [I32; 3], and a length is not a type.",
    `use ${word} as a length, such as [I32; ${word}], or declare it with the bound Int to make it a type.`,
  );
}

/** The error for a type parameter that is the length of an array type without the bound USize, or undefined when it is not one. */
export function lengthBoundProblem(ctx: Context, word: string | undefined, entry: TypeExpr | undefined): InterpretTuffError | undefined {
  if (word === undefined || entry?.kind !== TypeKind.Param || entry.bound === "USize") return undefined;

  return malformed(
    ctx.source,
    `${word} is a type parameter ${entry.bound === undefined ? "with no bound" : `with the bound ${entry.bound}`}, where the length of an array type must be a plain number or a length parameter with the bound USize`,
    "a length parameter stands for a length that a call gives, so it must be declared with the bound USize, and a struct or alias takes none.",
    `declare ${word} with the bound USize in a fn, such as fn g<${word} : USize>(...), or write the length as a plain number.`,
  );
}

/** The names that other languages give a type of this one, by the word written. */
const OTHER_NAMES: Record<string, string> = { i32: "I32", u8: "U8", usize: "USize", bool: "Bool", char: "Char", String: "&Str", str: "Str" };

/** The error for a name at pos that is read as a type and that no type declaration in scope gives. */
export function undeclaredType(ctx: Context, word: string, pos: number): InterpretTuffError {
  const name = echoInput(word);
  const at = locateToken(ctx, pos);

  if (word === "Void") {
    return malformed(ctx.source, `"Void" at ${at} is written only as a result, where a type is required`, "Void says that a function gives no value, so nothing can be declared to hold one.", "write Void only as the result of a function, such as () => Void, or write another type here.");
  }

  if (word === ctx.declaringStruct) {
    return malformed(ctx.source, `the struct "${name}" cannot hold itself at ${at}, where a type is required`, "a field's type must be declared before the struct, and a struct is not declared until its fields are read.", `give the field a type that is declared before "${name}".`);
  }

  const known = OTHER_NAMES[word];
  const missing = word.includes("::")
    ? `the namespace or module has no type named "${name}" that can be read at ${at}, where a type is required`
    : `no type named "${name}" is declared before its use at ${at}, where a type is required`;
  const declare = word.includes("::") ? `declare it with out in that namespace above this use, or correct the path.` : `declare "${name}" above this use, such as struct ${name} { ... } or type ${name} = ...;, or correct the spelling.`;

  return malformed(
    ctx.source,
    missing,
    "a type name must be declared by struct, type, or extern type, or be a type parameter, before the place that uses it. A type that a module declares out is written as Module::Name, or taken with let { Name } = Module;.",
    known === undefined ? declare : `write ${known}.`,
  );
}
