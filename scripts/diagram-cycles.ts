// Finds the import cycles. Each group of modules that import each other (a tangle) is reported once, by one of its shortest cycles.
import type { Graph } from "./diagram-graph.ts";
import { levelGraph } from "./diagram-nest.ts";

/** A group of modules that each import, directly or not, every other one, and one shortest cycle through it. */
export interface Tangle {
  readonly size: number;
  readonly cycle: readonly string[];
}

/** The names reached from a name through at least one import. The name itself is among them when it lies on a cycle. */
function reachable(graph: Graph, start: string): ReadonlySet<string> {
  const seen = new Set<string>();
  const queue = [...(graph.get(start) ?? [])];
  for (const name of queue) {
    if (seen.has(name)) continue;

    seen.add(name);
    queue.push(...(graph.get(name) ?? []));
  }

  return seen;
}

/** The names from the start of a search down to name, in order. before holds the name each one was reached from. */
function pathTo(before: ReadonlyMap<string, string>, name: string): readonly string[] {
  const previous = before.get(name);

  return previous === undefined ? [name] : [...pathTo(before, previous), name];
}

/** The cycle, written from its first name in sorted order and ending there again. */
function rotate(ring: readonly string[]): readonly string[] {
  const [least = ""] = [...ring].sort();
  const at = Math.max(0, ring.indexOf(least));
  const rotated = [...ring.slice(at), ...ring.slice(0, at)];
  const [head = ""] = rotated;

  return [...rotated, head];
}

/** The shortest cycle that starts and ends at start, or undefined when start lies on no cycle. */
function shortestCycleAt(graph: Graph, start: string): readonly string[] | undefined {
  const before = new Map<string, string>();
  const queue = [start];
  // A search that goes out in order of distance finds the shortest cycle first.
  for (const name of queue) {
    for (const next of graph.get(name) ?? []) {
      if (next === start) return rotate(pathTo(before, name));

      if (before.has(next)) continue;

      before.set(next, name);
      queue.push(next);
    }
  }

  return undefined;
}

/** Whether the first cycle is shorter than the second, or equal in length and first in sorted order. */
function shorter(first: readonly string[], second: readonly string[]): boolean {
  if (first.length !== second.length) return first.length < second.length;

  return first.join("\n") < second.join("\n");
}

/** The shortest of the cycles through the starts. Every start must lie on a cycle, and there must be at least one start. */
function shortestCycle(graph: Graph, starts: readonly string[]): readonly string[] {
  const cycles = starts.map((start) => shortestCycleAt(graph, start)).filter((cycle): cycle is readonly string[] => cycle !== undefined);

  return cycles.reduce((best, cycle) => (shorter(cycle, best) ? cycle : best));
}

/**
 * The tangles of the graph, in sorted order of their first name. A reported cycle passes through a name that isStart accepts,
 * so a tangle with no such name is left out.
 */
