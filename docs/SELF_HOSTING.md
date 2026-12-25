# Tuffc self-hosting blockers

As of 2026-12-25.

Tuffc cannot self-host yet. Tuff has no recursive data types and no growable collections or owned strings. A compiler needs all of these. TypeScript can call the `out fn`s of a compiled entry module, so a small piece can be ported now.

The code to port is about 27,000 lines (1.4 MB) of TypeScript in `src/main/ts`. A linked Tuff program may be at most 65,536 characters.

## Blockers to porting the first piece

These stop TypeScript and Tuff from working side by side.

| Blocker | Today | To remove it |
| --- | --- | --- |
| Only the entry module exports | TypeScript calls only the entry's `out fn`s, with numbers, booleans, arrays and structs. | Export from other modules, and pass text, as porting needs it. |
| `--types` covers few field types | `&Str`, slices, unions and generic structs are refused. | Define how each crosses the boundary, and convert it. |
| Interfaces with methods cannot be imported | `Result` is now methods only, so Tuff cannot use it. | Import method members from library interfaces. |
| The repo's own entry point fails | `bun run tuffc` stops on `Main.tuff`: `Ok` is not a struct. | Rewrite its `match` on `Result` once methods import. |

## Blockers to writing the compiler in Tuff

In order of how much they stop.

| Blocker | Today | To remove it |
| --- | --- | --- |
| No recursive data | "The struct Node cannot hold itself", directly or through a union. | Allow indirection, such as an owned box, for syntax trees and types. |
| Modules call only by full path | A member calls an earlier module's `out fn`s, such as `lib::A.a()`, but cannot import a name from it or read its values. | Let modules import each other's names. |
| Source limit | 65,536 characters for the whole linked program. | Raise it, or compile modules one at a time. |
| No growable collections | Array lengths are fixed at compile time. The TypeScript creates a `Map` or `Set` in over 300 places. | Add a list, map and set, in Tuff or through hosts. |
| No owned string | `+` on text is refused, so output JavaScript cannot be built. | Add an owned `String` with append. |
| Hosts cannot fill the gap | A host cannot take a union or a `char`. A host handle is moved on each use. | Let handles be borrowed and unions cross. |
| Check time | It doubles with each nested loop. | Give the checker near linear time. |

## Friction that does not block

Each has a workaround, but would be felt on every file:

- No `break`, `continue`, or `return;` in a `Void` function.
- Text cannot be a `match` case.
- Every addition needs a proof that it stays in range.
- Errors do not all carry a position.

## Suggested order

This order is a recommendation. Each step lets more real code move to Tuff.

1. **Module imports.** Ported pieces can then use each other.
2. **Recursive data.** The parser, checker and code writer all walk trees.
3. **Owned strings and growable collections.** Needed for the tokenizer, symbol tables and output.
4. **Source limit and check time.** These bite as ported code grows.
5. **Boundary types and method interfaces**, as each ported piece needs them.

A good first target is a leaf that uses only numbers and structs. The tokenizer comes later, after step 3.


## Basis

Checked against commit `1356b64`, except the export of functions and calls between modules, which were added later:

- Small programs were run for recursive structs, cross-module calls, array lengths, text concatenation, host arguments and host handles.
- `bun run tuffc` was run on the repo itself.
- Limits and design statements come from `ARCHITECTURE.md`, `docs/TUTORIAL.md` and `src/main/ts`.

The list is not exhaustive. More blockers are likely to appear once a first piece is ported.
