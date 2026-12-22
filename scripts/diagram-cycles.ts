// Finds every import cycle: between files, and between the folders and files that sit in one folder.
import type { Graph } from "./diagram-graph.ts";
import { levelGraph } from "./diagram-nest.ts";

/** Each cycle of the graph once, starting at its first name in sorted order and ending there again. */
export function cyclesOf(graph: Graph): readonly (readonly string[])[] {
  const found: string[][] = [];
  const walk = (path: readonly string[], start: string): void => {
    for (const next of graph.get(path.at(-1) ?? start) ?? []) {
      // Only names after the start are walked, so each cycle is found from its first name only.
      if (next === start) found.push([...path, start]);
      else if (next > start && !path.includes(next)) walk([...path, next], start);
    }
  };
  for (const start of [...graph.keys()].sort()) walk([start], start);

  return found;
}

/** Whether the file is the named one, or lies in the named folder. */
function isWithin(file: string, name: string): boolean {
  return name.endsWith("/") ? file.startsWith(name) : file === name;
}

/** One import of a file that makes the step from one name to the next. prefix is the folder that holds both. */
function exampleOf(graph: Graph, prefix: string, from: string, to: string): string {
  for (const [file, imports] of graph) {
    if (!isWithin(file, prefix + from)) continue;

    const imported = imports.find((each) => isWithin(each, prefix + to));
    if (imported !== undefined) return `${file.slice(prefix.length)} imports ${imported.slice(prefix.length)}`;
  }

  return `${from} imports ${to}`;
}

function messageFor(graph: Graph, prefix: string, cycle: readonly string[]): string {
  const steps = cycle.slice(1).map((to, index) => exampleOf(graph, prefix, cycle[index] ?? to, to));
  const where = prefix === "" ? "the project root" : prefix;

  return `diagram: import cycle in ${where}: ${cycle.join(" -> ")}, because ${steps.join(", and ")}. Move code so that the imports between these run one way.`;
}

/** The folders that hold modules of the graph, each ending in "/", with "" for the project root. */
function foldersOf(graph: Graph): readonly string[] {
  const folders = [...graph.keys()].flatMap((file) => {
    const parts = file.split("/").slice(0, -1);

    return parts.map((_, index) => `${parts.slice(0, index + 1).join("/")}/`);
  });

  return [...new Set(["", ...folders])].sort();
}

/**
 * A message for every import cycle. A cycle of files alone is listed once, with full paths.
 * A cycle through a folder is listed for the folder whose direct children form it.
 */
export function findCycles(graph: Graph): readonly string[] {
  const files = cyclesOf(graph).map((cycle) => messageFor(graph, "", cycle));
  const folders = foldersOf(graph).flatMap((prefix) =>
    cyclesOf(levelGraph(graph, prefix))
      .filter((cycle) => cycle.some((name) => name.endsWith("/")))
      .map((cycle) => messageFor(graph, prefix, cycle)),
  );

  return [...files, ...folders];
}