export function tanglesOf(graph: Graph, isStart: (name: string) => boolean = () => true): readonly Tangle[] {
  const reach = new Map<string, ReadonlySet<string>>([...graph.keys()].map((name): [string, ReadonlySet<string>] => [name, reachable(graph, name)]));
  const reaches = (from: string, to: string): boolean => reach.get(from)?.has(to) === true;
  const onCycle = [...graph.keys()].sort().filter((name) => reaches(name, name));
  const assigned = new Set<string>();
  const tangles: Tangle[] = [];

  for (const name of onCycle) {
    if (assigned.has(name)) continue;

    const members = onCycle.filter((other) => reaches(name, other) && reaches(other, name));
    for (const member of members) assigned.add(member);

    const starts = members.filter(isStart);
    if (starts.length > 0) tangles.push({ size: members.length, cycle: shortestCycle(graph, starts) });
  }

  return tangles;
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

/** Whether the file is the named one, or lies in the named folder. */
function isWithin(file: string, name: string): boolean {
  return name.endsWith("/") ? file.startsWith(name) : file === name;
}

function messageFor(graph: Graph, prefix: string, tangle: Tangle): string {
  const cycle = tangle.cycle;
  const steps = cycle.slice(1).map((to, index) => exampleOf(graph, prefix, cycle[index] ?? to, to));
  const where = prefix === "" ? "the project root" : prefix;
  const others = tangle.size > cycle.length - 1 ? ` The tangle has ${tangle.size} modules; this is one shortest cycle among them.` : "";

  return `diagram: import cycle in ${where}: ${cycle.join(" -> ")}, because ${steps.join(", and ")}. Move code so that the imports between these run one way.${others}`;
}

/** The folders that hold modules of the graph, each ending in "/", with "" for the project root. */
function foldersOf(graph: Graph): readonly string[] {
  const folders = [...graph.keys()].flatMap((file) => {
    const parts = file.split("/").slice(0, -1);

    return parts.map((_, index) => `${parts.slice(0, index + 1).join("/")}/`);
  });

  return [...new Set(["", ...folders])].sort();
}

/** The folder that directly holds a folder, ending in "/", with "" for the project root. */
function parentOf(folder: string): string {
  const parts = folder.split("/").slice(0, -2);

  return parts.length === 0 ? "" : `${parts.join("/")}/`;
}

/** The first import from a file in one place to a file in another, as "from imports to", or undefined when there is none. */
function importBetween(graph: Graph, from: (file: string) => boolean, to: (file: string) => boolean): string | undefined {
  for (const [file, imports] of graph) {
    if (!from(file)) continue;

    const imported = imports.find(to);
    if (imported !== undefined) return `${file} imports ${imported}`;
  }

  return undefined;
}

/**
 * A message for every folder that imports a file directly in its parent folder while such a file imports back into it.
 * Such a pair is not a cycle among the children of either folder, so tanglesOf does not find it.
 */
function parentPairs(graph: Graph): readonly string[] {
  return foldersOf(graph)
    .filter((folder) => folder !== "")
    .flatMap((folder) => {
      const parent = parentOf(folder);
      const inside = (file: string): boolean => file.startsWith(folder);
      // The parent's own files, not those of its other folders: a sibling pair is a tangle, reported already.
      const parentFile = (file: string): boolean => file.startsWith(parent) && !file.slice(parent.length).includes("/");
      const down = importBetween(graph, inside, parentFile);
      const up = importBetween(graph, parentFile, inside);
      if (down === undefined || up === undefined) return [];

      const where = parent === "" ? "the project root" : parent;
      return [`diagram: import cycle between ${folder} and ${where}: ${down}, and ${up}. Move code so that the imports between these run one way.`];
    });
}

/**
 * A message for every tangle. A tangle of files alone is reported once, with full paths.
 * A tangle through a folder is reported for the folder whose direct children form it.
 * A folder that imports its parent folder, while the parent imports back into it, is reported for the pair.
 * log, when given, receives a line as each stage starts and finishes.
 */
export function findCycles(graph: Graph, log: (message: string) => void = () => {}): readonly string[] {
  log(`searching ${graph.size} modules for tangles between files`);
  const files = tanglesOf(graph).map((tangle) => messageFor(graph, "", tangle));
  log(`found ${files.length} tangle(s) between files`);

  const prefixes = foldersOf(graph);
  const folders = prefixes.flatMap((prefix, index) => {
    log(`checking folder ${prefix === "" ? "(project root)" : prefix} (${index + 1} of ${prefixes.length})`);
    const tangles = tanglesOf(levelGraph(graph, prefix), (name) => name.endsWith("/")).map((tangle) => messageFor(graph, prefix, tangle));
    if (tangles.length > 0) log(`  ${tangles.length} tangle(s) through folders here`);

    return tangles;
  });

  const pairs = parentPairs(graph);
  log(`found ${pairs.length} folder(s) importing their parent that imports back`);

  return [...files, ...folders, ...pairs];
}
