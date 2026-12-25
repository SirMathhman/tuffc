// A for-of loop or an if that guards inside becomes a Result itself, and the guard codemod then chains what follows.
//   for (const x of xs) { ... }  becomes  const looped = eachResult(xs, (x) => { ...; return ok(undefined); }); if (!looped.ok) return looped;
//   if (c) { ... }               becomes  const checked = whenResult(c, () => { ...; return ok(undefined); }); if (!checked.ok) return checked;
import ts from "typescript";
import { guardOf } from "./guard.ts";
import { applied, every, textWith, type Change, type Edit, type Project } from "./project.ts";
import { alwaysReturns, freshName, indented } from "./reads.ts";

interface Found {
  readonly guards: number;
  readonly refused: string;
  readonly continues: readonly ts.ContinueStatement[];
}

/** What a body holds that a callback could not: a jump out, a wait, or a return that is not a guard giving an error. */
function inside(project: Project, body: ts.Node, loop: boolean): Found {
  let guards = 0;
  let refused = "";
  const continues: ts.ContinueStatement[] = [];
  const returned = new Set<ts.Node>();
  const walk = (node: ts.Node, nested: boolean): void => {
    if (ts.isFunctionLike(node)) return;

    if (ts.isIfStatement(node)) {
      const guard = guardOf(project, node);
      if (guard !== undefined && (guard.returned.getText() === guard.target || guard.returned.getText().includes(`${guard.target}.error`))) {
        guards += 1;
        every(node.thenStatement, (child) => returned.add(child));
      }
    }

    if (ts.isReturnStatement(node) && !returned.has(node)) refused = "a return in it is not a guard";
    if (ts.isBreakStatement(node)) refused = "it breaks";
    if (ts.isAwaitExpression(node) || ts.isYieldExpression(node)) refused = "it waits";
    if (ts.isContinueStatement(node)) {
      if (!loop || nested || node.label !== undefined) refused = "it continues an outer loop";
      else continues.push(node);
    }

    ts.forEachChild(node, (child) => walk(child, nested || ts.isIterationStatement(node, false)));
  };
  walk(body, false);

  return { guards, refused, continues };
}

function callbackBody(body: ts.Statement, continues: readonly ts.ContinueStatement[], column: number): string {
  const edits: readonly Edit[] = continues.map((node) => ({ start: node.getStart(), end: node.end, text: "return ok(undefined);" }));
  const pad = " ".repeat(column);
  if (ts.isBlock(body)) {
    const text = textWith(body, edits);

    return `${text.slice(0, -1).trimEnd()}\n${pad}  return ok(undefined);\n${pad}}`;
  }

  return `{\n${pad}  ${indented(applied(body.getText(), edits, body.getStart()))}\n${pad}  return ok(undefined);\n${pad}}`;
}

function replaced(statement: ts.Statement, block: readonly ts.Statement[], wanted: string, call: string): Change {
  const name = freshName(block, [wanted, `${wanted}Too`, `${wanted}Again`]);
  const column = statement.getStart() - (statement.getSourceFile().text.lastIndexOf("\n", statement.getStart()) + 1);
  const text = `const ${name} = ${call};\n${" ".repeat(column)}if (!${name}.ok) return ${name};`;

  return { start: statement.getStart(), end: statement.end, edits: [{ start: statement.getStart(), end: statement.end, text }], imports: [] };
}

function changeFor(project: Project, statement: ts.Statement, block: readonly ts.Statement[], skip: (why: string) => void): Change | undefined {
  const column = statement.getStart() - (statement.getSourceFile().text.lastIndexOf("\n", statement.getStart()) + 1);
  if (ts.isForOfStatement(statement) && statement.awaitModifier === undefined && ts.isVariableDeclarationList(statement.initializer)) {
    const found = inside(project, statement.statement, true);
    if (found.guards === 0) return undefined;
    if (found.refused !== "") return void skip(found.refused);

    const item = statement.initializer.declarations[0]?.name.getText() ?? "";

    return replaced(statement, block, "looped", `eachResult(${statement.expression.getText()}, (${item}) => ${callbackBody(statement.statement, found.continues, column)})`);
  }

  if (ts.isIfStatement(statement) && guardOf(project, statement) === undefined && !alwaysReturns(statement)) {
    const branches = [statement.thenStatement, statement.elseStatement].filter((branch) => branch !== undefined);
    const found = branches.map((branch) => inside(project, branch, false));
    if (found.every((each) => each.guards === 0)) return undefined;

    const refused = found.find((each) => each.refused !== "");
    if (refused !== undefined) return void skip(refused.refused);
    if (statement.elseStatement !== undefined && ts.isIfStatement(statement.elseStatement)) return void skip("it has an else if");

    const sides = branches.map((branch) => `() => ${callbackBody(branch, [], column)}`);

    return replaced(statement, block, "checked", `whenResult(${statement.expression.getText()}, ${sides.join(", ")})`);
  }

  return undefined;
}

export function blockChanges(project: Project, block: ts.Node, skip: (node: ts.Node, why: string) => void): readonly Change[] {
  if (!ts.isBlock(block) && !ts.isCaseClause(block)) return [];

  return block.statements.flatMap((statement) => {
    const change = changeFor(project, statement, block.statements, (why) => skip(statement, why));

    return change === undefined ? [] : [change];
  });
}
