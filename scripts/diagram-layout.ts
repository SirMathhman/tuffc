// Places the modules in rows, importers above what they import.
import type { Graph } from "./diagram-graph.ts";

/**
 * One place in a row: a module, or a gap that the edges from a module pass through on the
 * way to a lower row. All edges from one module share these gaps, so they run as one line.
 */
export interface Slot {
  readonly key: string;
  readonly file: string;
  readonly passing: boolean;
}

/** An edge between two slots in neighboring rows. source is the importing module. */
export interface Link {
  readonly from: string;
  readonly to: string;
  readonly source: string;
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
function place(graph: Graph, rowOf: ReadonlyMap<string, number>, back: Readonly<readonly BackEdge[]>): Layout {
  const rows: Slot[][] = Array.from({ length: Math.max(...rowOf.values()) + 1 }, () => []);
  for (const [file, row] of rowOf) rows[row]?.push({ key: file, file, passing: false });

  const links: Link[] = [];
  for (const [source, imports] of graph) {
    const top = rowOf.get(source) ?? 0;
    const bottom = Math.max(top, ...imports.map((file) => rowOf.get(file) ?? 0));
    const chain = [source];
    for (let row = top + 1; row < bottom; row++) {
      const key = `${source}@${row}`;
      rows[row]?.push({ key, file: source, passing: true });
      links.push({ from: chain.at(-1) ?? source, to: key, source, back: false });
      chain.push(key);
    }

    for (const file of imports) {
      const from = chain[(rowOf.get(file) ?? 0) - top - 1] ?? source;
      links.push({ from, to: file, source, back: false });
    }
  }

  // A back edge is a chain of its own, from the imported module down to the importer.
  for (const { importer, imported } of back) {
    let from = imported;
    for (let row = (rowOf.get(imported) ?? 0) + 1; row < (rowOf.get(importer) ?? 0); row++) {
      const key = `${importer}^${imported}@${row}`;
      rows[row]?.push({ key, file: importer, passing: true });
      links.push({ from, to: key, source: importer, back: true });
      from = key;
    }

    links.push({ from, to: importer, source: importer, back: true });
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

/** graph holds the imports that point down; back holds the ones that point up. */
export function layout(graph: Graph, rowOf: ReadonlyMap<string, number>, back: Readonly<readonly BackEdge[]> = []): Layout {
  const { rows, links } = place(graph, rowOf, back);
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
