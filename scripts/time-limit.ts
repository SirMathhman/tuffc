// Runs a command under a time limit: bun scripts/time-limit.ts SECONDS PROGRAM [ARGS...]. The command keeps this terminal and
// its own exit code. Past the limit it is stopped, together with every process it started, and this fails.
const [limit = "", ...command] = process.argv.slice(2);
const seconds = Number(limit);

if (!(seconds > 0) || command.length === 0) {
  console.error(
    `time-limit: cannot run with the arguments ${JSON.stringify(process.argv.slice(2))}, because a limit above 0 and a command are both required. ` +
      "Write them as: bun scripts/time-limit.ts SECONDS PROGRAM [ARGS...], such as bun scripts/time-limit.ts 10 bun test.",
  );
  process.exit(2);
}

const child = Bun.spawn(command, { stdio: ["inherit", "inherit", "inherit"] });
let late = false;
const timer = setTimeout(() => {
  late = true;
  // On Windows a kill reaches only the process itself, and its workers would run on.
  if (process.platform === "win32") Bun.spawnSync(["taskkill", "/PID", String(child.pid), "/T", "/F"], { stdio: ["ignore", "ignore", "ignore"] });
  else child.kill("SIGKILL");
}, seconds * 1000);

const code = await child.exited;
clearTimeout(timer);

if (late) {
  console.error(
    `time-limit: "${command.join(" ")}" was stopped, because it was still running after its limit of ${seconds} seconds. ` +
      "Make it faster: find the slow part, such as with bun --cpu-prof or bun test --reporter=junit, or close other programs that load this machine.",
  );
}

process.exit(late ? 1 : code);
