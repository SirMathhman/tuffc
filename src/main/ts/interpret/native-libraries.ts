// Runs the native libraries that source modules import. A library is TypeScript given by the caller: it is turned into a
// CommonJS script and run in this process, and its module.exports is the object its host functions are taken from. There is no
// sandbox, so a caller must give only code it trusts as much as its own.
import { FILES, InterpretTuffReason, echoInput, interpretError, thrownText, type InterpretTuffError } from "../core/diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../core/diagnostics/result.ts";
import type { HostFns } from "../core/semantics/state/scope.ts";
import { PATH_SEPARATOR } from "../core/syntax/nodes/ast-kinds.ts";
import type { NativeImport } from "../core/syntax/base/parse-base.ts";
import { whenResult } from "../core/diagnostics/result-loops.ts";

/** The object a CommonJS module puts what it exports on. */
interface CommonJsModule {
  exports: unknown;
}

export const nativeWhy = "a native library is TypeScript that is run as a CommonJS module before the program, and this one could not be.";

export function nativeFix(library: string): string {
  return `correct the TypeScript given for "${echoInput(library)}", which must not import other modules or use top-level await.`;
}

/** The TypeScript of each native library, by the library's name. */
export type Natives = Readonly<Record<string, string>>;

/** The CommonJS script of a library's text. */
export type ScriptOf = (library: string, text: string) => Result<string, InterpretTuffError>;

export function failure(library: string, cause: string, why: string, fix: string): InterpretTuffError {
  return interpretError(InterpretTuffReason.HostFailure, FILES.host, echoInput(library), cause, why, fix);
}

/** The failure of an import from a library that the caller does not give. */
export function noLibrary(library: string): InterpretTuffError {
  return failure(library, `no native library is named "${echoInput(library)}"`, "an import takes its functions from a library that the caller gives, and none has this name.", `give the TypeScript of "${echoInput(library)}" in the third argument of interpretAndCompileTuffModules, or as a file of the project.`);
}

/** The module.exports that running the script of a library leaves. */
function run(library: string, script: string): Result<unknown, InterpretTuffError> {
  try {
    const module: CommonJsModule = { exports: {} };
    new Function("module", "exports", script)(module, module.exports);
    return ok(module.exports);
  } catch (thrown) {
    return err(failure(library, `the native library "${echoInput(library)}" threw: ${thrownText(thrown)}`, nativeWhy, nativeFix(library)));
  }
}

/** A host function, as the run calls it. */
type HostFn = HostFns[string];

function isHostFn(value: unknown): value is HostFn {
  return typeof value === "function";
}

/**
 * The function that a library exports under a name, called with the library's module.exports as this, or undefined when it has
 * none. Reading the exports runs the library's code, which may throw.
 */
function exported(exports: unknown, name: string): HostFn | undefined {
  if ((typeof exports !== "object" && typeof exports !== "function") || exports === null || !Object.hasOwn(exports, name)) return undefined;

  const fn: unknown = Reflect.get(exports, name);
  return isHostFn(fn) ? (...args: readonly unknown[]): unknown => Reflect.apply(fn, exports, args) : undefined;
}

/** The function of a library as a host, or the failure when the library has none or throws while it is read. */
function hostOf(library: string, exports: unknown, name: string): Result<HostFn, InterpretTuffError> {
  const fix = `export it, such as export function ${name}() { return 0; }.`;
  try {
    const fn = exported(exports, name);
    if (fn === undefined) {
      return err(failure(library, `the native library "${echoInput(library)}" exports no function named "${echoInput(name)}"`, "each imported name must be a function of the library's exports.", fix));
    }

    return ok(fn);
  } catch (thrown) {
    return err(failure(library, `reading "${echoInput(name)}" of the native library "${echoInput(library)}" threw: ${thrownText(thrown)}`, "an export is read before the program runs, and reading this one ran code that threw.", fix));
  }
}

/** The host functions of the imports, each under its library's path, such as nativeLib::get. Each library is run once. */
export function loadNatives(imports: readonly NativeImport[], natives: Natives, scriptOf: ScriptOf): Result<HostFns, InterpretTuffError> {
  const loaded = new Map<string, unknown>();
  const hosts: [string, HostFn][] = [];
  for (const { name, library } of imports) {
    const source = Object.hasOwn(natives, library) ? natives[library] : undefined;
    if (source === undefined) {
      return err(noLibrary(library));
    }

    const checked = whenResult(!loaded.has(library), () => {
      return scriptOf(library, source).andThen((script) => run(library, script).andThen((ran) => {
        loaded.set(library, ran);
        return ok(undefined);
      }));
    });
    if (!checked.ok) return checked;

    const fn = hostOf(library, loaded.get(library), name);
    if (!fn.ok) return fn;

    hosts.push([`${library}${PATH_SEPARATOR}${name}`, fn.value]);
  }

  return ok(Object.fromEntries(hosts));
}
