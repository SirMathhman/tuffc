// In a test, a Result that is read or compared is read as a plain object, through outcomeOf.
import { dirname, relative, resolve } from "node:path";
import ts from "typescript";
import { isResult, pathOf, textWith, type Change, type Project } from "./project.ts";

function outcomeImport(file: ts.SourceFile): string {
  const path = relative(dirname(file.fileName), resolve("src/test/ts/outcome.ts")).replaceAll("\\", "/");

  return `import { outcomeOf } from "${path.startsWith(".") ? path : `./${path}`}";`;
}

function wrap(node: ts.Expression): Change {
  return { start: node.getStart(), end: node.end, edits: [{ start: node.getStart(), end: node.end, text: `outcomeOf(${node.getText()})` }], imports: [outcomeImport(node.getSourceFile())] };
}

/** ok(x) or err(x) as the plain object a test compares with. */
function plain(node: ts.Node): Change | undefined {
  if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression) || !["ok", "err"].includes(node.expression.text)) return undefined;

  const [argument] = node.arguments;
  const call = node.parent;
  if (argument === undefined || !ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression)) return undefined;
  if (!["toEqual", "toStrictEqual", "toMatchObject"].includes(call.expression.name.text)) return undefined;

  const good = node.expression.text === "ok";
  const text = `{ ok: ${good}, ${good ? "value" : "error"}: ${textWith(argument, [])} }`;

  return { start: node.getStart(), end: node.end, edits: [{ start: node.getStart(), end: node.end, text }], imports: [] };
}

/** Whether a name is declared by a const whose value is wrapped, so the name is a plain object already. */
function wrappedAtDeclaration(project: Project, name: ts.Expression): boolean {
  const declared = ts.isIdentifier(name) ? project.checker.getSymbolAtLocation(name)?.valueDeclaration : undefined;

  return declared !== undefined && ts.isVariableDeclaration(declared) && declared.type === undefined && declared.initializer !== undefined;
}

function read(project: Project, node: ts.Node): ts.Expression | undefined {
  if (ts.isCallExpression(node) && node.expression.getText() === "expect") {
    const [argument] = node.arguments;

    return argument !== undefined && isResult(project, argument) && !wrappedAtDeclaration(project, argument) ? argument : undefined;
  }

  if (ts.isVariableDeclaration(node) && node.initializer !== undefined && node.type === undefined && isResult(project, node.initializer)) return node.initializer;

  const member = ts.isPropertyAccessExpression(node) && ["ok", "value", "error"].includes(node.name.text) ? node.expression : undefined;

  return member !== undefined && ts.isCallExpression(member) && isResult(project, member) ? member : undefined;
}

export function testChanges(project: Project, node: ts.Node): readonly Change[] {
  if (!pathOf(node.getSourceFile()).startsWith("src/test/") || pathOf(node.getSourceFile()).endsWith("/result.test.ts")) return [];

  const changed = plain(node);
  if (changed !== undefined) return [changed];

  const found = read(project, node);

  return found === undefined || found.getText().startsWith("outcomeOf(") ? [] : [wrap(found)];
}
