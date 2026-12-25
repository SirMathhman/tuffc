// The tuffc command: reads the Tuff modules and native libraries of a project, writes the compiled JavaScript of the entry
// module to out, and runs the module.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";
import { FILES, InterpretTuffReason, echoInput, interpretError, thrownText, type InterpretTuffError } from "../core/diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../core/diagnostics/result.ts";
import { allResults } from "../core/diagnostics/result-loops.ts";
import { emitTuffModules } from "../interpret/emit-modules.ts";
import { emitTuffTypes } from "../interpret/exports/emit-types.ts";
import type { Natives } from "../interpret/native-libraries.ts";
import { interpretAndCompileTuffModules } from "../interpret/interpret-tuff.ts";
import { PATH_SEPARATOR } from "../core/syntax/nodes/ast-kinds.ts";
import type { ModuleTypes } from "../core/syntax/base/parse-base.ts";

/** The folders of a project, from its root. */
const TUFF_FOLDER = "src/main/tuff";
const NATIVE_FOLDER = "src/main/ts";
const OUT_FOLDER = "out";
/** The folder, under out, that holds the TypeScript declarations of the structs that --types writes. */
const TYPES_FOLDER = "types";

const TUFF_EXTENSION = ".tuff";
const NATIVE_EXTENSION = ".ts";
const TYPES_EXTENSION = ".ts";
const DEFAULT_ENTRY = "Main";

/** The options that tuffc takes: --bundle writes a bundle, and --types writes the TypeScript declarations of the structs. */
const BUNDLE_OPTION = "--bundle";
const TYPES_OPTION = "--types";

/** The runtime that a compiled file imports. */
const RUNTIME = join(import.meta.dir, "..", "runtime", "run.ts");

/** What the command prints and exits with. */
export interface CommandResult {
  readonly exitCode: number;
  readonly lines: readonly string[];
}

/** Runs action on files, and gives an error in place of what it throws. */
function onFiles<T>(path: string, action: () => T): Result<T, InterpretTuffError> {
  try {
    return ok(action());
  } catch (thrown) {
    const why = "the command reads its modules and writes its output as files, and the file system refused.";
    const fix = `run tuffc from a project root that has a ${TUFF_FOLDER} folder, and check that the path can be read and written.`;
    return err(interpretError(InterpretTuffReason.FileFailure, FILES.cli, echoInput(path), `"${path}" could not be used: ${thrownText(thrown)}`, why, fix));
  }
}

/** The text of each file in folder that ends in extension, by the name that nameOf gives its path from folder. */
function readTexts(folder: string, extension: string, nameOf: (path: string) => string): Result<Natives, InterpretTuffError> {
  return onFiles(folder, () => {
    const found = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile() && entry.name.endsWith(extension));
    return Object.fromEntries(
      found.map((entry) => {
        const path = join(entry.parentPath, entry.name);
        return [nameOf(relative(folder, path).slice(0, -extension.length)), readFileSync(path, "utf8")];
      }),
    );
  });
}

/** The name of the module or library at a path from its folder, such as cli::tuffc for cli/tuffc. */
function pathName(path: string): string {
  return path.split(/[\\/]/).join(PATH_SEPARATOR);
}

/** The specifier that a file in folder imports target by. */
function specifierFrom(folder: string, target: string): string {
  const path = relative(folder, target).replaceAll("\\", "/");
  return isAbsolute(path) || path.startsWith(".") ? path : `./${path}`;
}

/** A file that tuffc writes: its path from root, and its text. */
interface Written {
  readonly path: string;
  readonly text: string;
}

/** The compiled entry module, and the .d.ts file beside it when the entry exports fns. */
interface Compiled extends Written {
  readonly declaration?: Written;
}

/**
 * The compiled JavaScript of the entry module, with the path it is written to from root. exported receives the types that each module
 * the entry reaches declares, from the same pass that compiles it.
 */
function compileEntry(root: string, entry: string, modules: Natives, natives: Natives, exported: Map<string, ModuleTypes>): Result<Compiled, InterpretTuffError> {
  const path = `${OUT_FOLDER}/${entry.split(PATH_SEPARATOR).join("/")}.js`;
  const file = join(root, path);
  const libraries = Object.fromEntries(Object.keys(natives).map((name) => [name, specifierFrom(dirname(file), join(root, NATIVE_FOLDER, `${name.split(PATH_SEPARATOR).join("/")}${NATIVE_EXTENSION}`))]));
  return emitTuffModules(entry, modules, libraries, specifierFrom(dirname(file), RUNTIME), natives, exported).map(({ code, declaration }) => ({
    path,
    text: code,
    declaration: declaration === undefined ? undefined : { path: declarationPath(path), text: declaration },
  }));
}

/** The path, from root, of the TypeScript declarations of the module of this name. */
function typesPath(name: string): string {
  return `${OUT_FOLDER}/${TYPES_FOLDER}/${name.split(PATH_SEPARATOR).join("/")}${TYPES_EXTENSION}`;
}

/** The path of the .d.ts file beside the compiled file at path. */
function declarationPath(path: string): string {
  return `${path.slice(0, -".js".length)}.d.ts`;
}

/** Writes the compiled file, after removing a .d.ts file that an earlier compile left beside it when this one has none. */
function writeCompiled(root: string, program: Compiled): Result<string, InterpretTuffError> {
  const stale = declarationPath(program.path);
  const removed = program.declaration === undefined ? onFiles(stale, () => rmSync(join(root, stale), { force: true })) : ok(undefined);
  return removed.andThen(() => writeText(root, program));
}

