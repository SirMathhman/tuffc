// Writes the JavaScript file of a module set. A program the standalone compiler writes runs on runtime/ alone. Any other runs
// on the runtime in emitted.ts, which checks and compiles its source again.
import type { InterpretTuffError } from "../core/diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../core/diagnostics/result.ts";
import { compile, HELPERS } from "../compile/compile.ts";
import { emitProgram } from "../compile/js/emit.ts";
import type { TypeTable } from "../core/semantics/query.ts";
import type { NativeImport } from "../core/syntax/parse-base.ts";
import { fingerprint, type Natives } from "./emitted.ts";
import { frontEnd } from "./front-end.ts";
import { restated } from "./interpret-tuff.ts";
import { transpileNative } from "./native-transpile.ts";
import { uncompiled } from "./run-program.ts";
import { linkSourceModules } from "./source-modules.ts";

/** The JavaScript file of a linked program, whose runtime is imported from the specifier. */
function fileOf(entry: string, source: string, natives: Natives, code: string, runtime: string): string {
  return `// Compiled by tuffc from the Tuff module ${JSON.stringify(entry)}. Run it with Bun.
// It is not standalone: it imports the Tuffc runtime, which builds the helpers that program() takes.
import { runEmittedMain } from ${JSON.stringify(runtime)};

const source = ${JSON.stringify(source)};
const natives = ${JSON.stringify(natives)};

function program(${HELPERS.join(", ")}) {
${code}
}

runEmittedMain(source, natives, program, ${JSON.stringify(fingerprint(code))});
`;
}

/** The specifiers by which a compiled file imports each runtime. */
export interface Runtimes {
  readonly standalone: string;
  readonly emitted: string;
}

/** The JavaScript file of a program that the standalone compiler wrote. */
function standaloneFileOf(entry: string, body: string, runtime: string, imports: readonly NativeImport[], scripts: Natives): string {
  const natives = imports.length === 0 ? "" : `, ${JSON.stringify(imports.map(({ name, library }) => ({ name, library })))}, ${JSON.stringify(scripts)}`;
  return `// Compiled by tuffc from the Tuff module ${JSON.stringify(entry)}. Run it with Bun.
import { run } from ${JSON.stringify(runtime)};

run(${JSON.stringify(entry)}, ($) => {
${body}
}${natives});
`;
}

/** The text of the JavaScript file for the module that modules holds under the name entry. No native library is run. */
export function emitTuffModules(entry: string, modules: Natives, natives: Natives, runtimes: Runtimes): Result<string, InterpretTuffError> {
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

  const body = emitProgram(tree.value, types);
  if (body !== undefined) return ok(standaloneFileOf(entry, body, runtimes.standalone, imports, Object.fromEntries(scripts)));

  // Code is emitted without running it, so no host is needed yet.
  const program = compile(source, tree.value, {});
  if (program === undefined) return restated(entry, err(uncompiled(source)));

  return ok(fileOf(entry, source, Object.fromEntries(scripts), program.code, runtimes.emitted));
}
