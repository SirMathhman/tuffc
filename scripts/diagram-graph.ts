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

/** Whether the declaration brings in types and no code. */
function isTypeOnly(node: ts.ImportDeclaration | ts.ExportDeclaration): boolean {
  if (ts.isExportDeclaration(node)) {
    const named = node.exportClause !== undefined && ts.isNamedExports(node.exportClause) ? node.exportClause.elements : undefined;

    return node.isTypeOnly || (named !== undefined && named.length > 0 && named.every((element) => element.isTypeOnly));
  }

  const clause = node.importClause;
  if (clause === undefined) return false;

  const bindings = clause.name === undefined ? clause.namedBindings : undefined;
  const named = bindings !== undefined && ts.isNamedImports(bindings) ? bindings.elements : undefined;

  return clause.isTypeOnly || (named !== undefined && named.length > 0 && named.every((element) => element.isTypeOnly));
}

/** The modules the file imports only types from. */
async function typeImportsOf(root: string, file: string): Promise<readonly string[]> {
  const source = ts.createSourceFile(file, await Bun.file(join(root, file)).text(), ts.ScriptTarget.Latest);
  const types = new Set<string>();
  const code = new Set<string>();
  const add = (found: Set<string>, specifier: ts.Node | undefined): void => {
    if (specifier !== undefined && ts.isStringLiteral(specifier) && specifier.text.startsWith(".")) {
      found.add(posix.join(posix.dirname(file), specifier.text));
    }
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) add(isTypeOnly(node) ? types : code, node.moduleSpecifier);
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) add(types, node.argument.literal);
    else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) add(code, node.arguments[0]);

    ts.forEachChild(node, visit);
  };
  visit(source);

  return [...types].filter((imported) => !code.has(imported)).sort();
}

/** For each module of the graph, the modules it imports only types from. */
export async function readTypeImports(graph: Graph, root = "."): Promise<Graph> {
  const entries = [...graph.keys()].map(async (file): Promise<readonly [string, readonly string[]]> => [file, await typeImportsOf(root, file)]);

  return new Map(await Promise.all(entries));
}

/** The graph of index.ts and the folders of the project in the root directory. Module paths are relative to it. */
export async function readGraph(root = ".", folders: Readonly<readonly string[]> = ["src"]): Promise<Graph> {
  const scans = folders.map((folder) => Array.fromAsync(new Bun.Glob(`${folder}/**/*.ts`).scan({ cwd: root })));
  const found = (await Promise.all(scans)).flat();
  const files = ["index.ts", ...found.map((file) => file.replaceAll("\\", "/"))].sort();

  const entries = files.map(async (file): Promise<readonly [string, readonly string[]]> => [file, await importsOf(root, file)]);

  return new Map(await Promise.all(entries));
}

function unresolved(kind: string, file: string, imported: string): string {
  return `diagram: unresolved ${kind} in ${file}: "${imported}" is not one of the .ts files read. Import an existing file, with its .ts extension.`;
}

/** Why the type imports do not belong to the graph, or undefined when they do. */
export function typeProblem(graph: Graph, types: Graph): string | undefined {
  for (const [file, imports] of types) {
    const missing = imports.find((imported) => !graph.has(imported));
    if (missing !== undefined) return unresolved("type import", file, missing);
  }

  return undefined;
}

/** The first import of a module that is not in the graph, as a message. */
export function unresolvedProblem(graph: Graph): string | undefined {
  for (const [file, imports] of graph) {
    const missing = imports.find((imported) => !graph.has(imported));
    if (missing !== undefined) return unresolved("import", file, missing);
  }

  return undefined;
}

/** Why the graph cannot be drawn, or undefined when it can. */
export function problem(graph: Graph, rows: ReadonlyMap<string, number>): string | undefined {
  const missing = unresolvedProblem(graph);
  if (missing !== undefined) return missing;

  const stuck = [...graph.keys()].filter((file) => !rows.has(file));
  if (stuck.length > 0) {
    return `diagram: import cycle among ${stuck.join(", ")}: modules that import each other cannot be put in rows. Run "bun run lint:circular" and break the cycle.`;
  }

  return undefined;
}
