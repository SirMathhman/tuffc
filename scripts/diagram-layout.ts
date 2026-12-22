// Places the modules in rows, importers above what they import.
import type { Graph } from "./diagram-graph.ts";

/**
 * One place in a row: a module, or a gap that the edges into a module pass through on the
 * way down to it. Edges into one module that look alike share these gaps, so they run as
 * one line.
 */
export interface Slot {
  readonly key: string;
  readonly file: string;
  readonly passing: boolean;
}

/** An edge between two slots in neighboring rows, part of source's import of imported. */
export interface Link {
  readonly from: string;
  readonly to: string;
  readonly source: string;
  readonly imported: string;
  /** Links with the same bundle are drawn as one line where they meet. */
  readonly bundle: string;
  /** Set when the import points up, from the lower row to the upper one. */
  readonly back: boolean;
}

/** An import that closes a cycle, so the imported module sits above its importer. */
export interface BackEdge {
  readonly importer: string;
  readonly imported: string;
}

// eslint-disable-next-line functional/type-declaration-immutability -- every member is readonly, but the rule rates arrays of interfaces ReadonlyDeep
export interface Layout {
  readonly rows: Readonly<readonly Readonly<readonly Slot[]>[]>;
  readonly links: Readonly<readonly Link[]>;
}

/** A name for the way an import is drawn. */
export type StyleOf = (importer: string, imported: string) => string;

/** How many times the rows are reordered to shorten and uncross the edges. */
const SWEEPS = 8;

/**
 * The row of each module: one below its lowest importer. A module nothing imports is at
 * the top. Modules in an import cycle get no row.
 */
export function rowsOf(graph: Graph): ReadonlyMap<string, number> {
  const waiting = new Map([...graph.keys()].map((file) => [file, 0]));
  for (const imports of graph.values()) {
    for (const file of imports) waiting.set(file, (waiting.get(file) ?? 0) + 1);
  }

  const rows = new Map<string, number>();
  const ready = [...waiting].filter(([, count]) => count === 0).map(([file]) => file);
  for (const file of ready) rows.set(file, 0);

  // ready grows while it is walked: a module joins it once all its importers have rows.
  for (const file of ready) {
    for (const imported of graph.get(file) ?? []) {
      rows.set(imported, Math.max(rows.get(imported) ?? 0, (rows.get(file) ?? 0) + 1));
      waiting.set(imported, (waiting.get(imported) ?? 0) - 1);
      if (waiting.get(imported) === 0) ready.push(imported);
    }
  }

  return new Map(ready.map((file) => [file, rows.get(file) ?? 0]));
}

/** The slots and links for a graph in which every module has a row. */
function place(graph: Graph, rowOf: ReadonlyMap<string, number>, back: Readonly<readonly BackEdge[]>, styleOf: StyleOf): Layout {
  const rows: Slot[][] = Array.from({ length: Math.max(...rowOf.values()) + 1 }, () => []);
  for (const [file, row] of rowOf) rows[row]?.push({ key: file, file, passing: false });

  const links: Link[] = [];
  const passed = new Set<string>();
  const pass = (key: string, row: number, file: string): void => {
    if (!passed.has(key)) rows[row]?.push({ key, file, passing: true });

    passed.add(key);
  };

  for (const [source, imports] of graph) {
    for (const imported of imports) {
      const bundle = `${imported}~${styleOf(source, imported)}`;
      let from = source;
      for (let row = (rowOf.get(source) ?? 0) + 1; row < (rowOf.get(imported) ?? 0); row++) {
        const key = `${bundle}@${row}`;
        pass(key, row, imported);
        links.push({ from, to: key, source, imported, bundle, back: false });
        from = key;
      }

      links.push({ from, to: imported, source, imported, bundle, back: false });
    }
  }

  // A back edge is a chain of its own, from the imported module down to the importer.
  for (const { importer: source, imported } of back) {
    const bundle = `${source}^${imported}`;
    let from = imported;
    for (let row = (rowOf.get(imported) ?? 0) + 1; row < (rowOf.get(source) ?? 0); row++) {
      const key = `${bundle}@${row}`;
      pass(key, row, imported);
      links.push({ from, to: key, source, imported, bundle, back: true });
      from = key;
    }

    links.push({ from, to: source, source, imported, bundle, back: true });
  }

  return { rows, links };
}

/** The row sorted by the average position of each slot's neighbors in the row beside it. */
function reorder(row: readonly Slot[], beside: readonly Slot[], links: readonly Link[]): Slot[] {
  const position = new Map(beside.map((slot, index) => [slot.key, index / beside.length]));
  const score = (slot: Slot, index: number): number => {
    const near = links.flatMap((link) => {
      const other = link.from === slot.key ? link.to : link.to === slot.key ? link.from : undefined;
      const at = other === undefined ? undefined : position.get(other);
      return at === undefined ? [] : [at];
    });
    return near.length === 0 ? index / row.length : near.reduce((sum, at) => sum + at, 0) / near.length;
  };

  return row
    .map((slot, index) => ({ slot, score: score(slot, index) }))
    .sort((a, b) => a.score - b.score)
    .map(({ slot }) => slot);
}

/**
 * graph holds the imports that point down; back holds the ones that point up. styleOf says
 * how an import is drawn, so that only edges that look alike are merged.
 */
export function layout(
  graph: Graph,
  rowOf: ReadonlyMap<string, number>,
  back: Readonly<readonly BackEdge[]> = [],
  styleOf: StyleOf = () => "",
): Layout {
  const { rows, links } = place(graph, rowOf, back, styleOf);
  const ordered = [...rows];
  for (let sweep = 0; sweep < SWEEPS; sweep++) {
    const down = sweep % 2 === 0;
    for (let step = 1; step < ordered.length; step++) {
      const index = down ? step : ordered.length - 1 - step;
      ordered[index] = reorder(ordered[index] ?? [], ordered[down ? index - 1 : index + 1] ?? [], links);
    }
  }

  return { rows: ordered, links };
}
