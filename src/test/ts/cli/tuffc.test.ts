import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { tuffc } from "../../../main/ts/cli/tuffc.ts";
import { InterpretTuffReason } from "../../../main/ts/core/diagnostics/diagnostic.ts";
import { err } from "../../../main/ts/core/diagnostics/result.ts";
import { runEmitted } from "../../../main/ts/interpret/emitted.ts";
import { tooDeep } from "../../../main/ts/core/syntax/nesting.ts";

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
  "src/main/tuff/Main.tuff": "let { extern base } = extern nativeLib;\nextern fn base() : I32;\nbase() + lib::Math.double(21I32)",
  "src/main/tuff/lib/Math.tuff": "out fn double(x : I32) : I32 => x * 2;",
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
  const root = project({ "src/main/tuff/Main.tuff": "let mut x = 1; while (x > 0) { x = 1; } x" });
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

test("a compiled body from another runtime is a diagnostic, and is not run", () => {
  const result = runEmitted("1", {}, () => err(tooDeep("", "the body ran")), "stale");
  expect(result).toMatchObject({ ok: false, error: { reason: InterpretTuffReason.BackendMismatch } });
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
