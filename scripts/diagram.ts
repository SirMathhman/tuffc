// Writes diagrams/modules.svg: the module dependency graph, drawn as nested folders, top to bottom, with orthogonal edges.
// With --check it writes nothing: it reports every import cycle in index.ts, src/ and scripts/, and fails if there is one.
import { findCycles } from "./diagram-cycles.ts";
import { problem, readGraph, readTypeImports, unresolvedProblem } from "./diagram-graph.ts";
import { rowsOf } from "./diagram-layout.ts";
import { drawNested } from "./diagram-nest.ts";

const OUTPUT = "diagrams/modules.svg";

async function write(): Promise<void> {
  const graph = await readGraph();
  const found = problem(graph, rowsOf(graph));
  if (found !== undefined) {
    console.error(found);
    process.exitCode = 1;

    return;
  }

  await Bun.write(OUTPUT, drawNested(graph, await readTypeImports(graph)));
  console.log(`wrote ${OUTPUT}`);
}

async function check(): Promise<void> {
  const graph = await readGraph(".", ["src", "scripts"]);
  const missing = unresolvedProblem(graph);
  const found = missing === undefined ? findCycles(graph) : [missing];
  for (const message of found) console.error(message);

  if (found.length === 0) console.log(`no import cycles among ${graph.size} modules`);
  else process.exitCode = 1;
}

await (process.argv.includes("--check") ? check() : write());
