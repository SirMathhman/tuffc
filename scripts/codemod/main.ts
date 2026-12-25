// Rewrites uses of Result into its methods: bun scripts/codemod/main.ts KIND PREFIX [--dry-run]
// KIND is tests, guard or expression. It runs in passes, innermost first, until no pass changes a file.
import { writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import ts from "typescript";
import { blockChanges } from "./block.ts";
import { expressionChanges } from "./expression.ts";
import { guardChanges } from "./guard.ts";
import { applied, every, loadProject, pathOf, type Change, type Project } from "./project.ts";
import { testChanges } from "./tests.ts";

type Skip = (node: ts.Node, why: string) => void;

const KINDS: Readonly<Record<string, (project: Project, node: ts.Node, skip: Skip) => readonly Change[]>> = {
  tests: testChanges,
  guard: guardChanges,
  expression: expressionChanges,
  block: blockChanges,
};

function importsAdded(text: string, imports: readonly string[]): string {
  const missing = [...new Set(imports)].filter((line) => !text.includes(line));
  if (missing.length === 0) return text;

  const last = [...text.matchAll(/^import [\s\S]*?;\r?\n/gm)].at(-1);
  const at = last === undefined ? 0 : last.index + last[0].length;

  return `${text.slice(0, at)}${missing.join("\n")}\n${text.slice(at)}`;
}

/** The text with each of the names that it calls imported from the module. */
function namesImported(text: string, path: string, module: string, names: readonly string[]): string {
  const found = relative(dirname(path), resolve(`src/main/ts/core/diagnostics/${module}`)).replaceAll("\\", "/");
  const from = found.startsWith(".") ? found : `./${found}`;
  const line = new RegExp(`import (type )?\\{([^}]*)\\} from "${from.replaceAll(".", "\\.")}";`);
  const declared = line.exec(text);
  const held = declared?.[2]?.split(",").map((name) => name.trim()).filter((name) => name !== "") ?? [];
  const missing = names.filter((name) => new RegExp(`(?<![\\w.])${name}\\(`).test(text) && !held.includes(name) && !text.includes(`function ${name}(`) && !text.includes(`function ${name}<`));
  if (missing.length === 0) return text;

  const whole = `import { ${[...missing, ...held.map((name) => (declared?.[1] === undefined ? name : `type ${name}`))].join(", ")} } from "${from}";`;

  return declared === null ? importsAdded(text, [whole]) : text.replace(declared[0], whole);
}

/** The changes that hold no other change, so no two overlap. */
function innermost(changes: readonly Change[]): readonly Change[] {
  const sorted = [...changes].sort((a, b) => a.end - a.start - (b.end - b.start));
  const taken: Change[] = [];
  for (const change of sorted) {
    if (taken.every((other) => change.end <= other.start || change.start >= other.end)) taken.push(change);
  }

  return taken;
}

function pass(kind: string, prefix: string, dry: boolean): number {
  const project = loadProject();
  const rewrite = KINDS[kind];
  if (rewrite === undefined) {
    console.error(`codemod: unknown kind "${kind}". Why: it names the rewrite to run. Fix: use one of ${Object.keys(KINDS).join(", ")}.`);
    process.exit(2);
  }

  let count = 0;
  const skipped: string[] = [];
  for (const file of project.program.getSourceFiles()) {
    const path = pathOf(file);
    if (!path.startsWith(prefix) || path.endsWith("core/diagnostics/result.ts") || path.endsWith("result-loops.ts")) continue;

    const changes: Change[] = [];
    every(file, (node) => {
      changes.push(...rewrite(project, node, (at, why) => skipped.push(`${path}:${file.getLineAndCharacterOfPosition(at.getStart()).line + 1}: ${why}`)));
    });
    const chosen = innermost(changes);
    if (chosen.length === 0) continue;

    count += chosen.length;
    const text = applied(file.text, chosen.flatMap((change) => change.edits));
    const imported = importsAdded(text, chosen.flatMap((change) => change.imports));
    const whole = kind === "block" ? namesImported(namesImported(imported, file.fileName, "result.ts", ["ok"]), file.fileName, "result-loops.ts", ["eachResult", "whenResult"]) : imported;
    if (!dry) writeFileSync(file.fileName, whole);
  }

  console.log(`${count} changes`);
  if (count === 0 || dry) console.log(skipped.join("\n"));

  return dry ? 0 : count;
}

const [kind = "", prefix = "src/", flag] = process.argv.slice(2);
while (pass(kind, prefix, flag === "--dry-run") > 0);
