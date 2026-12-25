// const r = f(); if (!r.ok) return r; rest   becomes   return f().andThen((r) => { rest });
// A guard that returns something else becomes a match.
import ts from "typescript";
import { applied, isResult, textWith, type Change, type Edit, type Project } from "./project.ts";
import { alwaysReturns, freshName, indented, leaves, readsOf, redeclares, replaceReads, returnsResults, usedWhole } from "./reads.ts";

interface Guard {
  readonly statement: ts.IfStatement;
  readonly target: string;
  readonly returned: ts.Expression;
}

export function guardOf(project: Project, statement: ts.Statement): Guard | undefined {
  if (!ts.isIfStatement(statement) || statement.elseStatement !== undefined) return undefined;

  const test = statement.expression;
  if (!ts.isPrefixUnaryExpression(test) || test.operator !== ts.SyntaxKind.ExclamationToken) return undefined;
  if (!ts.isPropertyAccessExpression(test.operand) || test.operand.name.text !== "ok" || !isResult(project, test.operand.expression)) return undefined;

  const then = ts.isBlock(statement.thenStatement) && statement.thenStatement.statements.length === 1 ? statement.thenStatement.statements[0] : statement.thenStatement;
  if (then === undefined || !ts.isReturnStatement(then) || then.expression === undefined) return undefined;

  return { statement, target: test.operand.expression.getText(), returned: then.expression };
}

/** The declaration just before the guard that makes its Result, when the callback can take its place. */
function declarationOf(before: ts.Statement | undefined, target: string): ts.Expression | undefined {
  if (before === undefined || !ts.isVariableStatement(before) || (before.declarationList.flags & ts.NodeFlags.Const) === 0) return undefined;

  const [declared, more] = before.declarationList.declarations;
  if (more !== undefined || declared === undefined || declared.type !== undefined || declared.name.getText() !== target) return undefined;

  return declared.initializer;
}

interface Parameter {
  readonly name: string;
  readonly rest: readonly ts.Statement[];
  readonly edits: readonly Edit[];
}

/** The callback's parameter, taken from "const x = r.value;" when the rest opens with it. */
function parameterOf(rest: readonly ts.Statement[], target: string, inlined: boolean): Parameter {
  const reads = readsOf(rest, target, "value");
  const [first] = rest;
  if (first !== undefined && ts.isVariableStatement(first) && (first.declarationList.flags & ts.NodeFlags.Const) !== 0 && reads.length === 1) {
    const [declared, more] = first.declarationList.declarations;
    if (more === undefined && declared !== undefined && declared.type === undefined && declared.initializer === reads[0]) return { name: declared.name.getText(), rest: rest.slice(1), edits: [] };
  }

  const plain = /^\w+$/.test(target) ? target : "value";
  const name = inlined ? freshName(rest.flatMap((statement) => (statement === first ? [statement] : [statement])).filter((statement) => readsOf([statement], target, "value").length === 0), [plain, `${plain}Value`]) : freshName(rest, [`${plain}Value`, "value"]);

  return { name: reads.length === 0 ? "" : name, rest, edits: replaceReads(reads, name) };
}

function bodyOf(statements: readonly ts.Statement[], edits: readonly Edit[]): string {
  const [first] = statements;
  const last = statements.at(-1);
  if (first === undefined || last === undefined) return "{}";

  if (statements.length === 1 && ts.isReturnStatement(first) && first.expression !== undefined && !first.getFullText().includes("//")) {
    const inside = edits.filter((edit) => edit.start >= first.getStart() && edit.end <= first.end);
    const text = textWith(first.expression, inside);

    return text.startsWith("{") ? `(${text})` : text;
  }

  const file = first.getSourceFile();
  const from = file.text.lastIndexOf("\n", first.getStart()) + 1;
  const comments = file.text.slice(first.getFullStart(), from).replace(/^\s*\n/, "");
  const start = from - comments.length;
  const inside = edits.filter((edit) => edit.start >= start && edit.end <= last.end);
  const closing = " ".repeat(first.getStart() - from);

  return `{\n${indented(`  ${applied(file.text.slice(start, last.end), inside, start)}`).replace(/^ {2}/, "  ")}\n${closing}}`;
}

