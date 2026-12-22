import { expect, test } from "bun:test";
import { ESLint } from "eslint";

/** Lints one TypeScript snippet with the project config, and returns the rule IDs it reports. */
async function ruleIdsFor(code: string): Promise<readonly (string | null)[]> {
  const eslint = new ESLint({
    cwd: process.cwd(),
    overrideConfigFile: "tuffc.eslint.config.js",
  });
  const [result] = await eslint.lintText(code, {
    filePath: "tests/lint/escapes.test.ts",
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
  ["// @ts-ignore\nconst ignored = 1;", "@typescript-eslint/ban-ts-comment"],
  [
    "// @ts-expect-error\nconst expected = 1;",
    "@typescript-eslint/ban-ts-comment",
  ],
])("the lint config reports %p with %p", async (code, ruleId) => {
  expect(await ruleIdsFor(code)).toContain(ruleId);
});
