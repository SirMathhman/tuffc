// The type-checked project, and text edits on it, shared by the Result codemods.
import { relative } from "node:path";
import ts from "typescript";

export interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

export interface Change {
  readonly start: number;
  readonly end: number;
  readonly edits: readonly Edit[];
  readonly imports: readonly string[];
}

export interface Project {
  readonly program: ts.Program;
  readonly checker: ts.TypeChecker;
}

export function loadProject(): Project {
  const config = ts.parseJsonConfigFileContent(ts.readConfigFile("tsconfig.json", ts.sys.readFile).config, ts.sys, ".");
  const program = ts.createProgram(config.fileNames, config.options);

  return { program, checker: program.getTypeChecker() };
}

export function pathOf(file: ts.SourceFile): string {
  return relative(".", file.fileName).replaceAll("\\", "/");
}

export function isResult(project: Project, node: ts.Node): boolean {
  const type = project.checker.getTypeAtLocation(node);

  return (type.isUnion() ? type.types : [type]).every((part) => {
    const symbol = part.getSymbol();
    const where = symbol?.declarations?.[0]?.getSourceFile().fileName ?? "";

    return (symbol?.name === "Ok" || symbol?.name === "Err") && where.endsWith("core/diagnostics/result.ts");
  });
}

export function every(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => every(child, visit));
}

/** The source of a node with some of its parts replaced. */
export function textWith(node: ts.Node, edits: readonly Edit[]): string {
  const file = node.getSourceFile();

  return applied(file.text.slice(node.getStart(), node.end), edits, node.getStart());
}

export function applied(text: string, edits: readonly Edit[], offset = 0): string {
  return [...edits]
    .sort((a, b) => b.start - a.start)
    .reduce((sofar, edit) => sofar.slice(0, edit.start - offset) + edit.text + sofar.slice(edit.end - offset), text);
}