function declaredResult(node: ts.Node): string {
  for (let above = node.parent; above !== undefined; above = above.parent) {
    if (ts.isFunctionLike(above)) return above.type === undefined ? "" : `<${above.type.getText()}>`;
  }

  return "";
}

function columnOf(node: ts.Node | undefined): number {
  return node === undefined ? 0 : node.getStart() - (node.getSourceFile().text.lastIndexOf("\n", node.getStart()) + 1);
}

function changeAt(project: Project, statements: readonly ts.Statement[], at: number, guard: Guard): Change | string {
  const rest = statements.slice(at + 1);
  if (!alwaysReturns(rest.at(-1))) return "the code after it can fall out of the block";
  if (rest.some((statement) => leaves(statement, false))) return "the code after it jumps or waits";

  if (redeclares(rest, guard.target)) return "the code after it declares the same name again";

  const inline = declarationOf(statements[at - 1], guard.target);
  const inlined = inline !== undefined && !usedWhole(rest, guard.target) && readsOf(rest, guard.target, "error").length === 0 && (guard.returned.getText() === guard.target || !usedWhole([guard.returned], guard.target));
  const head = inline !== undefined && inlined ? (ts.isCallExpression(inline) || ts.isIdentifier(inline) || ts.isPropertyAccessExpression(inline) ? inline.getText() : `(${inline.getText()})`) : guard.target;
  const parameter = parameterOf(rest, guard.target, inlined);
  const same = guard.returned.getText() === guard.target || guard.returned.getText() === `err(${guard.target}.error)`;
  let call: string;

  if (same) {
    if (!rest.every((statement) => returnsResults(project, statement))) return "a return after it gives something other than a Result";

    const only = parameter.rest.length === 1 && parameter.rest[0] !== undefined && ts.isReturnStatement(parameter.rest[0]) ? parameter.rest[0].expression : undefined;
    const wrapped = only !== undefined && ts.isCallExpression(only) && only.expression.getText() === "ok" && only.arguments.length === 1 ? only.arguments[0] : undefined;
    const body = wrapped === undefined ? bodyOf(parameter.rest, parameter.edits) : textWith(wrapped, parameter.edits.filter((edit) => edit.start >= wrapped.getStart() && edit.end <= wrapped.end));
    const braced = wrapped !== undefined && body.startsWith("{") ? `(${body})` : body;
    call = `${head}.${wrapped === undefined ? "andThen" : "map"}((${parameter.name}) => ${braced})`;
  } else {
    const errors = readsOf([guard.returned], guard.target, "error");
    const error = errors.length === 0 ? "" : "error";
    const other = textWith(guard.returned, replaceReads(errors, error));
    const pad = " ".repeat(columnOf(inlined ? statements[at - 1] : guard.statement));
    const good = indented(`(${parameter.name}) => ${bodyOf(parameter.rest, parameter.edits)}`);
    const bad = indented(`(${error}) => ${other.startsWith("{") ? `(${other})` : other}`);
    call = `${head}.match${declaredResult(guard.statement)}(\n${pad}  ${good},\n${pad}  ${bad},\n${pad})`;
  }

  const from = inlined ? statements[at - 1] : guard.statement;
  const last = rest.at(-1);
  if (from === undefined || last === undefined) return "it has no code after it";

  const start = from.getStart();
  const text = `return ${call};`;

  return { start, end: last.end, edits: [{ start, end: last.end, text }], imports: [] };
}

/** A change for each guard of the block that can be rewritten, and why each other one cannot. */
export function guardChanges(project: Project, block: ts.Node, skip: (node: ts.Node, why: string) => void): readonly Change[] {
  if (!ts.isBlock(block) && !ts.isCaseClause(block)) return [];

  return block.statements.flatMap((statement, at) => {
    const guard = guardOf(project, statement);
    if (guard === undefined) return [];

    const change = changeAt(project, block.statements, at, guard);
    if (typeof change !== "string") return [change];

    skip(statement, change);

    return [];
  });
}
