import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { tuffc } from "../../main/ts/cli/tuffc.ts";

/** The native library of every project. */
const LIB = 'export function host(): void {}\nexport function say(): void { console.log("effect"); }';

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
  mkdirSync(join(root, "src/main/ts"), { recursive: true });
  writeFileSync(join(root, "src/main/ts/lib.ts"), LIB);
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

/** Compiles the project and imports the compiled entry. */
async function imported(root: string): Promise<Record<string, (...args: unknown[]) => unknown>> {
  const result = await tuffc(root, []);
  expect(result.exitCode).toBe(0);

  return await import(pathToFileURL(join(root, "out/Main.js")).href);
}

const CHECKED = `struct P { mut x : I32, flags : [U8; 2] }
out fn last(a : [I32; 3]) : I32 => a[2];
out fn id(a : U8) : U8 => a;
out fn wide(a : U64) : U64 => a;
out fn div(a : U32, b : U32 != 0) : U32 => a / b;
out fn change(p : P) : I32 => { let mut q = p; q.x = 9I32; q.x };
out fn same(p : P) : P => p;
0`;

test("a call from TypeScript is checked against the declared types", async () => {
  const loaded = await imported(project(CHECKED));
  const call = (name: string, ...args: unknown[]) => () => loaded[name]?.(...args);

  expect(call("last", [1])).toThrow('the argument "a" is an array of 1');
  for (const bad of [3.5, "x", undefined, 256, -1]) expect(call("id", bad)).toThrow('the argument "a"');

  expect(call("wide", -1n)).toThrow("outside the range of u64");
  expect(call("wide", 5)).toThrow("a bigint for u64");
  expect(call("div", 1, 0)).toThrow('in a call of the exported fn "div", the argument "b" is 0, where a value != 0');
  expect(call("same", { x: 1, flags: [1, 300] })).toThrow('"p.flags[1]"');
  expect(call("same", Object.create({ x: 1, flags: [1, 2] }))).toThrow('"p.x" is undefined');
  expect(loaded.div?.(9, 3)).toBe(3);

  const thrown = ((): unknown => {
    try {
      return call("id", 256)();
    } catch (error) {
      return error;
    }
  })();
  expect(thrown).toHaveProperty("reason", "overflow");
});

test("a call changes no value of the caller, and its result is a copy", async () => {
  const loaded = await imported(project(CHECKED));
  const given = { x: 1, flags: [1, 2] };
  expect(loaded.change?.(given)).toBe(9);
  expect(given).toEqual({ x: 1, flags: [1, 2] });

  const returned = loaded.same?.(given);
  expect(returned).toEqual(given);
  expect(returned).not.toBe(given);
});

test.each([
  ["struct S { v : I32 }\nfn drop(S.this) : Void => {};\nout fn f(s : S) : I32 => 1I32;\n0", "has a drop"],
  ["struct S { v : I32 }\nfn drop(S.this) : Void => {};\nout fn f() : S => S { v : 1 };\n0", "has a drop"],
  ["struct S { v : I32 }\nstruct T { s : S }\nfn drop(S.this) : Void => {};\nout fn f(t : T) : I32 => 1I32;\n0", "has a drop"],
  ["let { extern host } = extern lib;\nextern fn host() : Void;\nhost();\nout fn f() : I32 => 1I32;\n0", "a statement that runs"],
  ["let [a, b] = [1I32, 2I32];\nout fn f() : I32 => 1I32;\n0", "a statement that runs"],
  ["while (false) {}\nout fn f() : I32 => 1I32;\n0", "a statement that runs"],
  ["module M { out let mut n = 0I32; }\nout fn f() : I32 => 1I32;\n0", "a top-level let"],
  ["struct string { v : I32 }\nout fn f(s : string) : I32 => s.v;\n0", "TypeScript reserves"],
  ["out fn then() : I32 => 1I32;\n0", "a promise"],
])("an export that would be unsound or invalid is refused: %s", async (source, cause) => {
  const result = await tuffc(project(source), []);
  expect(result.exitCode).toBe(1);
  expect(result.lines.join("\n")).toContain(cause);
});

test("a file run directly runs each effect once", async () => {
  const root = project("let { extern say } = extern lib;\nextern fn say() : Void;\nout fn f() : I32 => 1I32;\nsay();\n0");
  await tuffc(root, []);
  const ran = Bun.spawnSync([process.execPath, join(root, "out/Main.js")]);
  expect(ran.stdout.toString().trim().split(/\s+/)).toEqual(["effect", "0"]);
});

test("a generated declaration is valid TypeScript", async () => {
  const root = project("struct P { delete : I32 }\nout fn f(new : I32, function : P) : P => function;\nout fn delete() : Void => {};\n0");
  expect((await tuffc(root, [])).exitCode).toBe(0);
  const compiler = join(import.meta.dir, "../../../node_modules/typescript/bin/tsc");
  const checked = Bun.spawnSync([process.execPath, compiler, "--noEmit", "--strict", join(root, "out/Main.d.ts")]);
  expect([checked.exitCode, checked.stdout.toString()]).toEqual([0, ""]);
});

test("a compile without exports removes the .d.ts file of an earlier one", async () => {
  const root = project("out fn f() : I32 => 1I32;\n0");
  await tuffc(root, []);
  expect(existsSync(join(root, "out/Main.d.ts"))).toBe(true);
  writeFileSync(join(root, "src/main/tuff/Main.tuff"), "0");
  await tuffc(root, []);
  expect(existsSync(join(root, "out/Main.d.ts"))).toBe(false);
});
