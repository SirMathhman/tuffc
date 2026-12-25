// Runs a command under a time limit: bun scripts/time-limit.ts SECONDS PROGRAM [ARGS...]. The command keeps this terminal and
// its own exit code. Past the limit it is stopped, together with every process it started, and this fails.
const [limit = "", ...command] = process.argv.slice(2);
const seconds = Number(limit);
/** The longest limit a timer holds, in seconds: past it, the timer would fire at once. */
const LONGEST = 2147483;

if (!(seconds > 0 && seconds <= LONGEST) || command.length === 0) {
  console.error(
    `time-limit: cannot run with the arguments ${JSON.stringify(process.argv.slice(2))}, because a limit above 0 and at most ${LONGEST} seconds and a command are both required. ` +
      "Write them as: bun scripts/time-limit.ts SECONDS PROGRAM [ARGS...], such as bun scripts/time-limit.ts 10 bun test.",
  );
  process.exit(2);
}

const [program = ""] = command;

if (Bun.which(program) === null) {
  console.error(
    `time-limit: cannot run "${program}" from the command "${command.join(" ")}", because no program of that name is on the PATH or at that path. ` +
      "Correct its spelling, install it, or write its full path.",
  );
  process.exit(2);
}

// Outside Windows the command leads its own process group, so that one signal reaches every process it started.
const grouped = process.platform !== "win32";
const child = Bun.spawn(command, { stdio: ["inherit", "inherit", "inherit"], detached: grouped });

/** Signals the command and every process it started. */
function stop(signal: NodeJS.Signals): void {
  if (child.exitCode !== null) return;
  // On Windows a kill reaches only the process itself, and its workers would run on.
  if (grouped) process.kill(-child.pid, signal);
  else Bun.spawnSync(["taskkill", "/PID", String(child.pid), "/T", "/F"], { stdio: ["ignore", "ignore", "ignore"] });
}

// A command in its own group no longer gets Ctrl+C from the terminal, so the signal is passed on to it.
const forwarded: readonly NodeJS.Signals[] = ["SIGINT", "SIGTERM"];
if (grouped) for (const signal of forwarded) process.on(signal, () => stop(signal));

let late = false;
const timer = setTimeout(() => {
  late = true;
  stop("SIGKILL");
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
