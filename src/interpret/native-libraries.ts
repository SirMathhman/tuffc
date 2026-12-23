// Runs the native libraries that source modules import. A library is TypeScript given by the caller: it is turned into a
// CommonJS module and run in this process, and its module.exports is the object its host functions are taken from. There is no
// sandbox, so a caller must give only code it trusts as much as its own.
import ts from "typescript";
import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError } from "../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../diagnostics/result.ts";
import type { NativeImport } from "./native-imports.ts";
import type { HostFns } from "./semantics/scope.ts";
import { PATH_SEPARATOR } from "./syntax/ast-kinds.ts";

/** The object a CommonJS module puts what it exports on. */
interface CommonJsModule {
  exports: unknown;
}

function failure(library: string, cause: string, why: string, fix: string): InterpretTuffError {
  return interpretError(InterpretTuffReason.HostFailure, FILES.host, echoInput(library), cause, why, fix);
}

/** The module.exports that running the TypeScript of a library leaves. */
function run(library: string, source: string): Result<unknown, InterpretTuffError> {
  const why = "a native library is TypeScript that is run as a CommonJS module before the program, and this one could not be.";
  const fix = `correct the TypeScript given for "${echoInput(library)}", which must not import other modules or use top-level await.`;
  const transpiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }, reportDiagnostics: true });
  const problem = transpiled.diagnostics?.[0];
  if (problem !== undefined) {
    return err(failure(library, `the native library "${echoInput(library)}" does not parse: ${ts.flattenDiagnosticMessageText(problem.messageText, " ")}`, why, fix));
  }

  try {
    const module: CommonJsModule = { exports: {} };
    new Function("module", "exports", transpiled.outputText)(module, module.exports);
    return ok(module.exports);
  } catch (thrown) {
    const text = echoInput(String(thrown instanceof Error ? thrown.message : thrown));
    return err(failure(library, `the native library "${echoInput(library)}" threw: ${text}`, why, fix));
  }
}

/** A host function, as the run calls it. */
type HostFn = HostFns[string];

function isHostFn(value: unknown): value is HostFn {
  return typeof value === "function";
}

/** The function that a library exports under a name, or undefined when it has none. */
function exported(exports: unknown, name: string): unknown {
  if ((typeof exports !== "object" && typeof exports !== "function") || exports === null || !Object.hasOwn(exports, name)) return undefined;

  return Reflect.get(exports, name);
}

/** The host functions of the imports, each under its library's path, such as nativeLib::get. Each library is run once. */
export function loadNatives(imports: readonly NativeImport[], natives: Readonly<Record<string, string>>): Result<HostFns, InterpretTuffError> {
  const loaded = new Map<string, unknown>();
  const hosts: [string, HostFn][] = [];
  for (const { name, library } of imports) {
    const source = Object.hasOwn(natives, library) ? natives[library] : undefined;
    if (source === undefined) {
      return err(failure(library, `no native library is named "${echoInput(library)}"`, "an import takes its functions from a library that the caller gives, and none has this name.", `give the TypeScript of "${echoInput(library)}" in the third argument of interpretAndCompileTuffModules.`));
    }

    if (!loaded.has(library)) {
      const ran = run(library, source);
      if (!ran.ok) return ran;

      loaded.set(library, ran.value);
    }

    const fn = exported(loaded.get(library), name);
    if (!isHostFn(fn)) {
      return err(failure(library, `the native library "${echoInput(library)}" exports no function named "${echoInput(name)}"`, "each imported name must be a function of the library's exports.", `export it, such as export function ${name}() { return 0; }.`));
    }

    hosts.push([`${library}${PATH_SEPARATOR}${name}`, fn]);
  }

  return ok(Object.fromEntries(hosts));
}
