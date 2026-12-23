// Compiles a module set to a JavaScript file, and runs the file. The file holds the compiled function, and calls the runtime here
// to build the helpers that the function takes, so it is not standalone.
import { FILES, InterpretTuffReason, echoInput, interpretError, thrownText, type InterpretTuffError } from "../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../diagnostics/result.ts";
import { compile, HELPERS, type Body } from "./compile/compile.ts";
import { frontEnd } from "./front-end.ts";
import { restated, runProgram, uncompiled } from "./interpret-tuff.ts";
import { loadNatives } from "./native-libraries.ts";
import { linkSourceModules } from "./source-modules.ts";
import type { NativeImport } from "./syntax/parse-base.ts";

/** The text of each native library, by its name. */
export type Natives = Readonly<Record<string, string>>;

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

runEmittedMain(source, natives, program);
`;
}

/** The text of the JavaScript file for the module that modules holds under the name entry. No native library is run. */
export function emitTuffModules(entry: string, modules: Natives, natives: Natives, runtime: string): Result<string, InterpretTuffError> {
  const linked = linkSourceModules(entry, modules);
  if (!linked.ok) return linked;

  const source = linked.value;
  const imports: NativeImport[] = [];
  const tree = frontEnd(source, [], imports);
  if (!tree.ok) return restated(entry, tree);

  // Code is emitted without running it, so no host is needed yet.
  const program = compile(source, tree.value, {});
  if (program === undefined) return restated(entry, err(uncompiled(source)));

  const imported = new Set(imports.map((found) => found.library));
  const used = Object.fromEntries(Object.entries(natives).filter(([name]) => imported.has(name)));
  return ok(fileOf(entry, source, used, program.code, runtime));
}

/** Runs body, the compiled JavaScript of source, whose extern fns call the functions of the natives. */
export function runEmitted(source: string, natives: Natives, body: Body): Result<number, InterpretTuffError> {
  const imports: NativeImport[] = [];
  const tree = frontEnd(source, [], imports);
  if (!tree.ok) return tree;

  const hosts = loadNatives(imports, natives);
  if (!hosts.ok) return hosts;

  try {
    const program = compile(source, tree.value, hosts.value);
    return program === undefined ? err(uncompiled(source)) : runProgram(source, program, [], [], body);
  } catch (thrown) {
    const why = "the compiled code calls the runtime, and the call did not give a result.";
    const fix = "compile the module again with the runtime that runs it.";
    return err(interpretError(InterpretTuffReason.BackendMismatch, FILES.interpretTuff, echoInput(source), `the compiled code threw: ${thrownText(thrown)}`, why, fix));
  }
}

/** Runs a compiled file as a program: it prints the number, or the error and a failing exit code. */
export function runEmittedMain(source: string, natives: Natives, body: Body): void {
  const result = runEmitted(source, natives, body);
  if (result.ok) {
    console.log(result.value);
    return;
  }

  console.error(result.error.message);
  process.exitCode = 1;
}
