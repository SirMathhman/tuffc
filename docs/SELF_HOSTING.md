# Tuffc self-hosting blockers

As of 2026-12-25.

Tuffc cannot self-host yet. Tuff has no recursion, no recursive data types, no growable collections or owned strings, and no calls from one module into another. A compiler needs all of these. Porting even one piece is also blocked, because TypeScript cannot call a compiled Tuff function.

The code to port is about 27,000 lines (1.4 MB) of TypeScript in `src/main/ts`. A linked Tuff program may be at most 65,536 characters.

## Blockers to porting the first piece

These stop TypeScript and Tuff from working side by side.

| Blocker | Today | To remove it |
| --- | --- | --- |
| TypeScript cannot call Tuff | A compiled file only runs the program. It exports nothing. | Emit exported functions from modules. |
| `--types` covers few field types | `&Str`, slices, unions and generic structs are refused. | Define how each crosses the boundary, and convert it. |
| Interfaces with methods cannot be imported | `Result` is now methods only, so Tuff cannot use it. | Import method members from library interfaces. |
| The repo's own entry point fails | `bun run tuffc` stops on `Main.tuff`: `Ok` is not a struct. | Rewrite its `match` on `Result` once methods import. |

## Blockers to writing the compiler in Tuff

In order of how much they stop.

| Blocker | Today | To remove it |
| --- | --- | --- |
| No recursion | A function cannot call itself or a later one. The tutorial states this as design. | Allow self and mutual recursion. This is a language decision. |
| No recursive data | "The struct Node cannot hold itself", directly or through a union. | Allow indirection, such as an owned box, for syntax trees and types. |
| Modules are isolated | A module member cannot call another module, even by an imported name. Only the entry program can. | Let modules import each other's functions. |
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

1. **Export Tuff functions to TypeScript.** After this, a small leaf function can be ported and tested in place.
2. **Module imports.** Ported pieces can then use each other.
3. **Recursion, then recursive data.** The parser, checker and code writer all walk trees.
4. **Owned strings and growable collections.** Needed for the tokenizer, symbol tables and output.
5. **Source limit and check time.** These bite as ported code grows.
6. **Boundary types and method interfaces**, as each ported piece needs them.

A good first target after step 1 is a leaf that uses only numbers and structs. The tokenizer comes later, after step 4.

**Open question:** is recursion to be allowed, or must the compiler use explicit stacks? Steps 3 onward depend on the answer.

## Basis

Checked against commit `1356b64`:

- Small programs were run for recursion, recursive structs, cross-module calls, array lengths, text concatenation, host arguments and host handles.
- `bun run tuffc` was run on the repo itself.
- Limits and design statements come from `ARCHITECTURE.md`, `docs/TUTORIAL.md` and `src/main/ts`.

The list is not exhaustive. More blockers are likely to appear once a first piece is ported.
