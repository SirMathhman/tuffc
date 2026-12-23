// Turns the TypeScript of a native library into the CommonJS script that runs it. Only this module imports the transpiler.
import ts from "typescript";
import { echoInput, type InterpretTuffError } from "../core/diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../core/diagnostics/result.ts";
import { failure, nativeFix, nativeWhy } from "./native-libraries.ts";

export function transpileNative(library: string, source: string): Result<string, InterpretTuffError> {
  const transpiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }, reportDiagnostics: true });
  const problem = transpiled.diagnostics?.[0];
  if (problem === undefined) return ok(transpiled.outputText);

  return err(failure(library, `the native library "${echoInput(library)}" does not parse: ${ts.flattenDiagnosticMessageText(problem.messageText, " ")}`, nativeWhy, nativeFix(library)));
}
