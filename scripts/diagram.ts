// Writes diagrams/modules.svg: the module dependency graph, drawn as nested folders, top to bottom, with orthogonal edges.
// An import cycle is still drawn, with the imports that close it pointing up. Only unresolved imports stop the drawing.
// With --check it writes nothing: it reports every import cycle in index.ts, src/main/ts/ and scripts/, and fails if there is one.
import { findCycles } from "./diagram-cycles.ts";
import { readGraph, readTypeImports, typeProblem, unresolvedProblem } from "./diagram-graph.ts";
import { drawNested } from "./diagram-nest.ts";

const OUTPUT = "diagrams/modules.svg";

async function write(): Promise<void> {
  const graph = await readGraph(".", ["src/main/ts"]);
  const types = await readTypeImports(graph);
  const found = unresolvedProblem(graph) ?? typeProblem(graph, types);
  if (found !== undefined) {
    console.error(found);
    process.exitCode = 1;

    return;
  }

  await Bun.write(OUTPUT, drawNested(graph, types));
  console.log(`wrote ${OUTPUT}`);
}

async function check(): Promise<void> {
  const graph = await readGraph(".", ["src/main/ts", "scripts"]);
  const missing = unresolvedProblem(graph);
  const found = missing === undefined ? findCycles(graph) : [missing];
  for (const message of found) console.error(message);

  if (found.length === 0) console.log(`no import cycles among ${graph.size} modules`);
  else process.exitCode = 1;
}

await (process.argv.includes("--check") ? check() : write());
