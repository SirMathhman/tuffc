// Writes the JavaScript file of a module set, which runs on runtime/ alone.
import type { InterpretTuffError } from "../core/diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../core/diagnostics/result.ts";
import { emitProgram } from "../compile/js/emit.ts";
import { hostName } from "../compile/js/items/externs.ts";
import type { TypeTable } from "../core/semantics/state/query.ts";
import type { Expr } from "../core/syntax/base/ast.ts";
import type { ModuleTypes } from "../core/syntax/base/parse-base.ts";
import type { NativeImport } from "../core/syntax/base/parse-base.ts";
import { thrownError } from "../core/syntax/base/nesting.ts";
import { frontEnd } from "./front-end.ts";
import { restated } from "./interpret-tuff.ts";
import { noLibrary, type Natives } from "./native-libraries.ts";
import { interfacesOf } from "./native-transpile.ts";
import { importedTypes } from "./native-types.ts";
import { PATH_SEPARATOR } from "../core/syntax/nodes/ast-kinds.ts";
import { mismatch, refused } from "./run-program.ts";
import { linkSourceModules } from "./source-modules.ts";

/** The JavaScript file of a compiled program, which imports each native function from the file of its library. */
function fileOf(entry: string, body: string, runtime: string, imports: readonly NativeImport[], libraries: Libraries): string {
  const hosts = [...new Map(imports.map((found) => [`${found.library}${PATH_SEPARATOR}${found.name}`, found]))];
  const lines = hosts.map(([key, { name, library }]) => `import { ${name} as ${hostName(key)} } from ${JSON.stringify(libraries[library])};\n`);
  return `// Compiled by tuffc from the Tuff module ${JSON.stringify(entry)}. Run it with Bun.
import { run } from ${JSON.stringify(runtime)};
${lines.join("")}
run(${JSON.stringify(entry)}, ($) => {
${body}
});
`;
}

/** The body of the program of a linked source. */
function bodyOf(source: string, tree: Expr, types: TypeTable): Result<string, InterpretTuffError> {
  try {
    const body = emitProgram(tree, types, true);
    return body.mapErr((error) => refused(source, error));
  } catch (thrown) {
    // The compiler walks the tree by calling itself, so a deep tree can overflow the stack while it is written.
    return err(thrown instanceof RangeError ? thrownError(source, thrown) : mismatch(source, `the compiler threw: ${thrown instanceof Error ? thrown.message : String(thrown)}`));
  }
}

/** The specifier that the compiled file imports each native library by, by the library's name. */
export type Libraries = Readonly<Record<string, string>>;

/**
 * The text of the JavaScript file for the module that modules holds under the name entry. natives holds the text of the native
 * libraries, which is read for the types that the program imports. No native library is run. exported, when given, receives the types
 * that each module the program reaches declares, by the module's name, so the same pass can also declare them.
 */
export function emitTuffModules(entry: string, modules: Readonly<Record<string, string>>, libraries: Libraries, runtime: string, natives: Natives = {}, exported?: Map<string, ModuleTypes>): Result<string, InterpretTuffError> {
  return linkSourceModules(entry, modules).andThen((source) => {
    const imports: NativeImport[] = [];
    const types: TypeTable = new Map();
    const tree = frontEnd(source, [], imports, types, importedTypes(natives, interfacesOf), exported);
    return tree.match<Result<string, InterpretTuffError>>(
      (treeValue) => {
        const missing = imports.find(({ library }) => !Object.hasOwn(libraries, library));
        if (missing !== undefined) return err(noLibrary(missing.library));

        const body = bodyOf(source, treeValue, types);
        return body.match((bodyValue) => ok(fileOf(entry, bodyValue, runtime, imports, libraries)), (error) => restated<string>(entry, err(error)));
      },
      (error) => restated<string>(entry, err(error)),
    );
  });
}
