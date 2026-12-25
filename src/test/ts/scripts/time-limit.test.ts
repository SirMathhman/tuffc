import { expect, test } from "bun:test";

interface Limited {
  readonly code: number | null;
  readonly errors: string;
}

/** Runs a script under the limit of seconds, and gives its exit code and what the time limit printed. */
function limited(seconds: string, script: string): Limited {
  const ran = Bun.spawnSync([process.execPath, "scripts/time-limit.ts", seconds, process.execPath, "-e", script]);
  return { code: ran.exitCode, errors: ran.stderr.toString() };
}

test("a command within its time limit keeps its exit code", () => {
  expect(limited("4", "process.exit(3)")).toEqual({ code: 3, errors: "" });
});

test("a command past its time limit is stopped and fails", () => {
  const ran = limited("0.5", "await Bun.sleep(30000)");
  expect(ran.code).toBe(1);
  expect(ran.errors).toContain("still running after its limit of 0.5 seconds");
});

test("a time limit with no command is refused", () => {
  const ran = Bun.spawnSync([process.execPath, "scripts/time-limit.ts", "10"]);
  expect(ran.exitCode).toBe(2);
  expect(ran.stderr.toString()).toContain("a command are both required");
});
