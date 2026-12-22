import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { problem, readGraph, type Graph } from "../../scripts/diagram-graph.ts";
import { layout, rowsOf } from "../../scripts/diagram-layout.ts";
import { draw } from "../../scripts/diagram-svg.ts";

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
    const graph = await readGraph(root);

    expect(problem(graph, rowsOf(graph))).toStartWith('diagram: unresolved import in index.ts: "src/a"');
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
