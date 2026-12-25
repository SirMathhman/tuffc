import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { tuffc } from "../../main/ts/cli/tuffc.ts";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** A project folder whose entry module holds the source. */
function project(source: string): string {
  const root = mkdtempSync(join(tmpdir(), "tuffc-export-"));
  roots.push(root);
  mkdirSync(join(root, "src/main/tuff"), { recursive: true });
  writeFileSync(join(root, "src/main/tuff/Main.tuff"), source);
  return root;
}

const LIBRARY = `struct Point { x : I32, y : I32 }
out fn first(p : Point) : I32 => p.x;
out fn swap(p : Point) : Point => Point { x : p.y, y : p.x };
out fn delete(flags : [Bool; 2]) : Bool => flags[0];
fn hidden() : I32 => 1I32;
let base = 40I32;
base`;

test("TypeScript imports the out fns of the entry module and calls them", async () => {
  const root = project(LIBRARY);
  expect(await tuffc(root, [])).toEqual({ exitCode: 0, lines: ["wrote out/Main.d.ts", "wrote out/Main.js", "40"] });

  const loaded = await import(pathToFileURL(join(root, "out/Main.js")).href);
  expect(loaded.first({ x: 3, y: 4 })).toBe(3);
  expect(loaded.swap({ x: 3, y: 4 })).toEqual({ x: 4, y: 3 });
  expect(loaded["delete"]([true, false])).toBe(true);
  expect(Object.keys(loaded).sort()).toEqual(["delete", "first", "swap"]);

  const declaration = readFileSync(join(root, "out/Main.d.ts"), "utf8");
  expect(declaration).toContain("export interface Point {\n  x: number;\n  y: number;\n}");
  expect(declaration).toContain("(p: Point) => Point;");
  expect(declaration).toContain("(flags: boolean[]) => boolean;");

  // Run directly, the file is still the program.
  const ran = Bun.spawnSync([process.execPath, join(root, "out/Main.js")]);
  expect(ran.stdout.toString().trim()).toBe("40");
});

test.each([
  ["let a = 1I32;\nout fn f() : I32 => a;\n0", "comes after a top-level let"],
  ["out fn f() : I32 => 1I32;\nfn f() : I32 => 2I32;\n0", "more than once"],
  ["out fn f<T>(x : T) : T => x;\n0", "is generic"],
  ["out fn f(c : Char) : I32 => 1I32;\n0", "cannot pass"],
  ["out fn f() : Char => 'a';\n0", "cannot receive"],
  ["struct B<T> { v : T }\nout fn f(b : B<I32>) : I32 => b.v;\n0", "is generic"],
  ["struct S { c : Char }\nout fn f(s : S) : I32 => 1I32;\n0", "cannot hold"],
])("an entry that cannot be exported is refused: %s", async (source, cause) => {
  const result = await tuffc(project(source), []);
  expect(result.exitCode).toBe(1);
  expect(result.lines.join("\n")).toContain(cause);
});
