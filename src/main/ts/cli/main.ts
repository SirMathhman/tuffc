// The entry point of the tuffc command, run in the root of a project.
import { tuffc } from "./tuffc.ts";

const { exitCode, lines } = await tuffc(process.cwd(), process.argv.slice(2));
for (const line of lines) {
  if (exitCode === 0) console.log(line);
  else console.error(line);
}

process.exitCode = exitCode;
