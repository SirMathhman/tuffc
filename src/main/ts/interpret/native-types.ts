// Gives the parser the types that a program imports from native libraries. An imported interface is one struct with the same
// fields, built once however many modules import it, so every later stage reads it as a struct that the program declares.
import type { InterpretTuffError } from "../core/diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../core/diagnostics/result.ts";
import { TypeKind, type FieldDecl, type StructType } from "../core/syntax/base/ast.ts";
import type { ImportedTypes } from "../core/syntax/base/parse-base.ts";
import type { Natives } from "./native-libraries.ts";

/** An interface of a library, from which its struct is built once the structs that it names are. */
export interface NativeType {
  readonly params: readonly string[];
  /** The other interfaces that its fields name. */
  readonly uses: readonly string[];
  fields(structs: ReadonlyMap<string, StructType>): readonly FieldDecl[];
  /** The error for this interface, when an import cannot give it what it names. */
  refused(part: string): InterpretTuffError;
}

/** The exported interfaces of a library by name, each as a type or as why it cannot be one. */
export type NativeTypes = ReadonlyMap<string, Result<NativeType, InterpretTuffError>>;

/** Reads the exported interfaces of a library. Passed in, so this module does not import the TypeScript compiler. */
export type TypesOf = (library: string, text: string) => Result<NativeTypes, InterpretTuffError>;

/** The types that the libraries give a program. A library is read, not run, and an import of one not given finds none. */
export function importedTypes(natives: Natives, typesOf: TypesOf): ImportedTypes {
  const read = new Map<string, Result<NativeTypes, InterpretTuffError>>();
  const built = new Map<string, StructType>();
  // An imported struct has no position in the program, so it takes a number that no declared struct has.
  let lastId = 0;

  const libraryTypes = (library: string): Result<NativeTypes, InterpretTuffError> => {
    const text = Object.hasOwn(natives, library) ? natives[library] : undefined;
    const types = read.get(library) ?? (text === undefined ? ok(new Map()) : typesOf(library, text));
    read.set(library, types);
    return types;
  };

  return {
    of(library, names) {
      return libraryTypes(library).andThen((types) => {
        const structs = new Map<string, StructType>();
        const open = new Set<string>();
        const build = (name: string, type: NativeType): InterpretTuffError | undefined => {
          if (structs.has(name)) return undefined;
          if (open.has(name)) return type.refused(`it and the interfaces that its fields name hold each other, so no value of them could be built`);

          open.add(name);
          for (const used of type.uses) {
            if (!names.includes(used)) return type.refused(`a field of it names "${used}", so add extern ${used} to the import list`);

            const other = types.get(used);
            const failed = other === undefined ? undefined : other.match((otherValue) => build(used, otherValue), (error) => error);
            if (failed !== undefined) return failed;
          }

          const key = `${library} ${name}`;
          const struct = built.get(key) ?? { kind: TypeKind.Struct, name, id: --lastId, params: type.params, args: [], fields: type.fields(structs) };
          built.set(key, struct);
          structs.set(name, struct);
          return undefined;
        };

        for (const name of names) {
          const type = types.get(name);
          const failed = type === undefined ? undefined : type.match((typeValue) => build(name, typeValue), (error) => error);
          if (failed !== undefined) return err(failed);
        }

        return ok(structs);
      });
    },
  };
}
