// Draws the graph as nested folder boxes, with each import drawn between the two
// neighbors where the importer's path and the imported path first differ.
import type { Graph } from "./diagram-graph.ts";
import { layout, rowsOf, type BackEdge } from "./diagram-layout.ts";
import { box, drawLevel, fileBox, page, type Content } from "./diagram-svg.ts";

/**
 * The imports among the direct children of a folder. prefix is "" for the project root,
 * or a folder path ending in "/". A folder's name ends in "/".
 */
export function levelGraph(graph: Graph, prefix: string): Graph {
  const childOf = (file: string): string | undefined => {
    if (!file.startsWith(prefix)) return undefined;

    const rest = file.slice(prefix.length);
    const slash = rest.indexOf("/");

    return slash < 0 ? rest : rest.slice(0, slash + 1);
  };

  const children = new Map<string, Set<string>>();
  for (const [file, imports] of graph) {
    const from = childOf(file);
    if (from === undefined) continue;

    const found = children.get(from) ?? new Set<string>();
    children.set(from, found);
    for (const imported of imports) {
      const to = childOf(imported);
      if (to !== undefined && to !== from) found.add(to);
    }
  }

  return new Map([...children].map(([name, imports]) => [name, [...imports].sort()]));
}

// eslint-disable-next-line functional/type-declaration-immutability -- every member is readonly, but the rule rates a graph beside an array below Immutable
export interface Split {
  readonly forward: Graph;
  readonly back: Readonly<readonly BackEdge[]>;
}

/**
 * Sets aside the imports that close a cycle. Folders can import each other even when no
 * files do, and rows need a graph without cycles.
 */
export function splitCycles(graph: Graph): Split {
  const back: BackEdge[] = [];
  const open = new Set<string>();
  const done = new Set<string>();
  const forward = new Map<string, readonly string[]>();
  const visit = (name: string): void => {
    if (done.has(name)) return;

    open.add(name);
    const kept = (graph.get(name) ?? []).filter((imported) => {
      if (open.has(imported)) {
        back.push({ importer: name, imported });

        return false;
      }

      visit(imported);

      return true;
    });
    forward.set(name, kept);
    open.delete(name);
    done.add(name);
  };

  for (const name of graph.keys()) visit(name);

  // The visit order is not the graph's order, which decides the order of the first row.
  return { forward: new Map([...graph.keys()].map((name) => [name, forward.get(name) ?? []])), back };
}

/** Whether no module in the folder imports one outside it. */
function importsNothingOutside(graph: Graph, prefix: string): boolean {
  return [...graph].every(([file, imports]) => !file.startsWith(prefix) || imports.every((imported) => imported.startsWith(prefix)));
}

/** The drawing of everything in one folder. */
function folder(graph: Graph, prefix: string): Content {
  const level = levelGraph(graph, prefix);
  const { forward, back } = splitCycles(level);
  const contentOf = (name: string): Content => {
    if (!name.endsWith("/")) return fileBox(name, graph.get(prefix + name)?.every((imported) => imported === prefix + name) ?? true);

    return box(name, importsNothingOutside(graph, prefix + name), folder(graph, prefix + name));
  };

  return drawLevel([...level.keys()], layout(forward, rowsOf(forward), back), contentOf);
}

export function drawNested(graph: Graph): string {
  return page(folder(graph, ""));
}
