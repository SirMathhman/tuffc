import { expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";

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

test("a command that does not exist is reported, not thrown", () => {
  const ran = Bun.spawnSync([process.execPath, "scripts/time-limit.ts", "10", "no-such-program"]);
  expect(ran.exitCode).toBe(2);
  expect(ran.stderr.toString()).toContain('time-limit: cannot run "no-such-program"');
});

test.each(["Infinity", "1e10", "0", "ten"])("the limit %s is refused", (seconds) => {
  expect(limited(seconds, "process.exit(0)").code).toBe(2);
});

test("a command past its time limit takes the processes it started with it", async () => {
  const marker = join(tmpdir(), `time-limit-${crypto.randomUUID()}`);
  const grandchild = `await Bun.sleep(1500); await Bun.write(${JSON.stringify(marker)}, "alive")`;
  const parent = `Bun.spawn([process.execPath, "-e", ${JSON.stringify(grandchild)}]); await Bun.sleep(30000)`;
  expect(limited("0.5", parent).code).toBe(1);
  await Bun.sleep(2000);
  expect(await Bun.file(marker).exists()).toBe(false);
});
