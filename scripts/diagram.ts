// Writes diagrams/modules.svg: the module dependency graph, drawn top to bottom with orthogonal edges.
import { problem, readGraph } from "./diagram-graph.ts";
import { layout, rowsOf } from "./diagram-layout.ts";
import { draw } from "./diagram-svg.ts";

const OUTPUT = "diagrams/modules.svg";

const graph = await readGraph();
const rows = rowsOf(graph);
const found = problem(graph, rows);
if (found === undefined) {
  await Bun.write(OUTPUT, draw(graph, layout(graph, rows)));
  console.log(`wrote ${OUTPUT}`);
} else {
  console.error(found);
  process.exitCode = 1;
}
