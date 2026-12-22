# tuffc

To install dependencies:

```bash
bun install
```

To run:

```bash
bun run index.ts
```

To type check:

```bash
bun check
```

Run `bun run lint` to find problems in the code. It runs `bun lint` and `bun run lint:eslint`, which uses `tuffc.eslint.config.js`. Run `bun fmt` to format it.

This project was created using `bun init` in bun v1.5.0. [Bun](https://bun.com) is a fast all-in-one JavaScript runtime.
