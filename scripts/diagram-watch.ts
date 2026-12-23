// Regenerates diagrams/modules.svg whenever a file under src/main/ts/ or src/index.ts changes.
import { spawnSync } from "node:child_process";
import { watch } from "node:fs";

const DEBOUNCE_MS = 300;
let timer: ReturnType<typeof setTimeout> | undefined;

function regenerate(): void {
  const result = spawnSync("bun", ["run", "diagram"], { stdio: "inherit", shell: true });
  console.log(
    result.status === 0
      ? "diagram updated"
      : `diagram failed with exit code ${result.status}`,
  );
}

function schedule(): void {
  if (timer !== undefined) clearTimeout(timer);

  timer = setTimeout(regenerate, DEBOUNCE_MS);
}

regenerate();
watch("src/main/ts", { recursive: true }, schedule);
watch("src/index.ts", schedule);

console.log("watching src/main/ts/ and src/index.ts; press Ctrl+C to stop");
