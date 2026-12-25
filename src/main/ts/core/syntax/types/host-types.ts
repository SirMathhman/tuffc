// Which types cross to a host: an extern fn's signature is checked against them where it is declared, and a generic one at each call.
import { TypeKind, type TypeExpr } from "../base/ast.ts";
import { echoInput } from "../../diagnostics/diagnostic.ts";
import { typeName } from "./type-name.ts";

/** What an extern fn may pass to a host, for a refusal of a type it may not. */
export const PASSABLE_WHY = "an extern fn passes numbers, booleans, Void, extern types, and structs and arrays of these by value, takes &Str and &[&Str] as parameters, and returns text only as &global Str. This type, or a field of it, is none of these.";

/** The part of a type that a host cannot pass, named as it is written. Each name is cut as every echoed name is. */
function shown(type: TypeExpr): string {
  return echoInput(typeName(type));
}

/**
 * The part of a type that a host cannot pass, or undefined when a host can pass the whole type: a number, a boolean, Void, an
 * extern type, or a struct or array of these, all by value. The struct of a fn is not one, since only its fn can build its private
 * state. A struct or array names the refused part inside it, down to the field or element that is refused. A type parameter of an
 * extern fn is passed where it is declared, when params is true, and each call checks the type it is given.
 */
export function refusedPart(type: TypeExpr, params = false): string | undefined {
  if (type.kind === TypeKind.Sized || type.kind === TypeKind.Bool || type.kind === TypeKind.Void) return undefined;
  if (type.kind === TypeKind.Param) return params ? undefined : shown(type);
  if (type.kind === TypeKind.Struct) {
    // An extern type is the host's own value, whatever its type arguments are.
    if (type.opaque === true) return undefined;
    if (type.satisfied !== undefined) return `${shown(type)}, the struct of a fn`;

    const refused = type.fields.flatMap((field) => {
      const part = refusedPart(field.type, params);
      return part === undefined ? [] : [`${shown(type)}, whose field "${echoInput(field.name)}" is ${part}`];
    });
    return refused[0];
  }
  if (type.kind === TypeKind.Array && type.slice !== true && type.text !== true) {
    const part = refusedPart(type.element, params);
    return part === undefined ? undefined : `${shown(type)}, whose elements are ${part}`;
  }

  return shown(type);
}

/** Whether a parameter type is &Str, which a host is given as a JS string. */
export function hostText(type: TypeExpr): boolean {
  return type.kind === TypeKind.Ref && type.writable !== true && type.referent.kind === TypeKind.Array && type.referent.text === true && type.referent.slice === true;
}

/** Whether a type is &[&Str], a shared reference to a slice of &Str: a host is given it as a JS array of strings. */
export function hostTextList(type: TypeExpr): boolean {
  return type.kind === TypeKind.Ref && type.writable !== true && type.referent.kind === TypeKind.Array && type.referent.slice === true && type.referent.text !== true && hostText(type.referent.element);
}
