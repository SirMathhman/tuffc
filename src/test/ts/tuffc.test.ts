import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { tuffc } from "../../main/ts/cli/tuffc.ts";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** A project folder holding the files, each under its path from the root. */
function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "tuffc-"));
  roots.push(root);
  mkdirSync(join(root, "src/main/tuff"), { recursive: true });
  mkdirSync(join(root, "src/main/ts"), { recursive: true });
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }

  return root;
}

const EXAMPLE = {
  "src/main/tuff/Main.tuff": "let { extern base } = extern nativeLib;\nextern fn base() : I32;\nlib::Math.plusFortyTwo(base())",
  "src/main/tuff/lib/Math.tuff": "out fn plusFortyTwo(b : I32) : I32 => { if (b >= 0I32 && b <= 2147483605I32) { b + 42I32 } else 0I32 };",
  "src/main/ts/nativeLib.ts": "export function base(): number { return 58; }",
};

/** What running a compiled file prints, and the code it exits with. */
function runFile(root: string, path: string): [number, string] {
  const ran = Bun.spawnSync([process.execPath, join(root, path)]);
  return [ran.exitCode ?? -1, `${ran.stdout}${ran.stderr}`.trim()];
}

test("tuffc runs Main and writes JavaScript that gives the same result", async () => {
  const root = project(EXAMPLE);
  expect(await tuffc(root, [])).toEqual({ exitCode: 0, lines: ["wrote out/Main.js", "100"] });
  expect(runFile(root, "out/Main.js")).toEqual([0, "100"]);
});

test("tuffc imports a native library in a folder by its path", async () => {
  const root = project({
    "src/main/tuff/Main.tuff": "let { extern base } = extern cli::lib;\nextern fn base() : I32;\nbase()",
    "src/main/ts/cli/lib.ts": "export function base(): number { return 7; }",
  });
  expect(await tuffc(root, [])).toEqual({ exitCode: 0, lines: ["wrote out/Main.js", "7"] });
  expect(runFile(root, "out/Main.js")).toEqual([0, "7"]);
});

test("tuffc takes the name of another entry module", async () => {
  const root = project({ ...EXAMPLE, "src/main/tuff/app/Start.tuff": "7" });
  expect(await tuffc(root, ["app::Start"])).toEqual({ exitCode: 0, lines: ["wrote out/app/Start.js", "7"] });
  expect(runFile(root, "out/app/Start.js")).toEqual([0, "7"]);
});

test("a bundle runs on its own, once copied out of the project", async () => {
  const root = project(EXAMPLE);
  expect(await tuffc(root, ["--bundle"])).toEqual({ exitCode: 0, lines: ["wrote out/Main.js", "wrote out/Main.bundle.js", "100"] });

  const copy = mkdtempSync(join(tmpdir(), "tuffc-copy-"));
  roots.push(copy);
  writeFileSync(join(copy, "Main.bundle.js"), readFileSync(join(root, "out/Main.bundle.js")));
  const ran = Bun.spawnSync([process.execPath, join(copy, "Main.bundle.js")]);
  expect([ran.exitCode, ran.stdout.toString().trim()]).toEqual([0, "100"]);
});

test("a compiled file that fails prints the diagnostic and a failing exit code", async () => {
  const root = project({ "src/main/tuff/Main.tuff": "let mut n = 9007199254740991; n + 1" });
  expect((await tuffc(root, [])).exitCode).toBe(1);
  const [exitCode, output] = runFile(root, "out/Main.js");
  expect(exitCode).toBe(1);
  expect(output).toContain("interpretTuff failed");
});

test.each([
  [{ "src/main/tuff/Main.tuff": "missing" }, "missing"],
  [{ "src/main/tuff/Other.tuff": "1" }, "Main"],
])("tuffc reports %p", async (files, cause) => {
  const result = await tuffc(project(files), []);
  expect(result.exitCode).toBe(1);
  expect(result.lines.join("\n")).toContain(cause);
});

test("tuffc reports a root without the Tuff folder", async () => {
  const result = await tuffc(join(tmpdir(), "tuffc-no-such-project"), []);
  expect(result.exitCode).toBe(1);
  expect(result.lines.join("\n")).toContain("src/main/tuff");
});

test("tuffc runs a project that has no native folder", async () => {
  const root = mkdtempSync(join(tmpdir(), "tuffc-"));
  roots.push(root);
  mkdirSync(join(root, "src/main/tuff"), { recursive: true });
  writeFileSync(join(root, "src/main/tuff/Main.tuff"), "1 + 2");
  expect(await tuffc(root, [])).toEqual({ exitCode: 0, lines: ["wrote out/Main.js", "3"] });
});

test("a bundle that cannot be written is a diagnostic, never a thrown error", async () => {
  const root = project(EXAMPLE);
  mkdirSync(join(root, "out/Main.bundle.js"), { recursive: true });
  const result = await tuffc(root, ["--bundle"]);
  expect(result.exitCode).toBe(1);
  expect(result.lines.join("\n")).toContain("the bundle");
});

test("tuffc refuses an option it does not know", async () => {
  const result = await tuffc(project(EXAMPLE), ["--bundel"]);
  expect(result.exitCode).toBe(1);
  expect(result.lines.join("\n")).toContain("--bundel");
});

