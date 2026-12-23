// Writes diagrams/modules.svg: the module dependency graph, drawn as nested folders, top to bottom, with orthogonal edges.
// An import cycle is still drawn, with the imports that close it pointing up. Only unresolved imports stop the drawing.
// With --check it writes nothing: it reports each group of modules that import each other in index.ts, src/main/ts/ and scripts/,
// once, by one of its shortest cycles, and fails if there is one.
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
  const started = performance.now();
  // Every progress line starts with the seconds elapsed since the check began.
  const say = (message: string): void => {
    console.log(`[${((performance.now() - started) / 1000).toFixed(2)}s] ${message}`);
  };
  say("checking for import cycles in index.ts, src/main/ts/ and scripts/");

  say("reading modules...");
  const graph = await readGraph(".", ["src/main/ts", "scripts"]);
  say(`read ${graph.size} modules`);

  say("checking that every import resolves...");
  const missing = unresolvedProblem(graph);
  say(missing === undefined ? "every import resolves" : "found an import that does not resolve");

  const found = missing === undefined ? findCycles(graph, say) : [missing];
  say("search finished");
  for (const message of found) console.error(message);

  if (found.length === 0) say(`no import cycles among ${graph.size} modules`);
  else {
    say(`${found.length} problem(s) found`);
    process.exitCode = 1;
  }
}

await (process.argv.includes("--check") ? check() : write());
