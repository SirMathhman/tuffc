import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findCycles, tanglesOf } from "../../../../scripts/diagram-cycles.ts";
import { readGraph, readTypeImports, unresolvedProblem, type Graph } from "../../../../scripts/diagram-graph.ts";
import { layout, rowsOf } from "../../../../scripts/diagram-layout.ts";
import { drawNested, levelGraph, splitCycles } from "../../../../scripts/diagram-nest.ts";
import { draw } from "../../../../scripts/diagram-svg.ts";

const diamond: Graph = new Map([
  ["a", ["b", "c"]],
  ["b", ["d"]],
  ["c", ["d"]],
  ["d", []],
]);

test("rowsOf puts a chain in successive rows", () => {
  const graph: Graph = new Map([
    ["a", ["b"]],
    ["b", ["c"]],
    ["c", []],
  ]);

  expect(rowsOf(graph)).toEqual(
    new Map([
      ["a", 0],
      ["b", 1],
      ["c", 2],
    ]),
  );
});

test("rowsOf puts a module below its lowest importer", () => {
  expect(rowsOf(diamond).get("d")).toBe(2);
});

test("rowsOf gives no row to modules in a cycle", () => {
  const graph: Graph = new Map([
    ["a", ["b"]],
    ["b", ["a"]],
    ["c", []],
  ]);

  expect(rowsOf(graph)).toEqual(new Map([["c", 0]]));
});

test("layout links each slot to one in the row below", () => {
  const graph: Graph = new Map([
    ["a", ["b", "d"]],
    ["b", ["c"]],
    ["c", ["d"]],
    ["d", []],
  ]);
  const { rows, links } = layout(graph, rowsOf(graph));
  const rowOfSlot = new Map(rows.flatMap((row, index) => row.map((slot): [string, number] => [slot.key, index])));

  for (const link of links) expect(rowOfSlot.get(link.to)).toBe((rowOfSlot.get(link.from) ?? Number.NaN) + 1);

  for (const [source, imports] of graph) {
    for (const imported of imports) {
      expect(links.some((link) => link.source === source && link.to === imported)).toBe(true);
    }
  }
});

test("layout gives the same rows each time", () => {
  expect(layout(diamond, rowsOf(diamond)).rows).toEqual(layout(diamond, rowsOf(diamond)).rows);
});