test("a bundle holds no TypeScript transpiler", async () => {
  const root = project(EXAMPLE);
  expect((await tuffc(root, ["--bundle"])).exitCode).toBe(0);

  const bundle = readFileSync(join(root, "out/Main.bundle.js"), "utf8");
  expect(bundle).not.toContain("transpileModule");
  expect(bundle.length).toBeLessThan(1_000_000);
});

test("--types writes a TypeScript interface for each struct that a module declares", async () => {
  const root = project({
    "src/main/tuff/Geo.tuff": "out struct Pt {\n  x: I32,\n  ok: Bool\n}\n\nout fn origin(): Pt => Pt { x: 4, ok: true };",
    "src/main/tuff/Main.tuff": "let { Pt, origin } = Geo;\norigin().x",
  });
  expect(await tuffc(root, ["--types"])).toEqual({ exitCode: 0, lines: ["wrote out/types/Geo.ts", "wrote out/Main.js", "4"] });
  expect(readFileSync(join(root, "out/types/Geo.ts"), "utf8")).toContain("export interface Pt {\n  x: number;\n  ok: boolean;\n}");
});

test("--types refuses a struct field that TypeScript has no declaration for, and names the field", async () => {
  const root = project({
    "src/main/tuff/Geo.tuff": 'out struct Pt {\n  label: &Str\n}\n\nout fn origin(): Pt => Pt { label: "o" };',
    "src/main/tuff/Main.tuff": "let { Pt, origin } = Geo;\n1",
  });
  const result = await tuffc(root, ["--types"]);
  expect(result.exitCode).toBe(1);
  expect(result.lines[0]).toContain('the field "label" of the struct "Pt" in the module "Geo" has a type that TypeScript has no declaration for');
});

test("--types writes the declarations of a module in a folder under its path", async () => {
  const root = project({
    "src/main/tuff/lib/Geo.tuff": "out struct Pt {\n  x: I32\n}\n\nout fn origin(): Pt => Pt { x: 4 };",
    "src/main/tuff/Main.tuff": "lib::Geo.origin().x",
  });
  expect(await tuffc(root, ["--types"])).toEqual({ exitCode: 0, lines: ["wrote out/types/lib/Geo.ts", "wrote out/Main.js", "4"] });
  expect(readFileSync(join(root, "out/types/lib/Geo.ts"), "utf8")).toContain("export interface Pt {\n  x: number;\n}");
});

test("--types keeps two modules of one name in different folders apart", async () => {
  const root = project({
    "src/main/tuff/a/B.tuff": "out struct Pt {\n  x: I32\n}\n\nout fn make(): Pt => Pt { x: 1 };",
    "src/main/tuff/b/B.tuff": "out struct Pt {\n  x: I32\n}\n\nout fn make(): Pt => Pt { x: 2 };",
    "src/main/tuff/Main.tuff": "let { Pt } = b::B;\na::B.make().x",
  });
  const result = await tuffc(root, ["--types"]);
  expect(result.exitCode).toBe(0);
  expect(result.lines.slice(-1)).toEqual(["1"]);
  expect(readFileSync(join(root, "out/types/a/B.ts"), "utf8")).toContain("export interface Pt");
  expect(readFileSync(join(root, "out/types/b/B.ts"), "utf8")).toContain("export interface Pt");
});

test("--types refuses a field whose struct another module declares under the same name", async () => {
  const root = project({
    "src/main/tuff/A.tuff": "out struct Pt {\n  x: I32\n}",
    "src/main/tuff/Geo.tuff": "out struct Pt {\n  y: I32\n}\n\nout struct Box {\n  p: A::Pt\n}",
    "src/main/tuff/Main.tuff": "let { Pt } = A;\nlet { Box } = Geo;\n1",
  });
  const result = await tuffc(root, ["--types"]);
  expect(result.exitCode).toBe(1);
  expect(result.lines[0]).toContain('the field "p" of the struct "Box" in the module "Geo" has a type that TypeScript has no declaration for');
});

test("--types declares 64-bit fields as bigint and an owned array as an array of its element", async () => {
  const root = project({
    "src/main/tuff/Geo.tuff": "out struct Big {\n  a: U64,\n  b: USize,\n  c: [I32; 2]\n}",
    "src/main/tuff/Main.tuff": "let { Big } = Geo;\n1",
  });
  expect(await tuffc(root, ["--types"])).toEqual({ exitCode: 0, lines: ["wrote out/types/Geo.ts", "wrote out/Main.js", "1"] });
  expect(readFileSync(join(root, "out/types/Geo.ts"), "utf8")).toContain("export interface Big {\n  a: bigint;\n  b: bigint;\n  c: number[];\n}");
});

test("--types refuses a generic struct, which a declaration does not take yet", async () => {
  const root = project({
    "src/main/tuff/Geo.tuff": "out struct Box<T> {\n  v: T\n}",
    "src/main/tuff/Main.tuff": "let { Box } = Geo;\n1",
  });
  const result = await tuffc(root, ["--types"]);
  expect(result.exitCode).toBe(1);
  expect(result.lines[0]).toContain('the struct "Box" in the module "Geo" has type parameters');
});
