// Writes diagrams/modules.svg: the module dependency graph, drawn as nested folders, top to bottom, with orthogonal edges.
import { problem, readGraph, readTypeImports } from "./diagram-graph.ts";
import { rowsOf } from "./diagram-layout.ts";
import { drawNested } from "./diagram-nest.ts";

const OUTPUT = "diagrams/modules.svg";

const graph = await readGraph();
const found = problem(graph, rowsOf(graph));
if (found === undefined) {
  await Bun.write(OUTPUT, drawNested(graph, await readTypeImports(graph)));
  console.log(`wrote ${OUTPUT}`);
} else {
  console.error(found);
  process.exitCode = 1;
}