test("an import without its extension is reported as unresolved", async () => {
  const root = await mkdtemp(join(tmpdir(), "diagram-"));
  try {
    await Bun.write(join(root, "index.ts"), 'import { a } from "./src/a";\n');
    await Bun.write(join(root, "src/a.ts"), "export const a = 1;\n");
    const graph = await readGraph(root, ["src"], "index.ts");

    expect(unresolvedProblem(graph)).toStartWith('diagram: unresolved import in index.ts: "src/a"');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("draw escapes the characters XML reserves in labels", () => {
  const graph: Graph = new Map([["a&b.ts", []]]);
  const svg = draw(graph, layout(graph, rowsOf(graph)));

  expect(svg).toContain("a&amp;b.ts");
  expect(svg).not.toMatch(/&(?!amp;|lt;|gt;|quot;)/);
});

test("levelGraph joins the neighbors where two paths first differ", () => {
  const graph: Graph = new Map([
    ["a.ts", ["b/c/d.ts"]],
    ["b/c/d.ts", []],
    ["e/f/g.ts", ["h.ts", "e/i.ts"]],
    ["e/i.ts", []],
    ["h.ts", []],
    ["j/k.ts", ["l/m.ts"]],
    ["l/m.ts", []],
  ]);

  expect(levelGraph(graph, "")).toEqual(
    new Map([
      ["a.ts", ["b/"]],
      ["b/", []],
      ["e/", ["h.ts"]],
      ["h.ts", []],
      ["j/", ["l/"]],
      ["l/", []],
    ]),
  );
  expect(levelGraph(graph, "e/")).toEqual(
    new Map([
      ["f/", ["i.ts"]],
      ["i.ts", []],
    ]),
  );
});

test("folders that import each other are still drawn", () => {
  const graph: Graph = new Map([
    ["a/x.ts", ["b/y.ts"]],
    ["a/z.ts", []],
    ["b/y.ts", []],
    ["b/w.ts", ["a/z.ts"]],
  ]);

  expect(splitCycles(levelGraph(graph, "")).back).toEqual([{ importer: "b/", imported: "a/" }]);
  expect(drawNested(graph)).toContain(">w.ts</text>");
});

test("a folder cycle without a file cycle draws every edge", () => {
  const graph: Graph = new Map([
    ["index.ts", ["src/x/a.ts"]],
    ["src/x/a.ts", ["src/y/b.ts"]],
    ["src/x/d.ts", []],
    ["src/y/b.ts", ["src/x/d.ts"]],
    ["src/y/c.ts", ["src/x/a.ts"]],
  ]);

  // index.ts to src/, x/ to y/ and back: a line and an arrowhead each.
  expect(drawNested(graph).match(/<path fill="none"/g)).toHaveLength(3);
  expect(drawNested(graph).match(/<path /g)).toHaveLength(6);
});

test("a module that imports itself is drawn as if it did not", () => {
  expect(drawNested(new Map([["src/a.ts", ["src/a.ts"]]]))).toBe(drawNested(new Map([["src/a.ts", []]])));
});

test("a file cycle across folders is drawn with one edge pointing up", () => {
  const graph: Graph = new Map([
    ["src/a/x.ts", ["src/b/y.ts"]],
    ["src/b/y.ts", ["src/a/x.ts"]],
  ]);

  expect(() => drawNested(graph)).not.toThrow();
  expect(splitCycles(levelGraph(graph, "src/")).back).toHaveLength(1);
});

test("readTypeImports lists the modules imported only for their types", async () => {
  const root = await mkdtemp(join(tmpdir(), "diagram-"));
  try {
    const index = [
      'import type { A } from "./src/a.ts";',
      'import { type B } from "./src/b.ts";',
      'import type { C } from "./src/c.ts";',
      'import { c } from "./src/c.ts";',
    ];
    await Bun.write(join(root, "index.ts"), index.join("\n"));
    for (const name of ["a", "b", "c"]) await Bun.write(join(root, `src/${name}.ts`), "export const c = 1;\n");

    const types = await readTypeImports(await readGraph(root, ["src"], "index.ts"), root);

    expect(types.get("index.ts")).toEqual(["src/a.ts", "src/b.ts"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

const arrowheads = (svg: string, color: string): number => svg.split(`<path fill="${color}"`).length - 1;

test("arrows are colored by cycle, then folder, and dashed for types", () => {
  const graph: Graph = new Map([
    ["a/x.ts", []],
    ["b/y.ts", ["c.ts"]],
    ["c.ts", ["b/y.ts"]],
    ["d.ts", ["a/x.ts", "e.ts"]],
    ["e.ts", []],
  ]);
  const svg = drawNested(graph, new Map([["d.ts", ["e.ts"]]]));

  expect(arrowheads(svg, "#ff5f5f")).toBe(2);
  expect(arrowheads(svg, "#5fafd7")).toBe(1);
  expect(arrowheads(svg, "#8a8a8a")).toBe(1);
  expect(svg.match(/<path [^>]*stroke-dasharray/g)).toHaveLength(1);
});

test("arrows into one module that look alike share one arrowhead", () => {
  const graph: Graph = new Map([
    ["a.ts", ["c.ts"]],
    ["b.ts", ["c.ts"]],
    ["c.ts", []],
  ]);

  expect(arrowheads(drawNested(graph), "#8a8a8a")).toBe(1);
  expect(arrowheads(drawNested(graph, new Map([["a.ts", ["c.ts"]]])), "#8a8a8a")).toBe(2);
});

/** Runs check on the graph of a temporary project that has these files. */
async function withProject(files: Readonly<Record<string, string>>, check: (graph: Graph, types: Graph) => void): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "diagram-"));
  try {
    for (const [name, source] of Object.entries(files)) await Bun.write(join(root, name), source);

    const graph = await readGraph(root, ["src"], "index.ts");
    check(graph, await readTypeImports(graph, root));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("a module imported both as a type and as a value draws a solid arrow", async () => {
  const files = {
    "index.ts": "",
    "src/a.ts": 'import type { X } from "./b.ts";\nimport { y } from "./b.ts";\n',
    "src/b.ts": "export type X = number;\nexport const y = 1;\n",
  };

  await withProject(files, (graph, types) => {
    expect(drawNested(graph, types).match(/<path [^>]*stroke-dasharray/g)).toBeNull();
  });
});

test("readTypeImports tells the type-only import forms from the others", async () => {
  const index = [
    'import { type A } from "./src/b.ts";',
    'import type { C } from "./src/c.ts";',
    'import { type D, E } from "./src/d.ts";',
    'export type { F } from "./src/f.ts";',
    'const x: import("./src/g.ts").G = 1;',
  ];
  const others = ["b", "c", "d", "f", "g"].map((name) => [`src/${name}.ts`, ""]);

  await withProject({ ...Object.fromEntries(others), "index.ts": index.join("\n") }, (_, types) => {
    expect(types.get("index.ts")).toEqual(["src/b.ts", "src/c.ts", "src/f.ts", "src/g.ts"]);
  });
});

test("drawNested reports a type import of a module that is not in the graph", () => {
  const drawn = drawNested(new Map([["index.ts", []]]), new Map([["index.ts", ["src/zz.ts"]]]));

  expect(drawn).toStartWith('diagram: unresolved type import in index.ts: "src/zz.ts"');
});

test("tanglesOf reports a group of modules that import each other once, by a shortest cycle", () => {
  const graph: Graph = new Map([
    ["a", ["b"]],
    ["b", ["a", "c"]],
    ["c", ["a"]],
  ]);

  expect(tanglesOf(graph)).toEqual([{ size: 3, cycle: ["a", "b", "a"] }]);
});

test("tanglesOf reports two separate groups separately", () => {
  const graph: Graph = new Map([
    ["x", ["y"]],
    ["y", ["x"]],
    ["p", ["q"]],
    ["q", ["p"]],
  ]);

  expect(tanglesOf(graph)).toEqual([
    { size: 2, cycle: ["p", "q", "p"] },
    { size: 2, cycle: ["x", "y", "x"] },
  ]);
});

test("tanglesOf counts a module that imports itself", () => {
  expect(tanglesOf(new Map([["a", ["a"]]]))).toEqual([{ size: 1, cycle: ["a", "a"] }]);
});

test("tanglesOf reports a folder cycle even when a shorter cycle among files exists", () => {
  const graph: Graph = new Map([
    ["f/", ["w"]],
    ["w", ["x"]],
    ["x", ["f/", "y"]],
    ["y", ["x"]],
  ]);

  expect(tanglesOf(graph, (name) => name.endsWith("/"))).toEqual([{ size: 4, cycle: ["f/", "w", "x", "f/"] }]);
});

test("tanglesOf finishes on a long acyclic graph with exponentially many paths", () => {
  const name = (index: number): string => `m${String(index).padStart(2, "0")}`;
  const graph: Graph = new Map(
    Array.from({ length: 60 }, (_, index): [string, string[]] => [
      name(index),
      [index + 1, index + 2].filter((next) => next < 60).map(name),
    ]),
  );

  expect(tanglesOf(graph)).toEqual([]);
});

test("findCycles reports a cycle between folders whose files have none", () => {
  const graph: Graph = new Map([
    ["src/a/x.ts", ["src/b/y.ts"]],
    ["src/a/z.ts", []],
    ["src/b/w.ts", ["src/a/z.ts"]],
    ["src/b/y.ts", []],
  ]);

  expect(findCycles(graph)).toEqual([
    "diagram: import cycle in src/: a/ -> b/ -> a/, because a/x.ts imports b/y.ts, and b/w.ts imports a/z.ts. Move code so that the imports between these run one way.",
  ]);
});

test("findCycles reports a folder that imports its parent while the parent imports back into it", () => {
  const graph: Graph = new Map([
    ["src/types/refinement/r.ts", ["src/types/kinds.ts"]],
    ["src/types/kinds.ts", []],
    ["src/types/t.ts", ["src/types/refinement/r.ts"]],
  ]);

  expect(findCycles(graph)).toEqual([
    "diagram: import cycle between src/types/refinement/ and src/types/: src/types/refinement/r.ts imports src/types/kinds.ts, and src/types/t.ts imports src/types/refinement/r.ts. Move code so that the imports between these run one way.",
  ]);
});

test("findCycles lists a cycle of files once", () => {
  const graph: Graph = new Map([
    ["src/a.ts", ["src/b.ts"]],
    ["src/b.ts", ["src/a.ts"]],
  ]);

  expect(findCycles(graph)).toHaveLength(1);
});

test("a cycle between two files in one folder is still drawn", async () => {
  await withProject(
    {
      "index.ts": "",
      "src/a.ts": 'import { b } from "./b.ts";\nexport const a = 1;\n',
      "src/b.ts": 'import { a } from "./a.ts";\nexport const b = a;\n',
    },
    (graph, types) => {
      const svg = drawNested(graph, types);

      expect(svg).not.toStartWith("diagram:");
      expect(svg).toContain(">a.ts</text>");
      expect(svg).toContain(">b.ts</text>");
      expect(unresolvedProblem(graph)).toBeUndefined();
    },
  );
});
