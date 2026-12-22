// Writes diagrams/modules.svg: the module dependency graph, drawn top to bottom with orthogonal edges.
import { readGraph, type Graph } from "./diagram-graph.ts";
import { layout, rowsOf } from "./diagram-layout.ts";
import { draw } from "./diagram-svg.ts";

const OUTPUT = "diagrams/modules.svg";

/** Why the graph cannot be drawn, or undefined when it can. */
function problem(graph: Graph, rows: ReadonlyMap<string, number>): string | undefined {
  for (const [file, imports] of graph) {
    const missing = imports.find((imported) => !graph.has(imported));
    if (missing !== undefined) {
      return `diagram: unresolved import in ${file}: "${missing}" is not index.ts or a .ts file under src/. Import an existing file, with its .ts extension.`;
    }
  }

  const stuck = [...graph.keys()].filter((file) => !rows.has(file));
  if (stuck.length > 0) {
    return `diagram: import cycle among ${stuck.join(", ")}: modules that import each other cannot be put in rows. Run "bun run lint:circular" and break the cycle.`;
  }

  return undefined;
}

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
