# tuffc

To install dependencies:

```bash
bun install
```

To compile and run a project, in its root:

```bash
bun run tuffc [Entry]
```

The command reads the Tuff modules under `src/main/tuff`, where `a/B.tuff` is the module `a::B`, and the native libraries at the top of `src/main/ts`, where `extern nativeLib` loads `nativeLib.ts`. It writes the compiled JavaScript of the entry module, `Main` by default, under `out/`, then runs the module. A compiled file imports only the small runtime of tuffc, in `src/main/ts/runtime`. With `--bundle`, it also writes `out/<Entry>.bundle.js`, which holds that runtime and runs without the project. With `--types`, it writes `out/types/<Module>.ts` for the structs that the modules of the program declare with `out struct`, one `export interface` per struct, so TypeScript code can name them.

TypeScript can call the fns that the entry module marks `out`:

```
// src/main/tuff/Main.tuff
out fn first(xs : [I32; 2]) : I32 => xs[0];
0
```

```ts
import { first } from "../out/Main.js";

first([3, 4]); // 3
```

The command writes `out/<Entry>.d.ts` beside the compiled file, so the import is typed. Importing the file does not run the program. An `out fn` comes before the first top-level `let`, so it uses only its parameters and other fns. It takes and gives numbers, booleans, arrays, and structs of these, and may give `Void`. Nothing checks what TypeScript passes, so pass only values of the declared Tuff types: whole numbers in range, and arrays of the declared length. A failed check in a call is thrown as an `Error`.

Running a project, or a compiled file, runs its TypeScript with full access to your machine, so run only code you trust.

To type check:

```bash
bun check
```

Run `bun run lint` to find problems in the code. It runs `bun run lint:eslint`, which uses `tuffc.eslint.config.js`, and `bun run lint:circular`, which fails on any import cycle. Run `bun fmt` to format it.

Run `bun run test` to run the tests with coverage. It fails if the run takes 10 seconds or more, and the cycle check in `bun run lint:circular` fails at 5 seconds. Plain `bun test` has no such limit.

This project was created using `bun init` in bun v1.5.0. [Bun](https://bun.com) is a fast all-in-one JavaScript runtime.
