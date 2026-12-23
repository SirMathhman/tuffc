import { expect, test } from "bun:test";
import { ESLint } from "eslint";

const RULE = "functional/type-declaration-immutability";

// An array member is mutable, so the rule reports it on every run.
const SNIPPET = "interface Holder { items: string[]; }\n";

interface Verdict {
  readonly ruleId: string | null;
  readonly line: number;
  readonly message: string;
}

/** A fresh lint with the immutability rule on, which the project config leaves off. */
function ruleOn(): ESLint {
  return new ESLint({
    cwd: process.cwd(),
    overrideConfigFile: "tuffc.eslint.config.js",
    overrideConfig: { rules: { [RULE]: "error" } },
  });
}

async function verdictOf(eslint: ESLint): Promise<readonly Verdict[]> {
  const [result] = await eslint.lintText(SNIPPET, {
    filePath: "src/test/ts/config/immutability-verdict.test.ts",
  });
  return (result?.messages ?? []).map((message) => ({
    ruleId: message.ruleId,
    line: message.line,
    message: message.message,
  }));
}

test("the immutability verdict is the same on two runs over one file", async () => {
  // bun test sets NODE_ENV to "test", which turns off the rule's global cache. Set it to
  // another value so both runs take the cached path that a real lint run takes.
  const saved = process.env["NODE_ENV"];
  process.env["NODE_ENV"] = "development";
  try {
    const first = await verdictOf(ruleOn());
    const second = await verdictOf(ruleOn());

    expect(first.some((verdict) => verdict.ruleId === RULE)).toBe(true);
    expect(second).toEqual(first);
  } finally {
    process.env["NODE_ENV"] = saved;
  }
});
