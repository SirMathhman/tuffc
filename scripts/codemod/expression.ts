// A ternary on .ok, an if that only has effects, and a lone boolean read, each as a method call.
import ts from "typescript";
import { isResult, textWith, type Change, type Project } from "./project.ts";
import { freshName, indented, leaves, readsOf, redeclares, replaceReads } from "./reads.ts";

interface Test {
  readonly target: string;
  readonly negated: boolean;
}

function testOf(project: Project, test: ts.Expression): Test | undefined {
  const negated = ts.isPrefixUnaryExpression(test) && test.operator === ts.SyntaxKind.ExclamationToken;
  const read = ts.isPrefixUnaryExpression(test) && negated ? test.operand : test;
  if (!ts.isPropertyAccessExpression(read) || read.name.text !== "ok" || !isResult(project, read.expression)) return undefined;

  return { target: read.expression.getText(), negated };
}

interface Callback {
  readonly name: string;
  readonly body: string;
}

function callback(node: ts.Node, target: string, side: string): Callback {
  const reads = readsOf([node], target, side);
  const plain = /^\w+$/.test(target) ? target : side;
  const name = reads.length === 0 ? "" : side === "error" ? freshName([node], ["error", "failure"]) : freshName([node], [`${plain}Value`, "value"]);
  const text = textWith(node, replaceReads(reads, name));

  return { name, body: text.startsWith("{") && !ts.isBlock(node) ? `(${text})` : text };
}

function arrow(made: Callback): string {
  return `(${made.name}) => ${made.body}`;
}

function replace(node: ts.Node, text: string): Change {
  return { start: node.getStart(), end: node.end, edits: [{ start: node.getStart(), end: node.end, text }], imports: [] };
}

function ternary(project: Project, node: ts.ConditionalExpression): Change | undefined {
  const test = testOf(project, node.condition);
  if (test === undefined || redeclares([node], test.target)) return undefined;

  const good = test.negated ? node.whenFalse : node.whenTrue;
  const bad = test.negated ? node.whenTrue : node.whenFalse;
  const { target } = test;
  const same = bad.getText() === target || bad.getText() === `err(${target}.error)`;
  if (same && isResult(project, good)) {
    if (ts.isCallExpression(good) && good.expression.getText() === "ok" && good.arguments[0] !== undefined && good.arguments.length === 1) return replace(node, `${target}.map(${arrow(callback(good.arguments[0], target, "value"))})`);

    return replace(node, `${target}.andThen(${arrow(callback(good, target, "value"))})`);
  }

  const cheap = ts.isIdentifier(bad) || ts.isLiteralExpression(bad) || bad.kind === ts.SyntaxKind.FalseKeyword || bad.kind === ts.SyntaxKind.TrueKeyword;
  if (good.getText() === `${target}.value` && cheap) return replace(node, `${target}.orElse(${bad.getText()})`);

  return replace(node, `${target}.match(${arrow(callback(good, target, "value"))}, ${arrow(callback(bad, target, "error"))})`);
}

function effect(project: Project, node: ts.IfStatement, skip: (node: ts.Node, why: string) => void): Change | undefined {
  const test = testOf(project, node.expression);
  if (test === undefined || redeclares([node], test.target)) return undefined;

  const branches = [node.thenStatement, node.elseStatement].filter((branch) => branch !== undefined);
  if (branches.some((branch) => leaves(branch, true))) return undefined;

  const good = test.negated ? node.elseStatement : node.thenStatement;
  const bad = test.negated ? node.thenStatement : node.elseStatement;
  const written = (branch: ts.Statement, side: string): string => {
    const made = callback(branch, test.target, side);
    const block = ts.isBlock(branch) ? made.body : `{\n  ${made.body}\n}`;

    return `(${made.name}) => ${block}`;
  };

  if (good !== undefined && bad !== undefined) return replace(node, `${test.target}.ifPresentOrElse(${written(good, "value")}, ${written(bad, "error")});`);
  if (good !== undefined) return replace(node, `${test.target}.ifPresent(${written(good, "value")});`);
  if (bad !== undefined) return replace(node, `${test.target}.ifErr(${written(bad, "error")});`);

  skip(node, "it has no branch");

  return undefined;
}

/** A read of .ok in a statement that reads neither .value nor .error of the same Result. */
function boolean(project: Project, node: ts.PropertyAccessExpression): Change | undefined {
  if (node.name.text !== "ok" || !isResult(project, node.expression)) return undefined;

  const target = node.expression.getText();
  let above: ts.Node = node;
  while (!ts.isStatement(above)) above = above.parent;
  if (readsOf([above], target, "value").length > 0 || readsOf([above], target, "error").length > 0) return undefined;
  if (ts.isIfStatement(above) && testOf(project, above.expression) !== undefined) return undefined;

  const negated = ts.isPrefixUnaryExpression(node.parent) && node.parent.operator === ts.SyntaxKind.ExclamationToken;
  const read = negated ? node.parent : node;
  // A ternary is rewritten whole.
  if (ts.isConditionalExpression(read.parent) && read.parent.condition === read) return undefined;

  return replace(negated ? node.parent : node, `${target}.${negated ? "isErr" : "isOk"}()`);
}

export function expressionChanges(project: Project, node: ts.Node, skip: (node: ts.Node, why: string) => void): readonly Change[] {
  const change = ts.isConditionalExpression(node)
    ? ternary(project, node)
    : ts.isIfStatement(node)
      ? effect(project, node, skip)
      : ts.isPropertyAccessExpression(node)
        ? boolean(project, node)
        : undefined;
  if (change === undefined) return [];

  const [edit] = change.edits;

  return edit === undefined ? [] : [{ ...change, edits: [{ ...edit, text: edit.text.includes("\n") ? indented(edit.text).replace(/\n {2}/g, "\n") : edit.text }] }];
}
