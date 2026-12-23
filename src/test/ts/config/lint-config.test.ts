import { expect, test } from "bun:test";
import { ESLint } from "eslint";

const PADDING = "@stylistic/padding-line-between-statements";

/** Lints one TypeScript snippet with the project config, and returns the rule IDs it reports. */
async function ruleIdsFor(code: string): Promise<readonly (string | null)[]> {
  const eslint = new ESLint({
    cwd: process.cwd(),
    overrideConfigFile: "tuffc.eslint.config.js",
  });
  // The snippet replaces this file's text. The file is named so the type-aware parser accepts it.
  const [result] = await eslint.lintText(code, {
    filePath: "src/test/ts/config/lint-config.test.ts",
  });
  return (result?.messages ?? []).map((message) => message.ruleId);
}

test.each([
  ["1 as number", "no-restricted-syntax"],
  [
    "const probe: number | undefined = 1; const q = probe!;",
    "no-restricted-syntax",
  ],
  ["const angle = <number>1;", "no-restricted-syntax"],
  ["const anything: any = 1;", "no-restricted-syntax"],
  ['let foo: "test" = "test";', "no-restricted-syntax"],
  ["type A = `x`;", "no-restricted-syntax"],
  ["// @ts-ignore\nconst ignored = 1;", "@typescript-eslint/ban-ts-comment"],
  [
    "// @ts-expect-error\nconst expected = 1;",
    "@typescript-eslint/ban-ts-comment",
  ],
])("the lint config reports %p with %p", async (code, ruleId) => {
  expect(await ruleIdsFor(code)).toContain(ruleId);
});

interface PackageJson {
  readonly scripts: Readonly<Record<string, string>>;
}

test("the lint script runs lint:circular through bun run", async () => {
  const pkg: PackageJson = await Bun.file("package.json").json();
  expect(pkg.scripts.lint).toContain("bun run lint:circular");
});

test("padding requires a blank line after if before a non-control statement", async () => {
  expect(await ruleIdsFor("if (a) {}\nconst x = 1;")).toContain(PADDING);
});

test("padding accepts a blank line after if before a non-control statement", async () => {
  expect(await ruleIdsFor("if (a) {}\n\nconst x = 1;")).not.toContain(PADDING);
});

test("padding does not require a blank line between if and if", async () => {
  expect(await ruleIdsFor("if (a) {}\nif (b) {}")).not.toContain(PADDING);
});

test("padding does not require a blank line between for and while", async () => {
  expect(await ruleIdsFor("for (;;) {}\nwhile (a) {}")).not.toContain(PADDING);
});

test("max-lines-per-function reports a function longer than 100 lines", async () => {
  const body = Array.from({ length: 101 }, (_, i) => `  const v${i} = ${i};`);
  const code = ["function f() {", ...body, "}"].join("\n");
  expect(await ruleIdsFor(code)).toContain("max-lines-per-function");
});

test("max-lines reports a file longer than 500 lines", async () => {
  const code = Array.from(
    { length: 501 },
    (_, i) => `const v${i} = ${i};`,
  ).join("\n");
  expect(await ruleIdsFor(code)).toContain("max-lines");
});
