# Helpers used by compiled code

Compiled Tuff code has no fixed helper library. Each compile builds three arrays of closures, one entry per place in the program that needs one, plus one shared return marker.

The JavaScript only fixes the control flow: blocks, `if`, loops, functions and error propagation. Every operation on a value runs inside a helper, so a compiled file cannot run without recompiling the source. The example in `src/main/tuff` needs 21 operation helpers, 2 call helpers and 3 library helpers.

This describes the code as of commit 919ae2d.

## The four parameters of `program()`

| Parameter | Holds | Called as | Result |
| --- | --- | --- | --- |
| `$` | Operation closures, each one step on values | `$[n](values)` | `Result<Value>` |
| `$call` | One closure per compiled call site of a declared fn | `$call[n](body, args)` | `Result<Value>` |
| `$lib` | One closure per construct that the runtime library builds | `$lib[n](parts)` | `Result<Value>` |
| `$returning` | The `RETURNING` marker, which carries a `return` out of a helper | compared with `result.error` | |

After every call the code checks `ok` and returns the failure at once.

## Helpers by construct

Paths are under `src/main/ts/compile/`, and the runtime they call is under `src/main/ts/core/`.

### `$` operations

| Used for | What the helper does | Runtime functions | Emitted in |
| --- | --- | --- | --- |
| Literals, text | Returns a value built at compile time | `evaluate` | `emit.ts` |
| Binary operators, `!`, `&&`, `\|\|` | Applies the operator, tests for short circuit | `applyBinary`, `applyNot`, `compareText`, `scalarOperands`, `shortCircuits` | `emit.ts` |
| `is` and pattern tests | Tests a type or a pattern | `matchesType`, `matchesPattern` | `emit.ts` |
| Name reads | Reads a slot, marks moves | `valueOf`, `markMoved` | `emit.ts` |
| Block, `if` and `yield` results | Gives the result its sized type | `sizedValue` | `emit.ts`, `emit-statements.ts` |
| Conditions | Checks that the value is a truth value | `conditionTruth` | `emit-statements.ts` |
| `let`, mutable assignment | Fits the type, stores the cell | `fitKind`, `annotate`, `runAssign` | `emit-statements.ts` |
| Statements, loops | Spends a step, enforces the loop limit, walks elements | `spendStep`, `loopLimit` | `emitter.ts`, `emit-statements.ts` |
| `return`, end of a body | Stores the returned value, or passes the result on | `RETURNING` | `emit-statements.ts` |
| Call of a fn value | Checks the arity and calls it | `cell.call` | `calls/emit-call.ts` |
| `extern fn` | Calls the host, or replays the interpreter's call | `evaluateHost`, `replayHost` | `emit.ts` |
| Drops | Runs the `drop` of a value | `invokeDrop`, `dropCell` | `drops/emit-drops.ts` |

### `$call` calls

`callOfFn` in `calls/emit-values.ts` builds all of them. It checks the call depth, types each argument into the fn's slots, runs the body, drops owned parameters and types the result.

### `$lib` constructs

| Construct | Runtime function | Emitted in |
| --- | --- | --- |
| Array literal, repeat, annotated array | `evaluateArray`, `evaluateRepeat`, `evaluateAnnotatedArray` | `emit-library.ts` |
| Index and field access | `evaluateAccess` | `emit-library.ts` |
| Reference, dereference | `evaluateRef`, `evaluateDeref` | `emit-library.ts` |
| Struct literal | `evaluateStruct` | `emit-library.ts` |
| Assignment to an element, a dereference or an immutable name | `runAssignElement`, `runAssignDeref`, `runAssign` | `emit-statements.ts` |
| `match`, pattern `let` | `evaluateMatch`, `runLetPattern` | `emit-patterns.ts` |
| `this`, method declaration, method call | `thisValue`, `evaluateMethodCall` | `calls/emit-methods.ts` |
| Lambda, fn used as a value | `lambdaValue`, `fnValueOf` | `calls/emit-values.ts` |

## What standalone output would need

A standalone file has to replace each closure with code or data that can be written to disk. The closures hold four kinds of compile-time state:

| State held | Used by | Replacement needed |
| --- | --- | --- |
| Only the source text, for error messages | Operators, conditions, step spending | Import a runtime function and pass literal arguments |
| Slot numbers and type information | Name reads, `let`, calls, drops | Write the slots and types into the file as data |
| AST nodes | All `$lib` constructs, which reuse the interpreter's evaluators | Serialize the nodes, or emit JavaScript for each construct |
| Interpreter evaluation at run time | Drop bodies, some method receivers | Compile these too, or ship the interpreter |

The first two groups are mechanical. The last two are most of the work, because `$lib` shares its behavior with the interpreter through the AST.
