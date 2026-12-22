// Draws the graph as nested folder boxes, with each import drawn between the two
// neighbors where the importer's path and the imported path first differ.
import { typeProblem, type Graph } from "./diagram-graph.ts";
import { layout, rowsOf, type BackEdge } from "./diagram-layout.ts";
import { box, colorOf, drawLevel, fileBox, page, PLAIN, withLegend, type Content, type Stroke } from "./diagram-svg.ts";

const CYCLE: Stroke = { color: "#ff5f5f", dashed: false };
const FOLDER: Stroke = { color: "#5fafd7", dashed: false };
const LEGEND = [
  { stroke: { ...PLAIN, color: colorOf(true) }, meaning: "green box: imports nothing outside itself", isBox: true },
  { stroke: { ...PLAIN, color: colorOf(false) }, meaning: "purple box: imports something outside itself", isBox: true },
  { stroke: CYCLE, meaning: "part of a cycle" },
  { stroke: FOLDER, meaning: "into or out of a folder" },
  { stroke: PLAIN, meaning: "file to file" },
  { stroke: { ...PLAIN, dashed: true }, meaning: "dashed: imports only types" },
];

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

/** Whether the imports lead from one name to another, directly or not. */
function reaches(graph: Graph, from: string, to: string): boolean {
  const seen = new Set([from]);
  for (const name of seen) {
    for (const imported of graph.get(name) ?? []) seen.add(imported);
  }

  return seen.has(to);
}

/** The graph without the imports that bring in only types. */
function codeImports(graph: Graph, types: Graph): Graph {
  return new Map([...graph].map(([file, imports]) => [file, imports.filter((imported) => !types.get(file)?.includes(imported))]));
}

/** The drawing of everything in one folder. */
function folder(graph: Graph, code: Graph, prefix: string): Content {
  const level = levelGraph(graph, prefix);
  const codeLevel = levelGraph(code, prefix);
  // A cycle matters most, then a folder at either end.
  const strokeOf = (importer: string, imported: string): Stroke => {
    const inFolder = importer.endsWith("/") || imported.endsWith("/");
    const base = reaches(level, imported, importer) ? CYCLE : inFolder ? FOLDER : PLAIN;

    return { color: base.color, dashed: !codeLevel.get(importer)?.includes(imported) };
  };
  const { forward, back } = splitCycles(level);
  const contentOf = (name: string): Content => {
    if (!name.endsWith("/")) return fileBox(name, graph.get(prefix + name)?.every((imported) => imported === prefix + name) ?? true);

    return box(name, importsNothingOutside(graph, prefix + name), folder(graph, code, prefix + name));
  };

  const styles = (importer: string, imported: string): string => {
    const { color, dashed } = strokeOf(importer, imported);

    return `${color}${dashed ? " dashed" : ""}`;
  };
  const placed = layout(forward, rowsOf(forward), back, styles);

  return drawLevel([...level.keys()], placed, contentOf, (link) => strokeOf(link.source, link.imported));
}

/**
 * The SVG of the graph. types holds, for each module, the modules it imports only types
 * from. If one of those is not in the graph, the message saying so is returned instead.
 */
export function drawNested(graph: Graph, types: Graph = new Map()): string {
  const found = typeProblem(graph, types);
  if (found !== undefined) return found;

  return page(withLegend(folder(graph, codeImports(graph, types), ""), LEGEND));
}
