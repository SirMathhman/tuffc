// Rebuilds the tuffc bundle whenever a file under src/main/ changes.
import { spawnSync } from "node:child_process";
import { watch } from "node:fs";

const DEBOUNCE_MS = 300;
let timer: ReturnType<typeof setTimeout> | undefined;

function rebuild(): void {
  const result = spawnSync("bun", ["src/main/ts/cli/main.ts", "--bundle"], { stdio: "inherit", shell: true });
  console.log(
    result.status === 0
      ? "bundle updated"
      : `bundle failed with exit code ${result.status}; the error printed above says what failed`,
  );
}

function schedule(): void {
  if (timer !== undefined) clearTimeout(timer);

  timer = setTimeout(rebuild, DEBOUNCE_MS);
}

rebuild();
watch("src/main", { recursive: true }, schedule);

console.log("watching src/main/ for changes; press Ctrl+C to stop");
