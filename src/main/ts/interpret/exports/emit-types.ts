// Writes the TypeScript declarations of the structs that a module set's modules declare with out struct. A struct value is a plain
// object with a property for each field, so a declaration names each field by the TypeScript type of the value it holds.
import { echoInput, FILES, InterpretTuffReason, interpretError, type InterpretTuffError } from "../../core/diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../core/diagnostics/result.ts";
import { allResults } from "../../core/diagnostics/result-loops.ts";
import { BIG, isArrayKind, isStructKind, ValueKind, type Kind } from "../../core/semantics/types/base/kinds.ts";
import { kindOfType } from "../../core/semantics/types/type-test.ts";
import type { StructType } from "../../core/syntax/base/ast.ts";
import type { ModuleTypes } from "../../core/syntax/base/parse-base.ts";
import { TypeKind } from "../../core/syntax/nodes/ast-kinds.ts";

/** The sized types that hold up to 32 bits, and plain numbers, which are JavaScript numbers. */
const NUMBER_KINDS: ReadonlySet<ValueKind> = new Set([ValueKind.Number, ValueKind.U8, ValueKind.U16, ValueKind.U32, ValueKind.I8, ValueKind.I16, ValueKind.I32]);

/** The TypeScript type of a value of a plain kind, or undefined when TypeScript has no type for it. */
export function scalarType(kind: ValueKind): string | undefined {
  if (kind === ValueKind.Boolean) return "boolean";
  if (BIG.has(kind)) return "bigint";

  return NUMBER_KINDS.has(kind) ? "number" : undefined;
}

/**
 * The TypeScript type of a value of a kind, given the ids of the structs that the module declares. A struct is matched by its id,
 * which is unique to its declaration, so a struct of another module with the same name is not declared as this module's. Undefined
 * when TypeScript has no type for the kind: a reference, a slice, a union, a char, a fn, or a struct the module does not declare.
 */
export function typeOf(kind: Kind, declared: ReadonlyMap<number, string>): string | undefined {
  if (typeof kind === "string") return scalarType(kind);
  if (isArrayKind(kind)) {
    // A slice is a view of part of an array, which a plain object or array does not hold.
    if (kind.slice === true) return undefined;

    const element = typeOf(kind.element, declared);
    return element === undefined ? undefined : `${element}[]`;
  }
  if (isStructKind(kind)) return declared.get(kind.struct.id);

  return undefined;
}

/** The error for a field whose type has no TypeScript declaration yet. */
function unsupported(module: string, struct: string, field: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.TypeDeclaration,
    FILES.interpretTuff,
    echoInput(module),
    `the field "${field}" of the struct "${struct}" in the module "${module}" has a type that TypeScript has no declaration for`,
    "a TypeScript declaration is written for a number, a boolean, an owned array, and a struct that the same module declares with out struct. A field of another type, such as a reference, a slice, a union, a char, or a fn, has no TypeScript form yet.",
    `change the field "${field}" to one of those types, or declare the struct it names with out struct in the module "${module}".`,
  );
}

/** The interface of one struct, with a line for each of its fields. */
function interfaceOf(module: string, struct: StructType, declared: ReadonlyMap<number, string>): Result<string, InterpretTuffError> {
  return allResults(struct.fields, (field) => {
    const type = typeOf(kindOfType(field.type), declared);
    return type === undefined ? err(unsupported(module, struct.name, field.name)) : ok(`  ${field.name}: ${type};`);
  }).map((lines) => (lines.length === 0 ? `export interface ${struct.name} {}` : `export interface ${struct.name} {\n${lines.join("\n")}\n}`));
}

/** The structs that a module declares with out struct, once each by declaration. An out type alias is not a struct, so it is not declared. */
function structsOf(declared: ModuleTypes): readonly StructType[] {
  const structs = new Map<number, StructType>();
  for (const type of declared.types.values()) {
    if (type.kind === TypeKind.Struct) structs.set(type.id, type);
  }

  return [...structs.values()];
}

/** The error for a struct that this module declares with a type parameter or a private field, which a declaration cannot show. */
function refused(module: string, struct: StructType, cause: string, fix: string): InterpretTuffError {
  return interpretError(InterpretTuffReason.TypeDeclaration, FILES.interpretTuff, echoInput(module), `the struct "${struct.name}" in the module "${module}" ${cause}`, "a TypeScript declaration shows each field of a struct as a public property, so a struct it cannot show exactly is refused rather than declared wrongly.", fix);
}

/** The TypeScript file of one module, which declares each of its structs. */
function fileOf(module: string, declared: ModuleTypes): Result<string, InterpretTuffError> {
  // An extern type is a host's struct, which has no fields to declare.
  const structs = structsOf(declared).filter((struct) => struct.opaque !== true);
  const generic = structs.find((struct) => struct.params.length > 0);
  if (generic !== undefined) {
    return err(refused(module, generic, "has type parameters, which a TypeScript declaration does not take yet", `remove the type parameters of "${generic.name}", or stop declaring it with out struct in the module "${module}".`));
  }

  const hidden = structs.find((struct) => struct.fields.some((field) => field.hidden === true));
  if (hidden !== undefined) {
    return err(refused(module, hidden, "has a private field, which a TypeScript declaration would show as a public one", `move the private field out of "${hidden.name}", or stop declaring it with out struct in the module "${module}".`));
  }

  const declaredIds: ReadonlyMap<number, string> = new Map(structs.map((struct) => [struct.id, struct.name]));
  const header = `// Generated by tuffc from the Tuff module "${module}" with --types. Change the Tuff struct and run tuffc again, rather than this file.`;
  return allResults(structs, (struct) => interfaceOf(module, struct, declaredIds)).map((interfaces) => [header, ...interfaces].join("\n\n") + "\n");
}

/**
 * The TypeScript file of each module that declares a struct, by the module's name. The exported map is what the front end of a
 * compile records: the types that each reached module declares, by the module's path. No program is run, and nothing is parsed again.
 */
export function emitTuffTypes(exported: ReadonlyMap<string, ModuleTypes>): Result<Readonly<Record<string, string>>, InterpretTuffError> {
  const modules = [...exported].filter(([, declared]) => structsOf(declared).length > 0);
  return allResults(modules, ([module, declared]) => fileOf(module, declared).map((text): [string, string] => [module, text])).map((pairs) => Object.fromEntries(pairs));
}
