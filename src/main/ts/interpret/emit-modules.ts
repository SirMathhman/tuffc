// Writes the JavaScript file of a module set, which runs on runtime/ alone.
import type { InterpretTuffError } from "../core/diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../core/diagnostics/result.ts";
import { emitProgram } from "../compile/js/emit.ts";
import type { TypeTable } from "../core/semantics/state/query.ts";
import type { Expr } from "../core/syntax/base/ast.ts";
import type { NativeImport } from "../core/syntax/base/parse-base.ts";
import { thrownError } from "../core/syntax/base/nesting.ts";
import { frontEnd } from "./front-end.ts";
import { restated } from "./interpret-tuff.ts";
import type { Natives } from "./native-libraries.ts";
import { transpileNative } from "./native-transpile.ts";
import { mismatch, refused } from "./run-program.ts";
import { linkSourceModules } from "./source-modules.ts";

/** The JavaScript file of a compiled program. */
function fileOf(entry: string, body: string, runtime: string, imports: readonly NativeImport[], scripts: Natives): string {
  const natives = imports.length === 0 ? "" : `, ${JSON.stringify(imports.map(({ name, library }) => ({ name, library })))}, ${JSON.stringify(scripts)}`;
  return `// Compiled by tuffc from the Tuff module ${JSON.stringify(entry)}. Run it with Bun.
import { run } from ${JSON.stringify(runtime)};

run(${JSON.stringify(entry)}, ($) => {
${body}
}${natives});
`;
}

/** The body of the program of a linked source. */
function bodyOf(source: string, tree: Expr, types: TypeTable): Result<string, InterpretTuffError> {
  try {
    const body = emitProgram(tree, types);
    return body.ok ? body : err(refused(source, body.error));
  } catch (thrown) {
    // The compiler walks the tree by calling itself, so a deep tree can overflow the stack while it is written.
    return err(thrown instanceof RangeError ? thrownError(source, thrown) : mismatch(source, `the compiler threw: ${thrown instanceof Error ? thrown.message : String(thrown)}`));
  }
}

/** The text of the JavaScript file for the module that modules holds under the name entry. No native library is run. */
export function emitTuffModules(entry: string, modules: Natives, natives: Natives, runtime: string): Result<string, InterpretTuffError> {
  const linked = linkSourceModules(entry, modules);
  if (!linked.ok) return linked;

  const source = linked.value;
  const imports: NativeImport[] = [];
  const types: TypeTable = new Map();
  const tree = frontEnd(source, [], imports, types);
  if (!tree.ok) return restated(entry, tree);

  const imported = new Set(imports.map((found) => found.library));
  const scripts: [string, string][] = [];
  for (const [name, text] of Object.entries(natives).filter(([name]) => imported.has(name))) {
    const script = transpileNative(name, text);
    if (!script.ok) return script;

    scripts.push([name, script.value]);
  }

  const body = bodyOf(source, tree.value, types);
  return body.ok ? ok(fileOf(entry, body.value, runtime, imports, Object.fromEntries(scripts))) : restated(entry, body);
}
