// Reads the module dependency graph of index.ts and src/.
import { posix } from "node:path";
import ts from "typescript";

/** Each module and the modules it imports, including type-only imports and re-exports. */
// eslint-disable-next-line functional/type-declaration-immutability -- a ReadonlyMap of readonly lists, which the rule rates below Immutable
export type Graph = ReadonlyMap<string, readonly string[]>;

/** The project's own modules that the file imports. Package imports are left out. */
async function importsOf(file: string): Promise<readonly string[]> {
  const source = await Bun.file(file).text();
  const paths = ts
    .preProcessFile(source, true, true)
    .importedFiles.map((imported) => imported.fileName)
    .filter((specifier) => specifier.startsWith("."))
    .map((specifier) => posix.join(posix.dirname(file), specifier));

  return [...new Set(paths)].sort();
}

export async function readGraph(): Promise<Graph> {
  const found = await Array.fromAsync(new Bun.Glob("src/**/*.ts").scan());
  const files = ["index.ts", ...found.map((file) => file.replaceAll("\\", "/"))].sort();

  const entries = files.map(async (file): Promise<readonly [string, readonly string[]]> => [file, await importsOf(file)]);

  return new Map(await Promise.all(entries));
}
