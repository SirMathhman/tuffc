// What a piece of code does with one Result, such as tree.value, and whether a callback could hold that code.
import ts from "typescript";
import { every, isResult, type Edit, type Project } from "./project.ts";

/** The reads of target.name inside the nodes. */
export function readsOf(nodes: readonly ts.Node[], target: string, name: string): readonly ts.PropertyAccessExpression[] {
  const found: ts.PropertyAccessExpression[] = [];
  for (const node of nodes) {
    every(node, (child) => {
      if (ts.isPropertyAccessExpression(child) && child.name.text === name && child.expression.getText() === target) found.push(child);
    });
  }

  return found;
}

/** Whether the nodes use target other than as target.value or target.error. */
export function usedWhole(nodes: readonly ts.Node[], target: string): boolean {
  let whole = false;
  for (const node of nodes) {
    every(node, (child) => {
      if (!ts.isExpression(child) || child.getText() !== target) return;

      const parent = child.parent;
      whole ||= !(ts.isPropertyAccessExpression(parent) && parent.expression === child && ["value", "error"].includes(parent.name.text));
    });
  }

  return whole;
}

/** Whether the nodes declare the name a target starts with, so a read of that text may be of another value. */
export function redeclares(nodes: readonly ts.Node[], target: string): boolean {
  const [name = ""] = target.split(/\W/);
  let found = false;
  for (const node of nodes) {
    every(node, (child) => {
      found ||= (ts.isVariableDeclaration(child) || ts.isParameter(child) || ts.isBindingElement(child)) && ts.isIdentifier(child.name) && child.name.text === name;
    });
  }

  return found;
}

export function replaceReads(reads: readonly ts.Node[], text: string): readonly Edit[] {
  return reads.map((read) => {
    const short = ts.isShorthandPropertyAssignment(read.parent);

    return { start: read.getStart(), end: read.end, text: short ? `${read.getText()}: ${text}` : text };
  });
}

/** A name for a callback's parameter that no name in the nodes has. */
export function freshName(nodes: readonly ts.Node[], wanted: readonly string[]): string {
  const taken = new Set<string>();
  for (const node of nodes) {
    every(node, (child) => {
      if (ts.isIdentifier(child) && !(ts.isPropertyAccessExpression(child.parent) && child.parent.name === child)) taken.add(child.text);
    });
  }

  return wanted.find((name) => !taken.has(name)) ?? `${wanted[0]}Of`;
}

/** Whether moving a statement into a callback would change where it goes: a jump, a wait, or, unless kept, a return. */
export function leaves(node: ts.Node, returns: boolean): boolean {
  if (ts.isFunctionLike(node)) return false;
  if (ts.isBreakOrContinueStatement(node) || ts.isAwaitExpression(node) || ts.isYieldExpression(node)) return true;
  if (returns && ts.isReturnStatement(node)) return true;

  return ts.forEachChild(node, (child) => leaves(child, returns) || undefined) ?? false;
}

export function alwaysReturns(statement: ts.Statement | undefined): boolean {
  if (statement === undefined) return false;
  if (ts.isReturnStatement(statement)) return true;
  if (ts.isBlock(statement)) return alwaysReturns(statement.statements.at(-1));
  if (ts.isIfStatement(statement)) return alwaysReturns(statement.thenStatement) && alwaysReturns(statement.elseStatement);

  return false;
}

/** Whether every return of the statements, outside nested functions, gives a Result. */
export function returnsResults(project: Project, node: ts.Node): boolean {
  if (ts.isFunctionLike(node)) return true;
  if (ts.isReturnStatement(node)) return node.expression !== undefined && isResult(project, node.expression);

  return ts.forEachChild(node, (child) => !returnsResults(project, child) || undefined) === undefined;
}

/** The text with each line after the first moved right, leaving the inside of a template literal alone. */
export function indented(text: string): string {
  let inside = false;

  return text
    .split("\n")
    .map((line, index) => {
      const moved = index === 0 || inside || line.trim() === "" ? line : `  ${line}`;
      if ((line.match(/(?<!\\)`/g)?.length ?? 0) % 2 === 1) inside = !inside;

      return moved;
    })
    .join("\n");
}
