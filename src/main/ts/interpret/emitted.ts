// The runtime of a compiled file, which emit-modules.ts writes. The file holds the compiled function, and calls here to build
// the helpers that the function takes, so it is not standalone.
import { FILES, InterpretTuffReason, echoInput, interpretError, thrownText, type InterpretTuffError } from "../core/diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../core/diagnostics/result.ts";
import { compile, type Body } from "../compile/compile.ts";
import { frontEnd } from "./front-end.ts";
import { runProgram, uncompiled } from "./run-program.ts";
import { loadNatives } from "./native-libraries.ts";
import type { NativeImport } from "../core/syntax/parse-base.ts";

/** The text of each native library, by its name: its TypeScript, or in a compiled file its script. */
export type Natives = Readonly<Record<string, string>>;

/** Names the compiled code that a file holds. The body picks its helpers by index, so it runs only with the code they were built for. */
export function fingerprint(code: string): string {
  return Bun.hash(code).toString();
}

/** Runs body, the compiled JavaScript of source that compiled names, whose extern fns call the functions of the natives. */
export function runEmitted(source: string, natives: Natives, body: Body, compiled: string): Result<number, InterpretTuffError> {
  const imports: NativeImport[] = [];
  const tree = frontEnd(source, [], imports);
  if (!tree.ok) return tree;

  const hosts = loadNatives(imports, natives, (_, script) => ok(script));
  if (!hosts.ok) return hosts;

  try {
    const program = compile(source, tree.value, hosts.value);
    if (program === undefined) return err(uncompiled(source));
    if (fingerprint(program.code) !== compiled) return err(stale(source));

    return runProgram(source, program, [], [], body);
  } catch (thrown) {
    const why = "the compiled code calls the runtime, and the call did not give a result.";
    const fix = "compile the module again with the runtime that runs it.";
    return err(interpretError(InterpretTuffReason.BackendMismatch, FILES.interpretTuff, echoInput(source), `the compiled code threw: ${thrownText(thrown)}`, why, fix));
  }
}

/** The error for a compiled file whose code is not what this runtime compiles from its source. */
function stale(source: string): InterpretTuffError {
  const why = "the compiled code picks its helpers by position, and this runtime builds them for other code.";
  return interpretError(InterpretTuffReason.BackendMismatch, FILES.emitted, echoInput(source), "the compiled file does not match its runtime", why, "run tuffc again to compile the module.");
}

/** Runs a compiled file as a program: it prints the number, or the error and a failing exit code. */
export function runEmittedMain(source: string, natives: Natives, body: Body, compiled: string): void {
  const result = runEmitted(source, natives, body, compiled);
  if (result.ok) {
    console.log(result.value);
    return;
  }

  console.error(result.error.message);
  process.exitCode = 1;
}