/** Writes the text to the path from root, and gives the path back. */
function writeText(root: string, { path, text }: Written): Result<string, InterpretTuffError> {
  return onFiles(path, () => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
    return path;
  });
}

function failed(error: InterpretTuffError, lines: readonly string[] = []): CommandResult {
  return { exitCode: 1, lines: [...lines, error.message] };
}

/**
 * Bundles the compiled file at path with the runtime it imports, into a file that runs without the project. Gives the path of the
 * bundle, which sits beside the compiled file.
 */
async function bundleCompiled(root: string, path: string): Promise<Result<string, InterpretTuffError>> {
  const bundled = `${path.slice(0, -".js".length)}.bundle.js`;
  const why = "a bundle holds the compiled file and every module it imports, so the bundler must read each of them and write the result.";
  const fix = "fix the module or the output path that the bundler reports, and run tuffc again.";
  try {
    const built = await Bun.build({ entrypoints: [join(root, path)], outdir: join(root, dirname(path)), naming: "[name].bundle.[ext]", target: "bun" });
    if (built.success) return ok(bundled);

    return err(interpretError(InterpretTuffReason.FileFailure, FILES.cli, echoInput(path), `the bundle "${bundled}" could not be built: ${built.logs.map((log) => String(log)).join("; ")}`, why, fix));
  } catch (thrown) {
    // The bundler throws on failure in some versions, so a failure is reported the same way either way.
    return err(interpretError(InterpretTuffReason.FileFailure, FILES.cli, echoInput(path), `the bundle "${bundled}" could not be built: ${thrownText(thrown)}`, why, fix));
  }
}

/**
 * Compiles and runs the project at root. args holds the name of the entry module, which is Main when it is absent, and --bundle
 * also writes a bundle of the compiled file that runs without the project, and --types writes a TypeScript declaration of each struct
 * that the modules of the program declare with out struct.
 */
export async function tuffc(root: string, args: readonly string[]): Promise<CommandResult> {
  const unknown = args.find((arg) => arg.startsWith("--") && arg !== BUNDLE_OPTION && arg !== TYPES_OPTION);
  if (unknown !== undefined) {
    const error = interpretError(
      InterpretTuffReason.UnknownOption,
      FILES.cli,
      echoInput(unknown),
      `the option "${echoInput(unknown)}" is not one that tuffc has`,
      "an option the command does not know would be ignored, so the run would not do what was asked.",
      "remove the option, or write --bundle to also write the bundle.",
    );
    return failed(error);
  }

  const names = args.filter((arg) => !arg.startsWith("--"));
  const entry = names[0] ?? DEFAULT_ENTRY;
  const modules = readTexts(join(root, TUFF_FOLDER), TUFF_EXTENSION, pathName);
  return modules.match<CommandResult | Promise<CommandResult>>(
    (found) => compileProject(root, args, entry, found),
    (error) => failed(error),
  );
}

/** Compiles the modules of a project, writes what the options ask for, and runs the program. */
async function compileProject(root: string, args: readonly string[], entry: string, modules: Natives): Promise<CommandResult> {
  // A library is any file under the folder, named by its path. A project may have none.
  const folder = join(root, NATIVE_FOLDER);
  const natives: Result<Natives, InterpretTuffError> = existsSync(folder) ? readTexts(folder, NATIVE_EXTENSION, pathName) : ok({});
  return natives.match<CommandResult | Promise<CommandResult>>(
    (libraries) => writeProject(root, args, entry, modules, libraries),
    (error) => failed(error),
  );
}

/**
 * Compiles the entry, then writes its files: the declarations of the structs, when --types asks, and the compiled file. Every text is
 * made before any file is written, so a failure leaves no file behind from the same run.
 */
async function writeProject(root: string, args: readonly string[], entry: string, modules: Natives, natives: Natives): Promise<CommandResult> {
  const exported = new Map<string, ModuleTypes>();
  const compiled = compileEntry(root, entry, modules, natives, exported);
  const declared: Result<readonly Written[], InterpretTuffError> = args.includes(TYPES_OPTION)
    ? compiled.andThen(() => emitTuffTypes(exported)).map((files) => Object.entries(files).map(([name, text]) => ({ path: typesPath(name), text })))
    : ok([]);
  const written = declared.andThen((typeFiles) =>
    compiled.andThen((program) => {
      const beside = program.declaration === undefined ? [] : [program.declaration];
      return allResults([...typeFiles, ...beside], (file) => writeText(root, file)).andThen((typePaths) => writeCompiled(root, program).map((path) => ({ path, typePaths })));
    }),
  );
  return written.match<CommandResult | Promise<CommandResult>>(
    ({ path, typePaths }) => {
      const lines = [...typePaths, path].map((file) => `wrote ${file}`);
      return args.includes(BUNDLE_OPTION) ? bundleProject(root, path, entry, modules, natives, lines) : finishRun(lines, entry, modules, natives);
    },
    (error) => failed(error),
  );
}

/** Bundles the compiled file written at written, after the lines that say what was written so far. */
async function bundleProject(root: string, written: string, entry: string, modules: Natives, natives: Natives, lines: readonly string[]): Promise<CommandResult> {
  const bundled = await bundleCompiled(root, written);
  return bundled.match<CommandResult>(
    (path) => finishRun([...lines, `wrote ${path}`], entry, modules, natives),
    (error) => failed(error, lines),
  );
}

/** Runs the program in this process, and adds its result to the lines. */
function finishRun(lines: readonly string[], entry: string, modules: Natives, natives: Natives): CommandResult {
  return interpretAndCompileTuffModules(entry, modules, natives).match(
    (value) => ({ exitCode: 0, lines: [...lines, `${value}`] }),
    (error) => failed(error, lines),
  );
}
