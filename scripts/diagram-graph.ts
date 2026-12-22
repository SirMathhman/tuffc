// Reads the module dependency graph of index.ts and src/.
import { join, posix } from "node:path";
import ts from "typescript";

/** Each module and the modules it imports, including type-only imports and re-exports. */
export type Graph = Readonly<ReadonlyMap<string, Readonly<readonly string[]>>>;

/** The project's own modules that the file imports. Package imports are left out. */
async function importsOf(root: string, file: string): Promise<readonly string[]> {
  const source = await Bun.file(join(root, file)).text();
  const paths = ts
    .preProcessFile(source, true, true)
    .importedFiles.map((imported) => imported.fileName)
    .filter((specifier) => specifier.startsWith("."))
    .map((specifier) => posix.join(posix.dirname(file), specifier));

  return [...new Set(paths)].sort();
}

/** The graph of the project in the root directory. Module paths are relative to it. */
export async function readGraph(root = "."): Promise<Graph> {
  const found = await Array.fromAsync(new Bun.Glob("src/**/*.ts").scan({ cwd: root }));
  const files = ["index.ts", ...found.map((file) => file.replaceAll("\\", "/"))].sort();

  const entries = files.map(async (file): Promise<readonly [string, readonly string[]]> => [file, await importsOf(root, file)]);

  return new Map(await Promise.all(entries));
}

/** Why the graph cannot be drawn, or undefined when it can. */
export function problem(graph: Graph, rows: ReadonlyMap<string, number>): string | undefined {
  for (const [file, imports] of graph) {
    const missing = imports.find((imported) => !graph.has(imported));
    if (missing !== undefined) {
      return `diagram: unresolved import in ${file}: "${missing}" is not index.ts or a .ts file under src/. Import an existing file, with its .ts extension.`;
    }
  }

  const stuck = [...graph.keys()].filter((file) => !rows.has(file));
  if (stuck.length > 0) {
    return `diagram: import cycle among ${stuck.join(", ")}: modules that import each other cannot be put in rows. Run "bun run lint:circular" and break the cycle.`;
  }

  return undefined;
}
