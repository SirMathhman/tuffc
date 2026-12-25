// Writes the TypeScript declarations of the structs that a module set's modules declare with out struct. A struct value is a plain
// object with a property for each field, so a declaration names each field by the TypeScript type of the value it holds.
import { echoInput, FILES, InterpretTuffReason, interpretError, type InterpretTuffError } from "../core/diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../core/diagnostics/result.ts";
import { allResults } from "../core/diagnostics/result-loops.ts";
import type { TypeTable } from "../core/semantics/state/query.ts";
import { isArrayKind, isStructKind, ValueKind, type Kind } from "../core/semantics/types/base/kinds.ts";
import { kindOfType } from "../core/semantics/types/type-test.ts";
import type { FieldDecl, StructType } from "../core/syntax/base/ast.ts";
import type { ModuleTypes, NativeImport } from "../core/syntax/base/parse-base.ts";
import { TypeKind } from "../core/syntax/nodes/ast-kinds.ts";
import { BIG } from "../compile/js/base/kinds.ts";
import type { Natives } from "./native-libraries.ts";
import { interfacesOf } from "./native-transpile.ts";
import { importedTypes } from "./native-types.ts";
import { frontEnd } from "./front-end.ts";
import { restated } from "./interpret-tuff.ts";
import { linkSourceModules } from "./source-modules.ts";

/** The sized types that hold up to 32 bits, which are JavaScript numbers. */
const NUMBER_KINDS: ReadonlySet<ValueKind> = new Set([ValueKind.U8, ValueKind.U16, ValueKind.U32, ValueKind.I8, ValueKind.I16, ValueKind.I32]);

/** The TypeScript type of a value of a plain kind, or undefined when TypeScript has no type for it. */
function scalarType(kind: ValueKind): string | undefined {
  if (kind === ValueKind.Boolean) return "boolean";
  if (BIG.has(kind)) return "bigint";

  return NUMBER_KINDS.has(kind) ? "number" : undefined;
}

/**
 * The TypeScript type of a value of a kind, given the names of the structs that the module declares. Undefined when TypeScript has
 * no type for the kind: a reference, a slice, a union, a char, a fn, or a struct the module does not declare.
 */
function typeOf(kind: Kind, declared: ReadonlySet<string>): string | undefined {
  if (typeof kind === "string") return scalarType(kind);
  if (isArrayKind(kind)) {
    // A slice is a view of part of an array, which a plain object or array does not hold.
    if (kind.slice === true) return undefined;

    const element = typeOf(kind.element, declared);
    return element === undefined ? undefined : `${element}[]`;
  }
  if (isStructKind(kind)) return declared.has(kind.struct.name) ? kind.struct.name : undefined;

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

/** The interface of one struct, with a line for each field that TypeScript code can read. */
function interfaceOf(module: string, struct: StructType, declared: ReadonlySet<string>): Result<string, InterpretTuffError> {
  const visible = struct.fields.filter((field: FieldDecl) => field.hidden !== true);
  return allResults(visible, (field) => {
    const type = typeOf(kindOfType(field.type), declared);
    return type === undefined ? err(unsupported(module, struct.name, field.name)) : ok(`  ${field.name}: ${type};`);
  }).map((lines) => (lines.length === 0 ? `export interface ${struct.name} {}` : `export interface ${struct.name} {\n${lines.join("\n")}\n}`));
}

/** The structs that a module declares with out struct, once each by name. An out type alias is not a struct, so it is not declared. */
function structsOf(declared: ModuleTypes): readonly StructType[] {
  const structs = new Map<string, StructType>();
  for (const type of declared.types.values()) {
    if (type.kind === TypeKind.Struct) structs.set(type.name, type);
  }

  return [...structs.values()];
}

/** The TypeScript file of one module, which declares each of its structs. */
function fileOf(module: string, declared: ModuleTypes): Result<string, InterpretTuffError> {
  // An extern type is a host's struct, which has no fields to declare.
  const structs = structsOf(declared).filter((struct) => struct.opaque !== true);
  const generic = structs.find((struct) => struct.params.length > 0);
  if (generic !== undefined) {
    return err(
      interpretError(
        InterpretTuffReason.TypeDeclaration,
        FILES.interpretTuff,
        echoInput(module),
        `the struct "${generic.name}" in the module "${module}" has type parameters, which a TypeScript declaration does not take yet`,
        "a declaration is written for each struct that has no type parameters, since TypeScript code names a struct by its interface.",
        `remove the type parameters of "${generic.name}", or stop declaring it with out struct in the module "${module}".`,
      ),
    );
  }

  const declaredNames: ReadonlySet<string> = new Set(structs.map((struct) => struct.name));
  const header = `// Generated by tuffc from the Tuff module "${module}" with --types. Change the Tuff struct and run tuffc again, rather than this file.`;
  return allResults(structs, (struct) => interfaceOf(module, struct, declaredNames)).map((interfaces) => [header, ...interfaces].join("\n\n") + "\n");
}

/** The TypeScript file of each module that declares a struct, by the module's name. */
function filesOf(exported: ReadonlyMap<string, ModuleTypes>): Result<Readonly<Record<string, string>>, InterpretTuffError> {
  const modules = [...exported].filter(([, declared]) => structsOf(declared).length > 0);
  return allResults(modules, ([module, declared]) => fileOf(module, declared).map((text): [string, string] => [module, text])).map((pairs) => Object.fromEntries(pairs));
}

/**
 * The TypeScript file of each module that the entry reaches and that declares a struct, by the module's name. Each file declares
 * the structs of its module as interfaces, which name the fields of a struct value as the compiled program holds it. natives holds
 * the text of the native libraries, which the program may import types from. No program is run.
 */
export function emitTuffTypes(entry: string, modules: Readonly<Record<string, string>>, natives: Natives = {}): Result<Readonly<Record<string, string>>, InterpretTuffError> {
  return linkSourceModules(entry, modules).andThen((source) => {
    const imports: NativeImport[] = [];
    const types: TypeTable = new Map();
    const exported = new Map<string, ModuleTypes>();
    return frontEnd(source, [], imports, types, importedTypes(natives, interfacesOf), exported).match<Result<Readonly<Record<string, string>>, InterpretTuffError>>(
      () => filesOf(exported),
      (error) => restated<Readonly<Record<string, string>>>(entry, err(error)),
    );
  });
}
