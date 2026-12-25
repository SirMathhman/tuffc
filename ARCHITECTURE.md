# Architecture: tuffc

Tuffc is an interpreter and a compiler for the Tuff language. The language itself is described in [the tutorial](docs/TUTORIAL.md); this document describes the two programs and the `tuffc` command over them. It has five parts:

- [Definitions](#definitions): the terms of the interpreter.
- [Invariants](#invariants): the rules the code must always hold.
- [Structure](#structure): the modules and the direction of their dependencies.
- [Potential Problems](#potential-problems): known risks and limits.
- [Future Work](#future-work): what is still to be done.

## Definitions

### Running a program

- **Source text:** the string a Tuff program is written as. It is untrusted: it may come from a user file, a network client, or a model.
- **Interpreter:** the function from source text to a value, which walks the syntax tree.
- **Compiler:** the second function from source text to a value. It emits plain JavaScript from the syntax tree and the kinds the check recorded, and runs it.
- **Entry point:** `interpretTuff` takes the source, the host functions, and the program's arguments. It runs the interpreter and the compiler, and returns a value only when both agree.
- **Replay:** the compiled run is given what each call of a host function returned during the interpreter's run, as a snapshot taken at the return, so a host function runs once. It also makes the calls of its functions that the host made, in the same order.
- **Public entry:** the module that exports the public API and nothing else.
- **Result:** a value or an error, as one TypeScript interface with no key that tells the two apart, so that a `.tuff` file can name it. It is read through its methods: `andThen`, `map`, `mapErr`, `match`, `ifPresent`, `ifPresentOrElse`, `ifErr`, `orElse`, `isOk` and `isErr`. Every stage and the public entry return one, and tuffc throws nothing of its own. Only what a host throws, exhaustion of the machine, and the diagnostic of a function that a host calls after the run has ended reach the caller as throws, as does the diagnostic of a fn that a compiled file [exports](#exports-to-typescript). A boolean value becomes 1 or 0, and a char its byte.
- **Diagnostic:** an error value with four parts: what the error is, its context (input and location), why it occurred, and how to fix it. It is the only way the interpreter reports failure.
- **Position:** where in a source a diagnostic arose, written `line L, column C`, both counted from 1.
- **Snippet:** the line at a position, with carets under the token there.

### The command

- **Command:** `tuffc`, run at a project root with the name of an entry module, `Main` when none is given.
- **Project:** Tuff modules under `src/main/tuff`, where `a/B.tuff` is the module `a::B`, and native libraries as the `.ts` files anywhere under `src/main/ts`, where `cli/tuffc.ts` is the library `cli::tuffc`.
- **Compiled file:** the JavaScript the command writes under `out/`. It holds the compiled program and the scripts of the libraries it imports.
- **Bundle:** what `--bundle` writes beside a compiled file: that file and everything it imports, so it runs without the project.
- **TypeScript export:** an `out fn` at the top level of the entry module, which the compiled file gives as an ES export. It is not the [export](#source-modules) of a source module. See [Exports to TypeScript](#exports-to-typescript).
- **Runtime:** `runtime/`, the only part of tuffc a compiled file imports: the checks the program calls and its run.
- **Declaration:** a TypeScript file that describes what crosses to TypeScript: the `.d.ts` beside a compiled file with exports, and what `--types` writes under `out/types/` for the structs a module declares with `out struct`, as `out/types/Geo.ts` for `Geo` and `out/types/a/B.ts` for `a::B`. Each struct is an `export interface`. See [Type declarations](#type-declarations).

### Source modules

- **Source module:** a source text given under a name, such as `lib::Main`. It is not the Tuff construct `module M { ... this }`, defined under [Names and structs](#names-and-structs), though linking makes each reached one into such a construct.
- **Module set:** the map from names to source texts that the caller gives.
- **Folder:** each part of a module name before the last. It is linked as a namespace, so `a::b::C` is the module `C` in `b` in `a`.
- **Entry module:** the source module a run starts from, named by the caller. Its source is the program that ends the linked text.
- **Export:** an `out` member of a source module, written bare, without a `module` or `namespace` around it. Another module reads or calls it by path and member, as in `src::Lib.x` or `src::Lib.get()`. An exported type is named by path alone, as in `src::Lib::Item`.
- **Reach:** a source module reaches another when it names it, itself or through others.
- **Linked program:** the one source text made of the reached modules and then the entry's source.
- **Native library:** TypeScript the caller gives under a name, run as a CommonJS module. Its `module.exports` is the host object of its functions.
- **Native import:** `let { extern get } = extern nativeLib;`, which takes the function `get` from a library. An `extern fn get` after it in the same block gives the Tuff signature. The host name is `nativeLib::get`. A library's name may be a path, as in `extern cli::tuffc`, and a path after `extern` never names a source module.
- **Imported type:** `let { extern Container } = extern nativeLib;`, where `Container` is an exported interface of the library. It is a struct with the interface's fields, and needs no declaration. A field of the type `true` or `false` is a `Bool` that takes only that value.

### Values

- **Sized type:** an integer type with a fixed range and a literal suffix, such as `U8` or `USize`. `USize` and `ISize` are 64 bits wide on every host.
- **Refinement:** a comparison with a literal that the values of an integer type satisfy, such as `!= 0` in `I32 != 0`. It is written after the type of a let, a struct field, or a parameter, or after the type of an `is` test.
- **Char:** one byte of UTF-8 text. It is compared, and it is not a number.
- **Text:** `Str[L]`, `L` bytes of UTF-8 that behave as an array of Char and are a type of their own. `&Str` is text of any length, and the literal `"hi"` is a `&Str[2]`.
- **Global text:** `&global Str`, text that a host returns, which lives for the whole run. `global` is written only in the return type of an extern fn. Its result is a `&Str` to every later pass.
- **Copy type:** a number, a boolean, a char, a reference, a struct declared `copy`, or a type parameter bounded by `copy` or `Int`. Reading one leaves its name usable. An `&` or `&mut` function value is copied too. An array is copy when its elements are copy, as in Rust, and is then copied in full on each read. An array with a `&mut` element at any depth is not copy, as in Rust. Any other array, struct, or function value moves.

### Ownership

- **Drop:** what ends a value when its owner is done with it: a struct's `fn drop(T.this) : Void`, or the fn that an owned type names. It runs once on each value.
- **Owned type:** `type A = B drop f;`, where `B` is an array or a struct that is not `copy` and `f` takes a `B`. `A` and `B` hold the same data and fit each other's places. `f` ends the values of `A`.
- **Owned chain:** the owned types a struct or array type is, most specific first. Type checks ignore it.
- **Lexical drop:** a struct's own drop, chosen by what is declared where the owner is.
- **Owned drop:** an owned type's drop, found by its declaration from anywhere in the run.
- **Owner and view:** a name that drops its value is an owner. A name that only reads a value another holds, such as a loop element or a pattern name over a value that was not moved, is a view.
- **Drop family:** the drops one static type may run: those of a struct and its owned types, of the arrays, or of each member of a union.

### Names and structs

- **Path:** names joined by `::`, such as `Foo::get`, that reach an `out` member of a namespace (a fn, type, struct, namespace, or module) or a method of a struct-fn. It is one token, so no declaration can take one.
- **Struct-fn:** a fn whose body ends in `this`. It builds a struct of its members, and its `out fn`s are the methods of that struct. It may have type parameters.
- **Private member:** a `let`, parameter, or fn of a struct-fn that is not `out` and that a method uses. It is a field or method that only the methods of that struct type reach.
- **Contract:** a named list of method signatures. `type NAME satisfies CONTRACT;` states that the struct of a struct-fn has them.
- **Contract object:** `List<I32>(&x)` or `List<I32>(&mut x)`, a reference to a value whose type satisfies the contract, with the type forgotten. It borrows and never owns. It is written `List<I32>` when made from `&`, and `mut List<I32>` from `&mut`.
- **Slice:** `&[T]` or `&mut [T]`, a reference to part of an array, or to a whole array of any length. A range borrow, `&a[1..3]`, makes one, with the end excluded and either end optional.
- **Module:** a singleton. `module M { ... this }` builds one struct value, held under the name `M`.
- **Exported type:** `out struct`, `out copy struct`, or `out type` written directly in a module's body. It is named `M::Name`, or taken by a pattern, as in `let { Name } = M;`.

## Invariants

### Code

- Dependencies run one way: command and public entry, interpreter, diagnostics. No layer imports from one above it.
- Tuff source text is parsed, never executed as code. The only JavaScript run is what the compiler emits and the [native libraries](#native-libraries) the caller gives.
- Every diagnostic carries all four parts. It names what it found as the source writes it, a whole word or number and never its first character, and source its fix suggests parses and would remove the error.
- The grammar consumes every token. Input with leftover tokens is rejected whole, never partly evaluated.
- `src/main/ts/` has no classes and no thrown exceptions.
- Types are declared, never asserted: object type literals, `as` and angle-bracket assertions, `x!`, `any`, `@ts-ignore`, `@ts-expect-error`, and string literal types are banned.
- A blank line follows each `if`, `while`, and `for` statement unless the next statement is also one of them.

Lint enforces the last three.

### The two backends

- Emitted code holds only names the compiler makes, calls of the runtime, and literals. A name or string that the source or the caller gives appears only as the JSON of a string value, never as code.
- `interpretTuff` returns the interpreter's result only when the compiled code gives the same number, having made the same host calls, or fails with the same reason. Otherwise it returns a `backend-mismatch` diagnostic.
- Every program the front end accepts is compiled, or refused with a diagnostic. It is never run by the interpreter alone.
- The front end runs once, and both sides read the tree it gives.
- A host function runs once for each call. A replayed call of another fn or with other arguments is a mismatch.
- A function that crosses is replayed both ways. The two runs number each one in the order it crosses, so a number names the same function in both. What a callback or a host throws, caught by a host or not, is replayed as a throw.
- A handle of an extern type is compared by which one it is, in every direction, and is never copied.
- Only calls made before the program ends are compared.
- A replayed result is what the host returned at that call, whatever the host or the program changes later.
- A fault inside tuffc, in either run, is an `internal-error`, never a throw. One predicate tells exhaustion of the machine, by its message and not by `RangeError` alone, from every other error.
- Seeded tests generate programs, order-sensitive drops included, and fail on any `backend-mismatch`.

#### Compiled files

- A compiled file runs on `runtime/` alone, which imports nothing of tuffc but the reasons. It holds no parser, checker, or interpreter.
- It fails where the interpreter fails, with the same reason, and with its own message.
- Its code imports each native function and calls it directly, once for each call, with no interpreter to agree with.
- Writing a compiled file runs no native library.

#### What compiled code must keep

- A fn, a fn value, and a drop body see the fns visible where they were declared, never a later fn of the same name.
- Drops run in the interpreter's order on every way out of a block, loop, or call.
- The size of the emitted code grows linearly with the source. A generic fn is written once for each set of type arguments, and a program has at most 256 such instances.
- The tag of a union member depends only on its type, so widening a union changes no value.

### Source modules

- The public functions take code only from the text the caller gives. A module name is a key of the module set, never a file path or a URL, and nothing is read from disk or the network to find one. Only the command reads files, and only from the project's two source folders.
- A name is looked up only among the set's own keys, so no inherited property such as `constructor` is a module.
- An entry name that is not a key is an `unknown-module` diagnostic.
- A source module that no run reaches is never read, so it changes no result.
- A source module's text stays inside the module it is linked as. It cannot close that block and declare anything beside it.
- The source limit holds for the text a run reads, and is applied before that text is scanned.
- Modules that reach each other are a `module-cycle` diagnostic. A valid set is rejected as `module-layout` only when no order of its folder blocks exists, or a folder and a module share a name.

### Native libraries

- The only TypeScript run is what the caller of `interpretAndCompileTuffModules` gives as libraries, or the libraries of the project the command runs in, which a compiled file carries with it. No text from a module set is, and a module can name only a library that was given.
- A program that does not pass the front end runs no library.
- Every import is resolved before the program starts, and each library is run once for each call.
- In a module set, every extern fn takes its function from a native import in scope. The import comes first, and each imported function has a signature. The parser alone decides this.
- An imported interface is one struct type for the whole program, however many modules and blocks import it. Its name is in scope only where it is imported.
- A field that takes one value holds it in every struct that Tuff builds: the literal writes that value itself, nothing assigns the field, and a type argument does not change it. A struct that a host returns is trusted, like every host value.
- Importing never changes the program text, so every position in a diagnostic is one of the source the caller gave.
- An interface that no struct can hold is refused by a diagnostic that names the library, the interface, and the part: a field whose type has no Tuff form, a name that Tuff cannot write, a second declaration of the interface, or nesting past the limit.
- Reading a library for its types runs none of it.
- For the interpreter, `module.exports` is the host object. Only its own functions are taken, and each is called with it as `this`. A compiled file instead imports each function by name from the library's file, with no loader of its own.
- A library that the interpreter cannot parse, run, or take an export from is a diagnostic.

### Recursion

- A fn or out fn may call itself. Adjacent fn declarations with different names form a run, in which each fn may call any fn of the run, earlier or later. Any other statement, or a repeated name, ends the run. Out fns that are adjacent form a run the same way, for methods.
- A fn called ahead of its place, from itself or a later member of its run, must declare its return type. An inferred one is refused with a diagnostic that names the fn and asks for its return type.
- A fn with a drop, a drop itself, a host body, and a method value do not recur. A `drop` takes its value once, so a recursive one would end it twice.
- The checker finds each run once and records it. The move check, the interpreter and the compiler look the run up by its first statement, so each sees the same run.
- Recursion that never ends is not caught. The run ends when the host stack is full, as the host's error.

### Type declarations

- A declaration is written for each struct that a module the entry reaches declares with `out struct`, and for no other module. The program is checked first, so a declaration describes only a program that checks.
- A struct is identified by its declaration, never by its name. A field whose struct another module declares is refused, even when that module's struct has the same name.
- A field takes the TypeScript type of its checked kind: a number of up to 32 bits or a plain number as `number`, a 64-bit sized type as `bigint`, a `Bool` as `boolean`, an owned array as `T[]`, and a struct the same module declares by its interface name.
- Any other field, such as a reference, slice, union, char, fn, or a struct of another module, is refused by a `type-declaration` diagnostic that names the module, the struct, and the field. A generic struct is refused as a whole. No file is written for a refused module.
- A declared number is a JavaScript number at run time, and a declared bigint a bigint, because compiled code keeps each sized value in range with the same kind the declaration names.
- A struct with a private field is refused, since a TypeScript value built to the interface would lack a field that the struct's methods read.

### Exports to TypeScript

![How a call from TypeScript reaches an exported fn](diagrams/exports.svg)

A compiled file is a program when run and a library when imported. TypeScript is not checked by Tuff, so each exported fn is a trust boundary: what the checker proved about its parameters holds only if the boundary establishes it.

- Only the `out fn`s at the top level of the entry module are exported, under their own names.
- Every exported signature is one that TypeScript can hold and the boundary can check: numbers, booleans, Void results, and structs and arrays of these.
- An entry that cannot be exported exactly is refused, and no file is written.
- The files a compile writes agree: a `.d.ts` stands beside a compiled file only when that compile exports fns.

#### Loading

- Importing a compiled file runs no statement of the program and calls no host function. Only declarations stand ahead of the last exported fn, in the entry and in every module it reaches, and anything else is refused.
- A file run as a program runs the program once, and loads nothing first.

#### Values at the boundary

- Each argument is checked against its declared type before the fn runs: shape, range, whole number, `bigint` for 64 bits, array length, and refinement.
- An aggregate is copied on the way in, so the fn owns its value and never changes the caller's. No result shares a value that a later call reads.
- A type that carries a drop, at any depth, is refused, since TypeScript would run no drop.
- A failed check is an `Error` that holds the diagnostic and its reason, and names the fn and the argument.
- A declaration is valid TypeScript for every entry that compiles. A name TypeScript reserves is renamed where only a label, and refused where it cannot be.

### Limits

- Source text is at most 65,536 characters, checked before it is scanned.
- Source nests at most 1024 levels, counted on brackets before parsing and on the tree after it.
- No source overflows the host stack while it is read, checked, or written as JavaScript.
- A run has no limit on loop runs, statements, calls, or call depth, since a program such as a server runs forever. Running out of stack or memory depends on the machine, not on whether the program is correct, so it is not caught: the host's error reaches the caller.
- `too-deep` is reported only for the depth of source. A fault inside tuffc is reported as one.

### Positions

- No message shows a character index. `locate`, in `core/diagnostics/locate.ts`, is the one place that turns an index into a position and a snippet. A token's place among the tokens is turned into its index by one helper of the parser, so the two numbers are never confused.
- A cause holds its position within its sentence. The snippet is a field of the diagnostic, and ends the message, so no sentence is broken by it.
- A position is one in the text the caller wrote. In a linked program the linker marks where each module's source starts, and the position is counted from that mark and names the module. Linking moves no character of a line.
- A snippet shows at most 40 characters of its line on each side, and no control or format character.

### Checking

- The language rules in [the tutorial](docs/TUTORIAL.md) are checked before the program runs wherever the kinds are known.
- One compatibility relation decides every place that accepts a type.
- The checker's passes over the program are the only writers of what later passes read. A query of a kind, as the move check makes, records nothing.
- `match` cases and `if` branches that give different structs give their union.
- The parser resolves type aliases, so no check sees an alias name.

#### Names and modules

- A namespace holds declarations only, is not a value, and lets code outside reach only its `out` members. Member names clash exactly where they would at the top level. The parser resolves paths to types, and each semantic pass checks or runs the body in its own scope. One helper builds a path, and one lists the members a pass exports under it, so no pass can miss a kind of member.
- A module is built exactly once: no source can call its constructor, rebind its name, or move its value out of it. Its functions are `out fn`s, each with an implicit `&mut` receiver, and any other `fn` is rejected. The parser lowers a module to a hidden constructor and one binding. A let pattern whose value is a module is marked as one, so the checks read its fields and methods in place and never move it. This holds wherever it is declared, and a path reaches an `out` module exactly as a name reaches a top-level one: the same reads, writes, calls, and diagnostics.
- A module's exported types are names only: they add no field to its value. A pattern takes just the names it lists, and its `&` or `&mut` applies to the values alone. A module passes its types on through a namespace that exports it. An owned type with a `drop` is not exported.
- A struct taken under another name is the same type, and a diagnostic about it suggests only a name that is in scope.
- No `let`, parameter, or other binding takes the name of a module in scope, so a name the parser reads as a module is never a local value.

#### Calls between modules

A module's out fn sees each module declared before its own, only as the receiver of a call. Source modules do the same by path, `lib::A.a()`. Declaration order keeps the calls between modules free of cycles.

- A method uses another module in no other way: it reads no field, takes no reference or value of it, gives it nothing to keep, and calls no method that gives a reference to it.
- The checker records on each method the modules that a call of it reads and changes, through the methods it calls too. No later pass works this out again.
- A call applies that record however the method is reached: by name, through a reference, or inside a closure. A way of reaching it that cannot apply the record, such as a function value or a contract, refuses the method.
- A module takes the modules it calls when it is built, and keeps them. A later build of the same declaration, as in a recursive fn, changes no earlier one.
- Both backends give a method its modules the same way, in generic bodies too.

#### Generics and soundness

- Generic struct arguments replace parameters before any check runs, and an instance of a generic struct-fn takes its fields and methods from the one check of its body. A generic function body is checked once, with each type parameter opaque.
- The borrow checks are conservative: they may reject a safe program, never accept an unsafe one.
- Out fn bodies are checked after their struct is known. A fn without a return type is therefore checked twice: once to find its struct, then with the out fn bodies. A nested such fn is skipped in the first pass, so nesting cost grows linearly.

### Numbers

- One list in the syntax layer names each sized type's suffix, and one table there, `SUFFIX_RANGES`, gives each its range. `types/base/kinds.ts` maps each suffix to its kind. The tokenizer, the reserved names, the kinds, and every message read them, and none spells a suffix from a kind's name.
- `TYPE::MAX` and `TYPE::MIN`, for any sized type's suffix, such as `I32::MAX`, are that type's largest and smallest values. The parser gives each as a literal with the type's suffix, so the checker, the run, and the compiler need no rule for them.
- A sized type's suffix, such as `I32`, is a reserved word, so no name can be bound to it, and `I32::MAX` cannot be bound, assigned, or shadowed. A `match` case may be `I32::MAX`, as any literal may.
- Integers are computed as `bigint`, so a sized value is exact through its whole range. A plain number stays within the safe integer range.
- A plain literal that the checker gives a sized type is evaluated in that type, so its range is the type's own.
- A program whose result cannot be held exactly by the public entry's `number` gets a diagnostic. It is never rounded.
- The checker decides a program's exit before the run. It takes a Number, a Boolean (1 or 0), a Char (its code), a Void (0), or an 8, 16, or 32-bit integer, or a union of those, and refuses a 64-bit or `USize`/`ISize` value (including a length), a struct, an array, a reference, and a value whose kind it cannot tell. A compiled file returns that number directly, so no run-time conversion remains.

### Moves and copies

- One predicate in the borrow checker decides whether a read moves. Every consumer of a value goes through it: lets, arguments, receivers, patterns, literals, and a bare `this`.
- One predicate says which types are copied. The move check and the bound check of a call both ask it, so they cannot disagree.
- `copy` belongs to the declaration. Every struct type built from it, including each generic instance and namespace path, keeps it.
- A `copy` struct's fields are copy types, checked where it is declared. It is valid wherever a struct is, including in a namespace.
- The run copies every aggregate it reads, so each copy has its own `mut` fields.
- A `*` reads a copy of the value its chain reaches, as in Rust, and writes a whole copy array or copy struct through `&mut`. A `*` that would move a value out of its reference, such as a non-copy struct or a `&mut`, a whole write of a non-copy aggregate through `*`, and a `*` on a value that is not a reference are refused before the run, in unrun branches too. A `!` on a reference is refused the same way. The compiler writes no run-time check for either, so a `*` or `!` it cannot write is a tuffc fault and the program is not written.

### Drop

- Each struct and each owned type has its own drop, chosen by the receiver's declaration, never by the spelling of its name. A fn named `drop` that takes a value by value in any other shape is an error, as is one for an owned type. A `copy` struct has none.
- A let, a name a pattern binds over a value it takes, or a by-value parameter or receiver owns its value, the parameters of methods and closures included. The value is dropped after the last use of the name, where a reference, fn, or closure that holds the name counts as a use until the block ends. A method value whose receiver is by value owns it as a call by name does.
- A move hands the drop to the new owner, including a move through a bare `this`. Assigning to an owner drops the old value, and the name owns the new one.

#### One owner

- A value with a drop has one owner. Nothing makes a second one: not a read through a reference or a view, not a method, generic fn, or closure body, and not a part read from an `if`, `match`, block, `*r`, or `this.name`.
- Only an owner runs a drop. Source cannot call `drop`. A drop's receiver is a view, so its body cannot move it on.
- Where a value is dropped is decided before running. The run only tracks whether a move on the taken path has passed ownership on. A move on some paths only leaves the drop in place for the others, and the borrow checker counts both.

### Dropping what a value holds

- A dropped value runs its own drop, then drops its fields, last declared first, or its elements, last first. A value without a drop of its own drops what it holds too.
- A part that moved out is marked on its cell and skipped. Assigning over a part drops the value it held.
- A pattern that takes a value apart drops at once what no name takes. A value no place holds ends where it is finished with: a discarded result with its statement, a temporary once a part is read from it, a temporary array with its loop. A `return` or `yield` drops what was already built for an expression it abandons, a temporary whose index it leaves included, and what a `match` case owns.
- No part is moved out of a value that has its own drop, by access or by destructuring, however late the drop is declared.
- Method and closure bodies see the same struct drops as the place that declares them.

### Owned types

![How a value gets its drop and how the borrow check sees it](diagrams/drop-resolution.svg)

- An owned type is declared together with its drop, so no value of one is ever without it, and it cannot have two.
- An owned type is declared at the top level, so its drop names one set of bindings for the whole run.
- A generic owned type drops every instance, and takes its type arguments from the value it ends.
- Owned chains choose drops and nothing else. `==`, receiver fns, and every type check come from the base.
- A value takes a longer chain where a more specific owned type is declared, and never loses one.
- A fn named after `drop` ends what it takes: its parameters are not owned, so the base's drop does not run, also when source calls it.
- The parser turns the declaration into a fn that passes the value, as its base type, to the fn named after `drop`. Every pass treats it as any other fn.

### Drop effects

- A drop is a call that every pass sees: its writes, stores, and moves are borrow-checked and count toward the mode of the fn or closure that owns the value.
- The borrow checker binds drops late. Each point that ends a value, assignment over an old value included, records "runs the drops of this family", in the flow and in the summary of the fn or method, whether or not a drop is declared yet.
- The record is expanded where it happens and again at each call, with every drop declared by then. An owned drop stays in the flow after its block ends, since a value can take it out.
- A call of a generic fn also ends, copies, and takes parts of the families its type parameters can reach, through fields and elements. A call of a method does what its body records. A call of a function value, whose body is unknown, expands every owned drop.
- A copy out of a reference or a view, and a part moved out, are recorded the same way, and are errors once the family has a drop.

#### Taken names and bodies

- A summary also records the outer names its body moves, whether or not a drop is declared yet, and passes on those of the fns it calls, closures included. Each call moves them again once their values have a drop, so only one call may take each. Such a fn cannot be a value, and a closure, drop, or method cannot take one.
- A method that gives back a field, and a receiver taken by value from behind a reference, are copies, and are recorded as copies.
- A closure body is walked as a fn body is, so its moves, copies, and ended values are all recorded.

### Loops

- A `for` loop borrows the place it iterates, down to the name it starts from, for every run of the body. The body cannot write it, move it, or borrow it with `&mut`, directly, through a call, or through a reference that reaches it. A write through a reference is a write to each place it may reach.
- The loop variable is read-only, and borrows whatever the elements borrow.
- A holder the borrow checker makes for itself is never a name in scope, so no `this` or lookup can reach it.

### Yield

- `yield` leaves the nearest block written in braces, a fn body included. The program itself is not braced, so a `yield` outside all braces is rejected.
- Every yield of a block and its final value have one kind, joined as the branches of an `if` are.
- A yield is a second way out of its block, and every pass treats it as one. The borrow checker carries what each way out moved, stored, borrowed, read, wrote, and dropped to the end of its block, and nothing after a yield flows from it.
- A yielded value is checked like a final value: it cannot borrow from a scope it leaves.
- A block drops every value it still owns when a yield leaves it, however the yielded value was computed from them. Only a move passes ownership on.
- Running a statement returns how it completed, carried on or yielded with a value. No scope holds a flag to be polled.

### Return

- `return` leaves the named fn body that holds it, an out fn included, from inside any blocks and operands, so the rest of the body does not run. It is refused at the top level, in a closure, and in a fn that ends in `this`.
- The borrow checker keeps a returning path as an exit until the end of the fn body, where its moves, loans, and accesses join. A yield's exit ends at its braced block. Each statement that leaves has one exit, so checking does not grow with the number of branches or loop walks, and each exit holds the drops it runs.
- The value is kept in a slot of the fn call, and the return gives a shared error value that unwinds through the evaluator. Each block on the way drops what it owns, last declared first, as a yield does, and a call whose argument returns drops the arguments it has already taken. Only the call takes the value, so no other pass sees the signal.
- The checker gathers the returns of each body with the body's final value. A declared result checks each return against it, and an inferred one is the join of all of them, which must have one type.

### Break and continue

- `break;` leaves the nearest `while` or `for` whose body holds it, and `continue;` ends that run of its body. Each acts from inside any blocks and operands, and takes no value and no label. A loop's condition or iterable is not its body, and the body of a fn or closure is apart from the loops around it.
- Each ends the run of the body as a yield ends a block: every value owned inside the loop body is dropped on the way, and a temporary array of the loop ends with it.
- After a `continue` a `while` tests its condition, and a `for` takes its next element.
- In the borrow checker a break is an exit that joins the flow after its loop, and never the next run of the body. A continue is an exit that joins the end of the run, so it reaches the next run and, through that, the flow after the loop.
- An `if` with no `else` whose then-branch ends in either word narrows the rest of its statement list.

### Exits and joins

`yield`, `return`, `break`, and `continue` differ only in where their paths end up.

- One join makes the flow after any two paths: statement and expression `if`, `match`, loops, and exits. It is built in one place that names every part of a flow, so none can be left out, and a path that has left adds nothing to what follows.
- Whether a `break` or `continue` may stand somewhere is known from the names the checker passes down, not from state beside them. A kind query carries no such marks, so it accepts the exits that the check accepted.
- A kind query of the borrow check that is refused takes the kind the check recorded for the expression. With neither, it is an `internal-error`, so no rule is ever skipped for want of a kind.

### Adopted sized types

- A plain-number binding that is ever assigned a sized value has that one type for its whole life. Assigning it two sized types is an error, wherever the assignments are.
- The checker decides this per declaration, never per name, so a shadowing binding is separate. It records each adoption on its `let`, and checks the program again until no `let` records a new one.
- The run reads the record at the `let`, so a value never changes type while running.
- No value is checked as a sized type and then computed as a plain number. A shared reference to a plain array that is passed as sized refers to a sized copy.

### Refinements

- A refinement is part of a written type, never of a kind. A refined value has the kind of its base type, so it fits wherever that type does.
- Only a parameter, or a let or struct field that is not `mut`, takes a refinement, on an integer type. Nothing assigns it again, so checking the value once is enough. An `out` parameter takes none yet.
- The bound of a refinement is a constant: plain numbers and the base type's own `MAX` and `MIN`, joined by `+` and `-`. The parser folds it, in exact integers, to one number, so no later pass sees the expression. Any other operator is refused by a message that names the two it takes.
- The folded bound is in the range of its base type, wherever it is written, checked even where no value ever reaches it. A term or a partial sum may leave the range.
- An `is` test with a refinement is true only when the value has the type and satisfies the comparison.
- A refinement written where none is allowed gets a diagnostic that says so.
- The run checks the value again wherever it annotates it: at a let, at a parameter, and at a field of a struct literal. A host's result is not checked. Compiled code checks at the same places, and neither side reads what the checker tracked. A compiled fn does not check a parameter again, since every Tuff call of it is proven, so a call from TypeScript is checked at the [boundary](#values-at-the-boundary).
- A kind query of the borrow check reports no refinement problem, since it has no tracked refinements. See [Exits and joins](#exits-and-joins).

#### Refined parameters

- Every call that the checker resolves to a signature checks each argument for a refined parameter: plain, path, receiver, method, generic, module, and extern calls.
- The body of a fn or method holds the refinement of its parameters, as it holds that of a refined let.
- A fn or method with a refined parameter is not a value, since a call of a function value knows only kinds and would check nothing.
- A contract states no refinement, so a method with a refined parameter satisfies no contract method. A call through a contract would skip the check.

#### Which values a refinement takes

- The checker takes a number literal that satisfies the refinement, or a name whose refinement implies it. A plain value is refused, even one that would satisfy it.
- Each value a struct literal gives a refined field is checked as the value of a refined let is.
- A read of a refined field gives a plain value.
- Every value the let or field can get is checked: each result of an `if`, `match`, or block, and each `yield` that leaves one of those blocks.
- The checker keeps the refinement of each refined let under its name, not in a kind. Every new binding of the name drops it.
- A name written inside a block, or bound by a `match` case, gives no outer refinement, since it may shadow an outer name.
- One refinement implies another when every value of the base type that it keeps, the other keeps too. So `!= 0` on an unsigned type implies `> 0`.
- A name may hold several refinements, one from each test that reached it. It goes where any one of them implies the wanted one.

#### Narrowing

- The condition of an `if` refines a name of a sized integer type that is not `mut`, since nothing assigns it again. The `if` may be a statement or an expression, the value of a refined let included.
- The then-branch takes what the condition says: a comparison of the name with a constant of its type, on either side, or an `is` test with a refinement of its type.
- The else-branch takes the complement of a comparison. A failed `is` test says nothing about the value.
- `&&` gives the then-branch both sides, `||` gives the else-branch both complements, and `!` swaps the branches.
- A union name is narrowed to a member first, and then refined. An `is` test with a refinement narrows only the then-branch, since a failed test may still leave that member.
- After an `if` statement with no `else` whose then-branch ends in `return` or `yield`, the rest of its statement list takes the else-branch's narrowing, of refinements and of union names that are not `mut`. Both leave that list, so none of it runs when the condition holds, and the narrowing ends with the list.
- Narrowing changes only the kind a name holds. The name keeps its marks and its place among the names, so an outer name never joins a fn's locals, and a bare `this` takes the declared type of a narrowed name.

#### Divisors

- The right operand of `/` must be proven not to be 0 before the run: a literal that is not 0, or a name whose refinement implies `!= 0`, including one narrowed by an `if` when the name is not `mut`. Any other divisor is a static `division-by-zero`. Compiled code does not check a division for zero, since no divisor reaches it unproven. The evaluator's own guard reports an `internal-error`, since only a fault of tuffc can reach it.

#### Arithmetic proofs

- Every `+`, `-`, and `*` of a sized integer type, compound forms included, must be proven to stay between the type's `MIN` and `MAX` before the run. A `/` must be proven not to overflow, which only `MIN / -1` can do. An unproven one is a static `overflow`. Plain numbers take no proof.
- Unary `-` takes one operand, so it binds tighter than `*`: `-a * b` is `(0 - a) * b`, and `-(a * b)` is written with parentheses. It is `0 - x` in the checker, and a literal such as `-3` is folded into the literal. `-I32::MIN` is refused. On an unsigned type the proof passes only for a value known to be 0, so `-1U8` is refused.
- The ranges of the operands may prove it: a literal, a name's refinements, a nested operation, and a let that is not `mut`, which keeps the range of its initializer. That range is read by this proof only, and satisfies no written refinement. A plain number's range proves a sized operation only when it lies within that type.
- A condition on two names that are not `mut` may prove a sum or difference: `a <= T::MAX - b` bounds a sum above, and `a >= T::MIN + b` bounds a difference below. A product needs bounds on both names. The right operand of `&&` is checked under the narrowing of its left operand, and the right operand of `||` under the complement of it. A constant expression, such as `I32::MAX - 42I32`, proves what the literal `2147483605I32` does: one function gives the value of a constant to every narrowing, so a condition and a written refinement take the same bounds. Unlike a written bound, a condition runs, so no partial sum of it may overflow.
- A new binding of either name drops what a condition told of the pair.
- The first bullet applies to every sized type, so arithmetic on values of a type parameter, `T : Int`, is the one exception still open. It has no `MAX` to compare with, and the run checks it until the Future Work item for it is done.

#### Plain numbers

The checker keeps a range for every plain number: a literal is itself, arithmetic combines its operands, an `if`, `match`, or block covers every value that can leave it, and a `let` that is not `mut` keeps the range of its initializer. Anything else is the whole safe range. A range is never narrower than the values the run can give, since checks are dropped and members chosen on its word.

- Arithmetic whose range lies within the safe integer range is written with no check. Arithmetic whose range lies wholly outside it is refused. The rest keeps the run's check.
- A union takes a plain number only when exactly one sized member holds any of the range, and that member holds all of it. No compiled code picks a member.
- Choosing the member is part of accepting a type, so one relation applies it to every place that takes a value: lets, assignments, arguments, results of fns, methods, and closures, fields, elements, and each element of an array.
- A plain number the checker has not ranged counts as the whole safe range. The compiler refusing a member choice is a fault of tuffc, never the first report of a user's mistake.

#### Indexes

Every element read, write, or borrow, of an array or a slice, is proven in range before the run. Neither backend has a bounds check, so this proof is what keeps a compiled program inside its arrays. An access it cannot prove is refused.

- An index is in range from 0 up to, not including, the length. Each end of a range is from 0 to the length, and the start is at most the end.
- A literal proves an index against a length, and so does a name whose refinement implies it. A negative literal proves nothing.
- A name that an `if` narrows by `i < NAME.length`, or by the complement of `i >= NAME.length`, is below that length when `i` is not `mut`.
- An array takes its length from its type. An array whose length is unknown is refused.

##### Slice lengths

A slice's type gives no length, so the checker keeps the fewest elements a name can have:

- from a comparison of `NAME.length` with a literal, in the branch where it holds, or after a branch that leaves;
- from a `let` that is not `mut`, whose value is an array, a range with literal ends, or a name whose length is known.

The fact holds only while the name keeps its length: the name is not `mut`, and is not a reference to a reference. A shadowing name drops it. Whatever could give a slice another length must end the fact.

The evaluator keeps its own range test only to report a proof that was wrong, as an internal fault.

### Receivers

- A receiver may have any type, including a generic struct or a union alias such as `Option<T>`, written `T.this`, `&T.this`, or `&mut T.this`. Every place that reads that form builds the same name. An `out fn` and a type share one scanner of its tokens.
- A receiver is named by its type as its declaration writes it, and its body uses the same spelling.
- In the parameter list of an `out fn`, `this`, `&this`, and `&mut this` stand for the receiver of the enclosing struct-fn. They are the long forms in every later pass.
- Inside its own body a struct-fn's name is a type, also written as a receiver after `is`. A bare `this` in a method is the method's scope, never the receiver.

### Generic fns

- A type parameter may be bounded: `T : Int` takes any sized integer type, and `L : USize` takes a length, which a call gives as a type argument, as in `array.computeSum<I32, 3>()`. `copy T` takes any copy type, including a parameter bounded by `Int`, and its values are copied in the body.
- Each call checks its type arguments against the bounds. A generic body may pass its own bounded parameter to a parameter with the same bound.
- A generic fn writes its return type, unless it has a receiver or ends in `this`.
- A generic body is checked once, with each parameter opaque. A parameter bounded by `Int` takes part in arithmetic, and a plain number assigned to it adopts it.
- A length parameter is a `USize` parameter, written only where a fn's array type has a length. Any other use of it is rejected at the declaration, and two length parameters are different lengths.
- The run resolves each parameter through the type arguments of the call.
- A call that writes no type arguments takes them from the kinds of its receiver and arguments. A sized value decides a parameter before a plain number does. A parameter found only in the result must be written.
- Each argument's kind is inferred once per check of its call, so checking cost grows linearly with nesting.

### Function values

- A declared fn and a closure are values of one kind: parameter types, result, and mode. One code path runs both, with the type arguments of the scope that defined them, which replace parameters in a closure's parameter and result types too.
- The mode comes from what the body does, including through the fns it calls. A declared fn that writes an outer name is `&mut`.
- A function value borrows the outer names it uses for as long as it lives, so the borrow checker sees the loans at every holder, whatever path the call takes. One that escapes owns instead, see Returned closures.
- A function type with one parameter may be written `T => R`. An alias may name one, `type Future<T> = (T => Void) => Void;`. The result of a call can be called, `f(a)(b)`.
- A function type may give `Void`, as `() => Void` does. A function value whose annotated result is a sized type has each result fitted to that type by the checker's decision, so both backends refuse or accept the same results.

#### Closures

- A closure body is checked where it is written, by the same rules as a fn body. A braced body with no final expression gives `Void`, as a braced fn body does.
- A closure may write `Void` as its result. A braced body that is the whole body of a closure is not a block expression, so a statement may hold it, wherever the closure stands: `run(() => { hi(); });`. The parser records each such brace as it reads the closure, and no rule guesses it again from the tokens around it.
- A closure parameter written without a type takes it from the function type of the parameter the closure is passed to. The call check reads such arguments after the others, so these may give the callee's type parameters first, repeating while a closure gives a type another one needs, and records the types for the run. Where nothing gives a type, the check rejects the closure.
- `_` as a value is a placeholder. The innermost call argument that holds one, and is more than the `_` itself, is a closure with one parameter for each, so `f(o.map(_ + 1))` maps inside `f`. The parser decides this from the parsed tree, so a `_` that is a wildcard, a field, or a declared name is not one. The parameters have names no source can write, and messages call them `_`. No later pass knows about the form.

#### Returned closures

- A closure that escapes the body that makes it owns what it uses of that body: numbers and booleans are copied, and other values move in. This holds however the closure reaches the result: written there, bound by a `let`, chosen by a branch, or held in a struct or array.
- What it cannot own, it refuses: a reference to a local, a loan held by a value it takes, and a value with a drop, which nothing would run. The same holds through a type parameter, checked at each call that gives it a type.
- A name of an enclosing body, or a reference a parameter holds, stays borrowed, and the loan lasts while the closure does.

#### Async functions

- `async fn` and `.await` are syntax over continuation-passing fns. The parser writes them away, and no later pass knows about either word.
- `async fn f() : T` is `fn f() : ((T) => Void) => Void`. It returns a future: a returned closure that takes a continuation, which runs at most once. `let x = g().await; rest` calls the future `g()` with a closure of `x` that runs `rest`. A call or a name may be awaited.
- A future is an ordinary function value, so it is called once, can be stored and passed, and follows the rules of returned closures.
- The result type of an async fn is written, since its continuation takes it.
- A `return` in an async fn is refused by the parser, in its own words.
- Plain code calls a future with its continuation written out, `f(a)(done)`. Nothing runs concurrently.
- Names the parser makes for temporaries are shown in diagnostics as descriptions of what they hold.
- Async does not spread: a plain fn can take a result in a callback and return it, because a continuation that runs does so before its callee returns. Nothing makes a callee run it: one that drops or keeps the callback leaves the caller's local as it was, with no error.

#### Await placement

- `.await` ends a whole statement of the async body itself, `let x = f().await;` or `fut.await;`, so the parser can split the body there. The future may come from any call, a method call on a temporary included.
- The expression parser reads `.await` as a suffix and records its call. A statement takes the record of its own value, and a record no statement takes is a misplaced await. No rule finds an await by scanning tokens ahead.
- `.await` is always the keyword, so no member of any kind is named `await`: not a field, a `this`-fn parameter or local, or a method.

### Method values

- A method sees its own parameters, the fields of its struct, the methods declared before it, and those of its own run of out fns that declare a return type.
- The path of a method is a function value that takes the receiver first, by reference, or by value when the method takes its struct by value, whether or not the method writes its receiver out. It can be called directly, stored, or passed, wherever the struct-fn is declared, a namespace included.
- A method value runs the method itself on the referenced struct. It copies and drops none of its fields, so calling by value or by name gives one result and one set of effects.
- Its receiver is read only for the call. Its result keeps the loans of its arguments until its result type is known, see Borrow checker limits.
- A method that changes its struct has no path, so reading it as a value is an error. It is called on a value, such as `p.inc()`.

### Struct members

- A private member is visible only inside the methods of its own struct type. A method of another struct, a pattern, and a path see only `out` names. `==` rejects a struct with a private field.
- What a method uses is decided by the language's scoping, so a method's own parameter or `let` never captures an outer name that it shadows.
- A call of a sibling method is a call that every pass sees: its writes and borrows are checked, and a method that may not change its struct cannot call one that does.
- One flag says whether a method changes its struct. The checker, the run, method paths, and contracts all read it.
- A method cannot give its caller a second owner of a field, so returning a field that holds a value with a drop is refused.

### Contracts

- A type satisfies a contract only by `type NAME satisfies CONTRACT;`, written in the fn body that declares the struct-fn. It names the struct-fn's parameters as declared, and the parser accepts nothing else before `satisfies`.
- A contract is identified by its declaration, never by its name.
- A bound is met when the type states the same contract with the same type arguments, after the call's type arguments replace any parameters in them. A parameter passes its bound on, whether the call writes its type arguments or infers them.
- A contract method that takes `&mut this` allows a method that changes the struct, and a call of it counts as writing the receiver.
- The run finds the method on the struct of the argument, so a bound adds no value or table to the program.

### Contract objects

- An object is a reference whose referent is a type parameter marked as an object, so moves, loans, drops, and dispatch are those of references. Every place that rebuilds a parameter type keeps the mark.
- Nothing reached through `&` is ever changed. A method that may not change its struct sees every `&mut` that its fields hold, at any depth, as `&`, and hands none of them out.
- A call may change the value only when every reference on the way to it is `&mut`.
- An object has no value of its own: `*object` is an error, and dropping an object does nothing.
- An object type is written wherever a type is, a method's parameters and result included.

### Slices

- `[T]` has no length, so it is written only behind `&`, and no value of it is read or written as a whole.
- An array fits a slice, and a slice never fits an array of a length. This holds for joins too: two results of which one is a slice give a slice.
- An array is taken as a slice only behind the outermost reference, or behind shared ones. Anywhere a write could put a slice where an array is expected, the two are different types.
- A binding, field, or parameter declared as a slice stays one, whatever array is first given to it.
- A slice shares the cells of its array's elements.
- A slice borrows its whole array.

### Text

- A Char is only compared with a Char, ordered or for equality. No rule that takes a number takes one: arithmetic, indexes, lengths, sized types, `Int`, plain number cases, and host signatures all refuse it.
- Text is an array kind marked as text. It fits only text, and two results join only when both or neither are text.
- A kind or type made from another array, such as a slice, an instance of a length parameter, or a kind written back as a type, keeps the mark. Each is built by a constructor that takes its source, so no site lists the properties to keep.
- A literal is a shared reference, and nothing writes through one. So each literal builds its bytes once, however often it runs.
- `==` and `!=` compare two texts byte by byte. Text has no order.
- A value of `Str[L]` is never built: nothing copies an array out of a reference.
- `args` is a root name of type `&[&Str]`, built from the caller's strings before the run. The checker and the run both bind it, so they agree on its type. It is seen where other root names are, so not inside an out fn.

### Extern fns

- An extern fn is a fn whose body is a host call, `ExprKind.Host`. Its checks, borrows, and calls are those of any fn with its declared types. The host call holds no loans, since a host gets values, copies, and functions, never a place. A closure given to a host borrows what it reads, as any argument closure does.
- A module takes only an imported extern fn, which its out fns call as a private method.
- Host functions come from the map given to `interpretTuff`, or from the native libraries of a module set. The map travels in the run state, so every scope of a run reaches it, method bodies included.
- A compiled file binds each host function once, by import, and an extern fn is that function itself. Only one that must drop an argument after the call, or convert text, is written as a fn around it. A function crosses as it is.
- What a host throws is not caught, by either backend. A Tuff function that a host called and that fails throws the diagnostic through the host.
- What the interpreter needs to cross a function, the way to throw and the report of the signature being called, comes to the run state from the driver together with the hosts.
- The interpreter holds values of its own, so it converts them, and it reports a missing host function. Compiled code is not run for such a program.

#### What crosses to a host

- Numbers, booleans, Void, extern types, and structs and arrays of these cross by value, and a parameter may also be `&Str` or `&[&Str]`. The parser rejects any other type in an extern signature, a field of a struct included, and the struct of a fn, whose private state only its fn can build. It also rejects `&mut Str`, `Str[L]` by value, and text as a part of a struct or array. A function type of any mode may also cross, its parameters and result being types that cross by value or function types again, but not as a field or an element. A result is text only as `&global Str`, and a plain `&Str` result is refused by a message that names the keyword. `global` written anywhere else is refused by a message that says where it belongs.
- The refusal of a type names the parameter or the return, follows the type through its elements and fields to the part that cannot cross, says so when that part is the struct of a fn, and gives the declaration's position. One walk of the type both decides and describes, so the two cannot disagree. Names and types in it are cut as every echoed text is.
- The declared signature is trusted. Nothing checks a call, and the only conversions in compiled code are of text, a `&Str` argument and a `&global Str` result, so compiled code holds each value as JS does: a number, a `bigint`, a boolean, an array, or an object of a struct's fields. A wrong result has no defined behavior.

#### Text across a host

- A `&Str` argument reaches the host as a JS string, which both backends decode by one rule: UTF-8, with U+FFFD for a byte that is not UTF-8, and a leading byte order mark kept as a character.
- A `&global Str` result is the UTF-8 bytes of the JS string the host returns, with U+FFFD for a lone surrogate. It has no owner and no drop, and borrows nothing, so it may leave any scope that a `&Str` value can be given out of. It lasts as long as something refers to it.

#### Extern types and generic extern fns

- `extern type N;` or `extern type N<T>;` declares a type whose values only a host builds and reads. It moves as a struct does, and its type arguments only tell instances apart.
- No pass treats it as a struct with no fields. It has no literal, pattern, drop, or owned type, and no field-wise `==`, at any depth: a struct or array that holds one is compared only by a written `eq`.
- The interpreter carries the host's JS value unread, and every copy of a cell or value keeps it.
- An extern fn may take type parameters. Its declaration passes a parameter as it stands, and each call refuses type arguments that give a parameter or result a type that cannot cross. One walk in `types/host-types.ts` answers both.
- A replay compares a value of an extern type by which one it is, decided by its declared type, never by the shape of its JS value, so a circular or mutated handle is safe.
- An extern type is a check against mistakes, not a security boundary: source declares the signatures, so it can pass one handle where a host expects another.

### Static and run-time errors

- An error that names and types decide is reported by the checker, whether or not the code would run. A run then assumes it cannot happen.
- A program whose exit kind is refused (see [Numbers](#numbers)) fails before the run, so a run-time error in such a program is never reached.
- The run has no `*` or `!` check of its own. Each is refused by the checker, and a compiled file that reaches one anyway is refused as an internal fault rather than written to fail when it runs.
- An error that depends on a value stays in the run: plain arithmetic that may, but need not, leave the safe integer range. Overflow of a sized `+`, `-`, `*`, and `/` is proven before the run (see [Arithmetic proofs](#arithmetic-proofs)), as is every index and range (see [Indexes](#indexes)) and the union member a plain number takes (see [Plain numbers](#plain-numbers)).
- A name no binding holds is rejected before the run, in a read, a reference, or an assignment. So is an assignment to a name bound without `mut`.
- A name a pattern binds keeps its `mut` mark, so the checker knows what may be assigned.
- A `!` of a value whose kind is known and is not a Boolean is refused before the run, and so is a `!` of a type parameter, which is opaque in a generic body. The compiler writes no run-time check for `!`.
- An array whose length the checker cannot see, such as an `if` whose branches have different lengths, is refused where it is assigned to a place of a length, where a pattern takes its parts, and where an annotated let or a call argument fixes a length. A slice is exempt. The compiled file writes no run-time length check.
- A write to a part of a name not declared `mut`, a write through a shared reference, and a `&mut` of a name not declared `mut` are refused before the run. A `&mut` of a part of such a name is refused too.
- A check the checker has taken over leaves no second copy in the evaluator. A guard the evaluator needs only to return a `Result` reports a fault of tuffc.

### Operators that stand for calls

`==` on two struct variables stands for a call of the struct's `eq`, or for its fields compared one by one. `!=` is `!` of that.

- The checker alone decides what an operator stands for, and records it on the expression, as it records sized results. The first record stands, so a later walk that infers kinds again cannot change it.
- The borrow checker, the narrowing rules, and the evaluator read that record. Both operands are always read, even when the expansion uses neither.

### Which comparison is used

- Each struct has its own `eq`, `fn eq(&T.this, other : &T)` with no type parameters. An `eq` for one struct changes nothing for another.
- A fn named `eq` that fits no struct is an error.
- Without an `eq`, every field must be a number, a boolean, or a struct compared field by field. A nested struct with its own `eq` is an error.
- The expansion is bounded, since nested structs multiply it at every level.
- A struct operand the operator cannot use gets a diagnostic that says why, with a fix that would be accepted.

### Match cases that compare

A `match` case that is a literal or a variable name matches when `value == case` would. Shape cases keep their own meaning.

- A literal may be a number, boolean, char, or text. A struct is compared only with a variable, and the value matched must be a variable too.
- The checker alone decides what a struct comparison stands for, and records it on the arm. It is never recorded on a node that the expansion itself contains, since every walk that follows the record would then never end.
- Cases are tried in order, only until one matches.
- The borrow checker treats each comparison as a call that may or may not run. It walks them in order, each joined with the path that skips it, and takes the value and walks the arms from the flow that results. So a move, write, or borrow that an `eq` makes, and the use of a case variable, count as they do for `==`.
- Text and struct cases never cover every value, so such a `match` needs `_`.
- A refused case is reported as a case, not as an `==` that the program does not contain. A value that cannot be matched gets a message listing every kind that can.

## Structure

![Dependency direction between layers](diagrams/architecture-layers.svg)

Dependencies run one way: diagnostics, syntax modules, semantic modules, then `front-end.ts` and `interpret-tuff.ts`. A module imports only from modules earlier in that order. A module that needs a function from one that imports it receives the function as a parameter, so no two files import each other.

![Module dependency graph](diagrams/modules.svg)

In the graph, each folder is a box, and an arrow joins two neighbors in one box: the parts of the two paths where they first differ. Red arrows are in a cycle between folders, blue ones go into or out of a folder, grey ones go from file to file, and dashed ones import only types. A green box imports nothing outside itself, and a purple box does.

Regenerate it with `bun run diagram`, or keep it current with `bun run diagram:watch`.

### Top level

- `src/index.ts`: public entry. Re-exports only.
- `src/main/ts/cli/`: the command. `main.ts` prints and exits, and `tuffc.ts` reads the project, writes the compiled file, and runs the program. A project with no native libraries needs no folder for them.
- `src/main/ts/interpret/emit-modules.ts`: writes the text of a compiled file.
- `src/main/ts/interpret/exports/`: what crosses to TypeScript. `entry-exports.ts` finds the exported fns of the entry, `declarations.ts` writes the `.d.ts` of a compiled file, and `emit-types.ts` writes those of `--types`, after linking and checking the program with a collector of each module's exports. Both writers, and the boundary of a call, read the form of a type from `compile/js/items/shapes.ts`. None runs a program.
- `src/main/ts/interpret/replay.ts`: records each call that crosses in the interpreter's run, to a host and back, and replays them to the compiled run.
- `src/main/ts/interpret/run-program.ts`: the number the interpreter's final value gives, and the compiling and running of the JavaScript.
- `src/main/ts/interpret/native-transpile.ts`: turns a library's TypeScript into its script, and reads its exported interfaces. It alone imports the TypeScript compiler, and the runtime never imports it.
- `src/main/ts/interpret/native-types.ts`: builds the struct types that a program imports from the libraries, and hands them to the parser with the program. It gets the reader of interfaces passed in, so it does not import the TypeScript compiler.
- `src/main/ts/interpret/front-end.ts`: tokenize, parse, check, and the move and borrow check, with the limits on source and arguments. Every run and every compiled file starts here.
- `src/main/ts/interpret/interpret-tuff.ts`: the run of the interpreter and of the compiler, and the comparison of the two.
- `src/main/ts/interpret/source-modules.ts`: links the entry module and the modules it reaches into one source text. It uses only the tokenizer and diagnostics, and `interpret-tuff.ts` runs what it returns.
- `src/main/ts/interpret/native-libraries.ts`: runs the libraries that a checked program imports from, and gives their functions as hosts. It alone runs caller TypeScript. The imports are those the parser read.
- `src/main/ts/core/`: the code that the interpreter and the compiler share. `core/syntax/` and `core/semantics/` never import either driver, and `core/diagnostics/` holds the diagnostic type, formatting, input truncation, `locate.ts`, positions and snippets, `result.ts`, the Result of every stage, and `result-loops.ts`, loops that stop at the first error.
- `src/main/ts/interpret/`: the interpreter driver, which runs the checked tree.
- `src/main/ts/compile/js/`: the compiler, which emits typed JavaScript from the tree and the recorded kinds. It imports `core/`, and the reasons from `core/diagnostics/`.
- `src/main/ts/runtime/`: what a compiled program calls, and its run.
- `src/main/ts/core/semantics/state/query.ts`: what the check records beside its result, such as the kind of each expression for a compiler that emits typed JavaScript. The interpreter does not read the kinds; only the compiler and the declarations of `interpret/exports/` do.
- `scripts/`: developer tooling. It draws the module graph, and with `--check` fails on any import cycle between files or folders. Nothing in `src/main/ts/` imports it. `time-limit.ts` runs a command under a limit, stops every process it started once past it, and reports a command it cannot run.

### Source modules

Linking is textual today. The front end and both backends see one program, and learn nothing about source modules.

1. Tokenize each reached module to find the names it reaches, starting at the entry: a path, a name before a dot, and the value of a `let` pattern with braces and no struct name.
2. Declare each folder as one namespace block and each module as a `module` at its leaf, ending in `this`. A namespace cannot be named from inside itself, so a module's path is written without the folders it shares with the module it names.
3. Order the blocks of every folder so that each follows those its modules reach. A namespace is declared once and reaches only what precedes it, so some sets have no order.
4. Append the entry's source.
5. Check the linked program, then run the libraries it imports from, then run it.

The target replaces the text with linked trees, so positions and names stay those of each source module.

![Target flow from a module set to the two backends](diagrams/source-modules.svg)

- A loader, in a `src/main/ts/interpret/modules/` folder, parses each reached module once, from its own tokens.
- It links the trees into one checked program, under the namespace rules for paths, `out`, and name clashes.
- Declarations are resolved across the whole set before any body is read, so no folder order is needed.
- A single source text is a module set of one. Every public function then shares one path, with the same host functions, arguments, limits, and comparison of the backends.
- Each syntax node keeps the name of its source module, so a diagnostic can say where it arose.

### Compiler

`compile/js/` is in layers. A lower layer receives the expression emitter as a parameter, so no folder imports one above it.

- `emit.ts`: the program, and why one is refused.
- `expressions.ts`, `statements.ts`: dispatch on the kind of an expression or statement.
- `data/`: numbers, arrays and structs, references and slices, patterns and `match`, unions and `is`.
- `items/`: fns and closures, generic instances, methods and bare `this`, contract objects, extern fns, module patterns, the exports of an entry, and the shapes of the types that cross to TypeScript.
- `base/`: the writer's state, the kinds compiled code holds, the kinds inside a generic instance, drops, and union tags.

`runtime/` holds `run.ts`, which gives the outcome of a run; `machine.ts`, the checks of a program's own values; `views.ts`, slices, text, and the conversions of text at the host boundary; `boundary.ts`, the checks and copies of a call from TypeScript, written from the declared types; `hosts.ts`, the types of host functions; and `trap.ts`, the one place that throws.

#### How compiled code holds values

- A number of up to 32 bits and a plain number are a `number`, a 64-bit one a `bigint`, and a boolean a `boolean`.
- An array is a JavaScript array, and a struct is an object of its fields by name. A reference or view has the key `&`, which no field can be named, so a copy shares it. A value that carries a drop holds it under `&drop`. One helper of the writer spells each of these keys, so no emitter writes them by hand.
- A reference names a place as a container and a key. A borrowed name is held in a box that its references share.
- A union value is a tag, the FNV-1a hash of its member's type, and the member's value.
- A fn value is a JavaScript function, and a contract object is a reference with a table of methods.

#### How compiled code leaves

- A `yield` is a labelled break out of the JavaScript block of its Tuff block, a `return` is a JavaScript `return`, and `break` and `continue` are the labelled statements of the same names.
- Drop points are written on each way out. A name that owns a value has a flag, cleared when the value moves.
- A failed check throws a trap, which only the run catches.

### Syntax: core

- `tokenize.ts`: source text to tokens with positions, paths, quoted chars, and quoted strings included, with their escapes resolved to UTF-8 bytes. Knows characters, not grammar. A `//` or `/* */` comment is dropped here, and no later pass reads the raw source to decide what it means.
- `ast.ts`: statement, expression, and type shapes. No logic.
- `nodes/type-ast.ts`, `nodes/expr-ast.ts`: the type and expression nodes that refer to no other node, such as a sized type or a boolean, re-exported by `ast.ts`. The other nodes refer to each other, so they stay in `ast.ts`.
- `nodes/contract-ast.ts`: contracts, their methods, type bounds, and the `satisfies` statement, generic over the type node.
- `nodes/fn-ast.ts`: fns, their parameters, out fns, and methods, generic over the type and expression nodes.
- `ast-kinds.ts`: the kind enums, the list of suffixes that name sized types with their ranges (`SUFFIX_RANGES`), `sizedBound` for `TYPE::MAX` and `TYPE::MIN`, pattern parts, and the path separator, which import nothing.
- `parse.ts`: parser entry point.
- `forms/parse-expr.ts`: one grammar rule per function, with precedence encoded in the rules. Suffixes live here.
- `parse-base.ts`: parser context, error helpers, the error for a misplaced `await`, and the token tests that several rules share: the `Void` result word, which every fn, out fn, extern fn, contract method, function type, and closure result reads through it, and the brace that closes another. A diagnostic spells the type `Void`, as source does.
- `nesting.ts`: the nesting limit, on tokens and on the tree, without recursion.
- `access.ts`: the path of an assignment or read, shared with the checks.

### Syntax: forms

`syntax/forms/` holds the forms that an expression is built from, and `parse-expr.ts`, which dispatches to them.

- `match/parse-match.ts`, `parse-struct-literal.ts`: match and struct literals.
- `parse-call.ts`: calls, with optional type arguments, their arguments and the `_` form of one, comma-separated lists, method calls on a value that is not a name, values reached by a path, calls of a call's result, and `TYPE::MAX` or `TYPE::MIN`, which become literals.
- `match/parse-pattern.ts`: let patterns, the `is` test, and their name checks.
- `parse-ref.ts`: `&[mut] NAME[index]...`, where the last index may be a range.
- `parse-array.ts`: `[element, ...]` and `[value; length]`.
- `parse-contract-object.ts`: `List<I32>(value)`.
- `parse-lambda.ts`: closures, with or without parameter types.
- `operators/`: the binary operator levels, `is` included, given the operand parser of `parse-expr.ts`.
- `parse-if.ts`: the if expression, given the operand parsers of `parse-expr.ts` so the two do not import each other. The condition of an `if` and the errors about it are read here for both forms.

### Syntax: statements and types

- `statements/`: blocks, `if`, `while`, and `for`. `finish-body.ts` ends a sequence at an expression, as a statement or the final value, and holds the rule that a statement cannot contain a block, which bare `if` branches share.
- `statements/simple/`: assignments, `yield`, `return`, and, in `parse-loop-exit.ts`, `break` and `continue`.
- `nodes/exit-ast.ts`: the nodes of `yield`, `return`, `break`, and `continue`.
- `statements/declarations/`: `fn`, `extern fn`, `extern type`, `out fn`, `struct` and `copy struct`, `type`, `namespace`, and `module`. `module-types.ts` holds a module's exported types: reading `out struct` and `out type`, publishing them under paths for modules and namespaces alike, and taking them by a pattern. A this-fn or a fn with a return type that has a braced body, and an out fn of a module with a braced body, takes an optional `;`. A `Void` fn needs one.
- `statements/declarations/generics/`: the `<T, ...>` list after a name, bounds included, and `contract` and `satisfies`. It imports nothing from `declarations/`.
- `statements/declarations/fns/`: `fn`, `out fn` and its receiver, struct-fn members, and `parse-async.ts`, which rewrites an async body into nested closures.
- `statements/declarations/fns/members.ts`: the members of a struct-fn that its methods use, which become private fields and methods, and the function value each method has under its path. That value calls the method on its receiver.

#### Names and types

- `names.ts`: the names a tree of syntax reads, shared by the parser and the semantic passes.
- `visit.ts`: the typed walk of a tree of syntax, which fails to type-check until each kind of node lists its children. The passes over calls between modules use it.
- `scan-receiver.ts`: the tokens of a written receiver, `&mut NAME.this` or `this` alone, shared by types and `out fn`.
- `statements/declarations/fns/parse-out-receiver.ts`: the receiver of an `out fn`.
- `types/parsing/`: `parse-type.ts`, every type form, and whether a token can start one, which a caller that only looks ahead asks before it parses; `fn-type.ts`, function types; `parse-refinement.ts`; and `type-errors.ts`, the errors for a name that is no type, which say what it is instead.
- `types/instantiate.ts`: replaces a generic struct's parameters with arguments.
- `types/object-type.ts`: the type of a contract object.
- `types/array-type.ts`: builds one array type from another, keeping the marks such as text.
- `types/host-types.ts`: which types cross to a host.
- `types/owned-chain.ts`: the owned chain of a type, and which chain a stored value takes.
- `types/same-type.ts`: struct identity. `types/type-name.ts`: type names in messages, qualified by namespace.

### Semantics: core

- `evaluate.ts`: tree and scope to a value. Does no parsing.
- `check-exits.ts`: the returns of each fn body, checked against its declared result or joined into an inferred one, and the loops that `break` and `continue` act on. It sits at the root because `functions.ts` uses it, and a folder import back would close a cycle.
- `export-members.ts`: the members a namespace exports under their paths, shared by checking, running, and the borrow checker.
- `scope.ts`: bindings, functions, lookup, stores, and the run state.
- `writes.ts`: the names a tree writes or refers to, and the mode of a fn that writes them. Shared by checking, running, and the borrow checker. Imports nothing from the checker.
- `this-scope.ts`: a bare `this` and `this.name`, checked and run.

### Semantics: checking and matching

`semantics/checking/` holds what runs only before the program does.

- `check.ts`: infers types in every branch.
- `check-if.ts`: conditions and both forms of `if`.
- `types/drop-keys.ts`: the name of each drop and drop family, shared by checking, running, and the borrow checker.
- `types/exit-signals.ts`: the signals of a `return`, a `break`, and a `continue` as they unwind, told apart from a failure by each module that cleans up on the way out.
- `plain-let.ts`: binds an unannotated `let` of a plain number, and records the sized type an assignment gives it.
- `state/adoption.ts` (semantics): the record of each `let`'s adopted type, which the run reads when it creates the binding.
- `state/query.ts` (semantics): marks a kind query, so the records of the check are not written during it.

#### Constructs

- `check-for.ts`: the iterable and body of a `for` loop.
- `calls/refinement/divisor.ts`: the proof that the divisor of `/` is not 0.
- `calls/refinement/bounds.ts`: the proof that each sized `+`, `-`, `*`, and `/` stays within its type, compound forms included.
- `calls/refinement/facts.ts`: the sum and difference facts that a condition on names not `mut` records.
- `calls/refinement/range.ts`: the range of an operand, from its literal, refinements, initializer, or nested operation, and the record of the range of each plain number.
- `calls/refinement/lengths.ts`: the facts about the length of a name: the narrowing of an index by `i < NAME.length`, and the fewest elements a slice can have.
- `calls/refinement/index-proof.ts`: the proof that each index, and each end of a range, is in range before the run. It records nothing for the compiler, which writes every access with no check.
- `structs/proven-path.ts`: walks a path of index and field steps, so nested indexes are each proven.
- `calls/refinement/problem.ts`: the static check of the values of a refined let, of refined fields, and of arguments to refined parameters, and the refusal of a refined fn as a value.
- `calls/refinement/narrow.ts`: the refinements that the condition of an `if` gives a name in each branch.
- `check-ref.ts`: static rules for making, reading, and writing through references.
- `narrow.ts`: kinds inside each branch of an `if`, union members and refinements, and assignment to narrowed names.

- `checking/values/exit-problem.ts`: the check of the kind a program ends with, run before the run, which the front end calls.

#### Values and scopes

- `out-fn.ts`: checks an out fn.
- `void-call.ts`: refuses a Void call wherever its value is used.
- `scoped.ts`: blocks and namespaces, whose names end with them.
- `checking/values/check-array.ts`: array literals, repeated arrays, and indexes.
- `checking/values/check-not.ts`: the rule that `!` takes a boolean.
- `checking/values/check-equality.ts`: decides and records which `==` and `!=` are calls.
- `checking/values/check-cases.ts`: applies the rules of `==` to the compared cases of a `match`.

`semantics/control/` holds the matching of cases, shared by checking and running.

- `match.ts`: case rules, shape cases, and selection.
- `patterns.ts`: the names a let pattern binds, with their kinds and run-time parts.
- `joined.ts`: the kind of a value that several branches give.

### Semantics: yield

`semantics/control/` holds what `yield` and `return` add, apart from the walk the borrow checker does itself.

- `check-yield.ts`: gathers the yields of each block and joins their kinds.
- `run-yield.ts`: runs a `yield`, which completes the statement as a yield of its block.
- `run-return.ts`: runs a `return`, which stores its value for the fn call and leaves the fn.

### Semantics: calls

- `functions.ts`: static and run-time rules for declarations: a fn body, its return type, and the names it sees.
- `recursion.ts`: the runs of adjacent fns or out fns that may call themselves and each other. The check finds each run, and the move check, interpreter and compiler look it up by its first statement.
- `calls/signature/signature.ts`: the signature a declaration gives a fn, and the names bound for its body.
- `calls/check-call.ts`: static rules for calls.
- `calls/infer-type-args.ts`: the type arguments of a call, written or inferred, for every pass.
- `calls/evaluate-call.ts`: runs a call.
- `calls/method-call.ts`: runs `NAME.f(...)` on a struct, with a body that sees its fields, its params, and the methods before it.
- `calls/receiver-call.ts`: the plain call `f(&NAME, ...)` that `NAME.f(...)` stands for, shared by checking and running.

#### Hosts and bounds

- `calls/host/host.ts`: runs an extern fn's host call.
- `calls/host/convert.ts`: converts the interpreter's values to those a host holds, and back, with no checks, functions included.
- `calls/host/shape.ts`: where the functions are in a signature, which the replay reads.
- `state/boundary.ts`: what a driver gives a run with its hosts: the host functions, the way to throw through one, and the recording of each call.
- `calls/type-bounds.ts`: checks the type arguments of a call against the bounds of its type parameters, and reports a receiver mismatch with those arguments given.
- `calls/call-errors.ts`: diagnostics of a call, shared by checking and running.
- `calls/lambda-params.ts`: the types of closure parameters, written or taken from the callee, which checking records and running reads.
- `struct-equality.ts`: the record of which `==` and `!=` the checker read as another expression, read by every pass after the checker.
- `calls/signature/name-keys.ts`: the keys that mark names in the checker's name map. Imports nothing.

### Semantics: drop

`semantics/drop/` holds what a value's owner does when it is done with it.

- `owner.ts`: which values have a drop, and running it, then dropping what they hold.
- `last-use.ts`: the statement after which a name's value is dropped, and the statements that keep a name alive. It reads each statement of a block once and keeps the answer for every name, so a long block costs time linear in its length.
- `run-block.ts`: runs a block and its due drops, on every way out.
- `returns.ts`: the slot a fn call reads a return's value from, and the error value that unwinds to the call.
- `run-control.ts`: runs `if`, `while`, and `for`. The evaluator and the block runner are passed in, so the module does not import `evaluate.ts`.
- `completion.ts`: how a statement completed, carried on or yielded. The blocks and statements that run another statement read it, and so does `yield`.
- `types/move-reads.ts`: the reads the borrow checker found to move, which the run consults.
- `check-drop.ts`: the rules a drop declaration keeps, checked with the fn.

#### In the borrow checker

- `borrow/drops/drop-points.ts` (borrow checker): records each due drop where it runs.
- `borrow/drops/drop-effects.ts` (borrow checker): the drops declared so far, and the expansion of a record into their accesses and stores, at a drop point or a call.
- `borrow/methods/walk-method.ts` (borrow checker): walks a method body, and keeps what it does to the fields so that a sibling's call does the same.
- `borrow/methods/method-loans.ts` (borrow checker): what a call `NAME.f(...)` does to the loans of `NAME` and of its arguments.

### Semantics: function values

`semantics/functions/` holds fn values and closures, shared by checking and running.

- `fn-mode.ts`: the mode of a declared fn or closure.
- `module-calls.ts`: the modules a method sees, the uses of them it may not make, and the record of those a call of it reads and changes.
- `check-lambda.ts`: checks a closure.
- `returned-closures.ts`: which closures escape as the result of a body.
- `fn-value.ts`: builds a function value from a declaration or a closure, and runs it.

### Semantics: types and parts

- `types/base/kinds.ts`: kinds of values, the compatibility relation, and the join of two kinds. It maps each sized suffix to its kind, with the ranges from `SUFFIX_RANGES`.
- `types/base/values.ts`: the values that evaluate produces and the cells that hold them.
- `types/base/operate.ts`: operator meaning on values.
- `types/base/plain.ts`: the range of each plain number as the check found it, and the one member of a union that takes a range. The checker and the compiler share it.
- `types/type-test.ts`: type matching, annotation, and `is`.
- `types/kind-type.ts`: the type that writes a kind, for inference and for fields read off a fn body.
- `types/this-result.ts`: the checked struct of a this-fn. The parser gives it a placeholder return type, checking records the result on it, and readers use `resolveStruct`.
- `types/shared-view.ts`: the kind of a value seen through a shared path, with every `&mut` in it as `&`.
- `types/refinement/refinement.ts`: whether a number satisfies a refinement, and the check of it at run time.
- `types/refinement/implies.ts`: whether one refinement implies another.

#### Arrays and structs

- `arrays/evaluate-array.ts`, `assign-element.ts`, `references.ts`: array access, element writes, and `&`, slices, and `*` at run time.
- `arrays/field-cell.ts`, `kind-lengths.ts`: field lookup and length compatibility, including `unseenLength`, which refuses an array whose length the checker cannot see where a length is fixed. The strict rule for assignments is in `types/base/kinds.ts`, beside the lenient rule that the rest of the checker uses.
- `arrays/text.ts`: the value of a string literal, and `==` and `!=` on text at run time.
- `structs/`: literal and path-write checks, the checks of a `satisfies` statement and of a contract object, and struct evaluation.

`arrays/` never imports `structs/`.

### Semantics: the borrow checker

`semantics/borrow/` holds everything about moves and loans.

- `moves.ts`: walks statements and expressions.
- `walk-borrows.ts`: references, containers, and calls.
- `walk-lambda.ts`: closures, what they borrow, and what an escaping one takes.
- `held-params.ts`: the type parameters whose values a returned closure owns.
- `walk-loops.ts`: `while` and `for`, over one shared fixed point.
- `walk-branches.ts`: `if` and `match`, with the walks of the move check passed in, as loops receive them.
- `walk-exits.ts`: a `yield`, `return`, `break`, or `continue` on the move check's paths, the join of paths that one may leave, and the walk of a fn body to its end.
- `flow.ts`: the state at one point, with pure copy and join helpers.
- `walk-patterns.ts`: let patterns and discarded values, with the walks of the move check passed in.
- `summaries.ts`: what a function does to outer names and parameters, replayed at each call.
- `loans.ts`: loan sets and which kinds can hold a reference.
- `borrow-conflicts.ts`: the last-use check and its diagnostics.

Loans form a graph, so a change to what a holder borrows reaches everyone who borrows that holder. Branches get distinct binding ids, and loops run to a fixed point.

### Folders and tests

Syntax modules live in `src/main/ts/core/syntax/` and semantic modules in `src/main/ts/core/semantics/`, grouped by responsibility. A folder holds at most 10 files and 10 subfolders. The root holds only configuration and documents, and the public entry is `src/index.ts`. A folder never imports a file directly in its parent while that file imports back into it; `bun run lint:circular` checks this. Each subdirectory holds at least 2 `.ts` files, counting those in its own subfolders; `bun run lint:folders` checks this. Diagrams live in `diagrams/`, and the language tutorial in `docs/`.

The example project the command runs is `src/main/tuff/`, with its library in `src/main/ts/nativeLib.ts`. A library beside the compiler's folders belongs to that example, not to the compiler. The command offers every `.ts` file there as a library, the compiler's own included, and only the imported ones are run or imported by the compiled file.

Tests live in `src/test/ts/`, with interpreter tests in `src/test/ts/interpret/` grouped by language feature, and a feature with many files split into subfolders, such as `src/test/ts/interpret/structs/methods/`, lint-rule tests in `src/test/ts/config/`, and script tests in `src/test/ts/scripts/`. Production modules never sit beside tests or import from `src/test/ts/`.

`bun run lint` includes the type check, so a change that lints also type-checks.

Two package scripts are limited in time. `bun run test` runs the tests in parallel with coverage and fails at 10 seconds, and `lint:circular` fails at 5. Plain `bun test` has no limit, and no git hook runs either script. A test that runs many generated programs is split into several, so none nears Bun's limit for one test.

## Potential Problems

### Recursion

- **Hidden coupling:** the runs are kept in module-level maps keyed by statement, filled by the checker. A stage that walks statements the checker did not walk, such as a lowered namespace or module body, finds no run and so no recursion, with no error.
- **Borrow cost:** the move check walks a run until its summaries stop changing, so runs nested in runs whose fns reach outer names multiply the walks.
- **Stack use:** a source that recurses without end can take the host stack, and the interpreter takes more per call than compiled code. Nothing counts the depth.

### Type declarations

- **Trusted shapes:** a TypeScript value passed into a program is not checked against its declaration, so a number out of range or a bigint in a number field reaches the program. The target fits each value given across the boundary to its declared type, as compiled code already does for arithmetic.
- **Private fields:** a struct with a private field has no declaration yet, so it is refused rather than declared without the field.

### Statements and blocks

- **Operator surprises:** the [tutorial](docs/TUTORIAL.md#15-when-something-goes-wrong) lists common mistakes. The diagnostic for each must say the way out.
- **Unrun branches:** a static error that only the evaluator finds is silent in a branch that does not run. The checks of `*` run before the run, so `*x` on a number is refused even in a branch that does not run.
- **Statement or expression if:** an `if` that starts a statement is a statement when each branch is one: a block with no final expression, an assignment, `yield`, `return`, an expression ended by `;`, or another such `if`, so `else if` chains. The `;` tells a bare statement from a bare value, so an else branch takes one only after a statement then-branch. A bare expression statement follows the same rules as any other, so it cannot contain a block expression. A `let` in a bare branch is malformed, and an `else` binds to the nearest `if`. Each branch is parsed once, so parse time stays linear.
- **Leading-brace scan:** whether a leading brace starts a statement or expression depends on what precedes its `}`. A `;` after a block is checked on tokens, since empty-statement blocks are stored as bare expressions. The check skips the braces the parser recorded as closure bodies.
- **Stack depth:** the interpreter takes more stack for each call than compiled code does, so it runs out sooner.
- **Unrun continuations:** a plain fn that reads what its callback wrote gets its starting value when the callee never ran the callback.
- **Async bodies are closures:** what follows an `await` is a closure, so capture, borrow, and move rules apply to it, and a parameter with a drop cannot be taken into a future. A type error at an await is reported in terms of the callback, and each await adds a level of nesting and of stack.
- **Comment openers:** `/*` and `//` open a comment wherever they stand outside quotes, so a division by a dereference needs a space, `a / *r`. Written `a /*r`, it starts a comment, which a later `*/` can close without any error.

### Source modules

- **Two meanings of module:** a source module is a named text, and a Tuff `module` is a singleton value. Messages and names must say which they mean.
- **Unplaced errors:** only the tokenizer and parser give a position. A diagnostic of the checker, borrow checker, or evaluator does not say where it arose.
- **Column units:** a column counts UTF-16 units, so after a character outside the basic plane it differs from what an editor shows.
- **Shared limit:** the wrappers count toward the source limit, so a set can be too long although its sources are not.
- **Folder order:** a namespace cannot be declared twice or refer forward, so folders that depend on each other in turns cannot be linked.
- **Reach by token:** a module is found from its tokens, not from resolved names. A local name spelled like a top-level module reaches it, and a short name such as `B.b` does not reach a sibling.
- **Narrow out fns:** a source module's out fn reaches another module only by calling it, cannot read a `let` of its own module that is not `out`, and takes no private fn of its own. An imported extern fn is the exception.
- **Silent modules:** a module that is not reached is not checked, so its errors go unreported.
- **Narrower entry:** `interpretAndCompileTuffModules` takes no arguments, and no host functions except through native libraries.

### Command and compiled files

- **Unchecked output:** the command runs the program from the source, not from the file it wrote.
- **Tied to one runtime:** a compiled file imports tuffc by a relative path, so moving it, or changing the compiler, ends its use until it is compiled again. A bundle carries its runtime, and is not updated with the compiler.
- **Embedded libraries:** a compiled file carries the text of its libraries, and anyone who edits the file changes what runs.
- **Bun only:** the runtime and the written file assume Bun.

### Exports to TypeScript

- **Cost of a call:** checks and copies cost the size of the values, on every call.
- **Load order:** an entry cannot export a fn that reads a `let`, so shared state is passed as parameters or rebuilt on each call.
- **Libraries at import:** importing a compiled file imports its libraries, whose top level runs.
- **Two boundaries:** hosts and exports both cross to TypeScript, but hosts are trusted and callers of exports are not.

### Native libraries

- **Full rights:** a library is not sandboxed. It can do anything the process can, and nothing limits how long it runs or how much it holds.
- **No modules:** the interpreter runs a library as a script, so it cannot import another, though a compiled file's library can.
- **Two readings of `this`:** the interpreter calls a function with `module.exports` as `this`, and a compiled file with none.
- **No type check:** TypeScript is transpiled, not checked, so only the extern signature says what a function returns.
- **Lasting effects:** a library runs again on each call, and what it changes outside itself stays changed.
- **Single source:** `interpretTuff` accepts a native import, and then needs a host named `library::name`.

### Owned types

- **Consuming fns:** whether a fn owns its parameters is set where a type names it, not where it is declared, so its signature does not show it.
- **Coarse array family:** all array owned types share one family, so declaring one drop makes every array count as writing what it writes. Some safe programs are rejected.
- **Conservative expansion:** a record expands to every drop of its family, though one value runs one of them.
- **Hidden upcast:** a type says `B` while the value is an `A`, so no signature or diagnostic shows which drop will run.

### Methods

- **Two meanings of `this`:** `this` in a receiver position names the struct, and `this` as a value names the method's scope. `this is Wrapper` is false where `Wrapper.this is Wrapper` is true.
- **Writable objects:** `&mut List<I32>` always means a reference to a writable object, so no type names a `&mut` slot that holds a read-only one.
- **Receiver mode in contracts:** a contract records only whether a method takes `&mut this`, so a method that takes `this` by value also fits `&this`.
- **Sibling scopes:** each method call rebuilds the scope of the methods before it, so its cost grows with the square of their number.

### Namespaces

- **Synthetic names:** a method value's receiver and a module's builder are names no source can spell, and a diagnostic must never show one.
- **Qualified names:** a path is stored as one name in the same maps as plain names, so any rule keyed on the shape of a name must handle both.
- **Outer names:** a member reads and writes the bindings around its namespace. Whether a namespace should close over them is undecided.
- **Module builders:** the hidden constructor of a module is a fn in the namespace's scope, kept unreachable only because no source can spell its name.

### Modules

- **Method value writes:** a method value of a module writes it where it is called or passed by name. A call through a closure that captured it, or through a fn result or field that holds it, is not seen as a write.
- **Narrow methods:** a module's method sees its fields, params, earlier methods, and earlier modules. It cannot call a later sibling or an outer fn.
- **Whole-module effects:** a call reads or writes each module in its record on every path, though a run may take none of them.
- **Lowering leaks:** a module lowers to a fn and a let, so any rule for either applies to it unless the parser forbids it.
- **Whole-value borrows:** a method takes `&mut` of the whole module, so a reference to one field blocks every method call.
- **Pattern access:** a module pattern reads the module's cell where it lives. A method value is a function value that runs the method on that cell, so it holds a loan on the module for as long as it is used. One that changes the module also writes it at each call: `&` references into the module end there, and `&mut` references and other method values do not.

### Extern fns

- **Outlived captures:** a host may keep a function it was given. A closure borrows what it reads, so a later call can read a value that was since moved or dropped. Nothing checks this.
- **Late callbacks:** a call made after the program ends runs only in the interpreter and is not compared.
- **Synchronous hosts:** a host function runs to its end. A `Promise` is a wrong result, and a host that never returns hangs the run.
- **Kept values:** a host that keeps a struct or array and changes it later shares it with a compiled run, but not with the interpreter, which holds a converted copy, so the two can disagree.
- **Lossy text:** texts that differ only in bytes that are not UTF-8 can give one JS string, so a host cannot recover the bytes. Each call decodes the whole text again, so it costs its length.
- **Two converters:** the interpreter and the runtime each decode a `&Str` and encode a `&global Str`, so a change to either rule is made in both.
- **Global is not a type:** only the extern signature says `global`. So a fn whose result is inferred, a method, and an out fn of a module or namespace cannot return global text, though it would outlive them, because none of them may return a reference.
- **Text memory:** each call of an extern fn with a `&global Str` result builds its bytes again, and `interpretTuff` also keeps each string for replay, so a program that runs forever should not rely on the interpreter.
- **Silent lies:** a host that breaks its signature can break what the checker proved, such as a divisor that is not zero, with no diagnostic.
- **Host effects:** the host can have effects that no pass knows of, so a call can do more than its Tuff signature says.
- **Unchecked names:** `interpretTuff` reports a missing host function only when its extern fn is called.

### Struct operators

- **Two readings of `eq`:** a written call `eq(&a, &b)` finds the latest fn of that name, while `==` finds the fn of its struct.
- **Expansion size:** field comparison is syntax, so its size is the number of leaf fields, not the source length.
- **Methods:** an out fn cannot call an outer `eq`, so `==` there fails on a struct that has one.
- **Name operands:** `&` takes only a name, so fields, literals, and call results cannot be compared.

### Borrow checker limits

Cells are garbage collected, so a hole in the checker would give a silently wrong answer, not a crash.

- **Early-return drops:** a `return` out of an element block drops the parts of an array temporary built so far, and the borrow checker does not see that drop as a write to the name a reference borrows. `let r = &n; f(); *r`, where `f` returns early from `[one(), { return 1I32; one() }][0]` and its drop changes `n`, gives 1 rather than reference-misuse. A drop at the end of a block is checked.
- **Conservative replay:** a call repeats every access, use, and store of the body on every path, so some safe programs are rejected.
- **One walk per body:** a body is checked once, where declared. A move inside it does not leave the outer name moved.
- **Loop cost:** each loop body is walked at least twice, so check time doubles per nesting level.
- **Opaque moves:** `T` may be an array, so `[x, x]` with `x : T` is a use-after-move even if every call passes a number.
- **Pattern moves:** `let { x } = p;` leaves `p.y` unusable. A partial move would need per-field tracking.

#### Precision

- **Borrowing patterns:** the subject cannot be written while a name is still used.
- **Exclusivity is undecided:** `&mut x` can be written through while `&x` is still used later.
- **Whole-array slices:** two ranges of one array are never told apart, so two that do not overlap cannot both be written.
- **Exit signals:** a return, a break, and a continue unwind as shared error values. A pass that rewraps an error would turn one into a diagnostic, so each pass must pass errors on unchanged.
- **Inferred results:** the borrow checker gives a fn with no declared result no result kind, so a call of it keeps the loans of its arguments, though the checker now gives it a type. `{ let p = P(3); P::g(&p) }` is a reference-misuse, though `P::g(&p) + 0I32` runs.

### Static and runtime split

- **Conservative ranges:** a range of an array is proven within the length before the run, and its start is at most its end only when both are literals. So `&a[i..3]` is refused even inside `if (i < a.length)`.
- **Unknown kinds:** a kind unknown before running is checked at run time. The borrow checker assumes it holds references. An index into an array whose length is unknown is refused before the run. A `!` is the exception: the checker needs its operand's kind, and the compiler refuses an unknown one as an internal fault rather than writing a run-time check.
- **Bare this numbers:** each plain number in scope is an I32 field, so an unproven `+`, `-`, `*`, or `/` on one is refused before the run wherever it is written, even if the method never reads that field.
- **Arithmetic under an annotation:** a literal inside arithmetic is range-checked only when it runs.
- **No-case diagnostic:** a match that does not cover its values, and a let whose pattern does not take its value, are refused before the run. The compiled file writes no run-time match guard, and drops the fall-through after a match on the checker's coverage alone. A coverage bug therefore shows as `undefined` in compiled output, not as a diagnostic. Generic-instance union members are not matched by the emitter's own arm names, so the coverage check is the only source of truth there.
- **Unguarded index:** a compiled access to an array or slice has no run-time check, so a proof the checker wrongly gives reads `undefined`, or reads or writes outside a slice's borrow, with no diagnostic in a standalone file.
- **Proof reach:** a `mut` slice or index proves nothing, so a `while` loop that counts over a slice is refused. A `for` loop, or a call that takes the slice and index as parameters, is the way out.
- **Unguarded division:** a compiled division by zero is not a diagnostic. The divisor proof is the only guard in a standalone compiled file, which has no interpreter to compare with, so a case the proof misses gives `NaN` or a JavaScript `RangeError`.
- **Trusted ranges:** a plain range narrower than the real value would drop a safe-range check, or tag a union value with the wrong member, with no diagnostic in a standalone file.
- **Lost ranges:** an array element, loop variable, pattern name, field, `mut` name, or call result has the whole safe range, so it cannot go to a union such as `U8 | U16` without a suffix at its source.
- **Type parameters:** a function declared in a generic body cannot name the outer parameter in its signature or in a let. Both are refused before the run.

### Runtime and tooling

- **Endless runs:** `interpretTuff` does not return for a program that does not end, so a caller that runs untrusted source sets its own timeout.
- **Endless runs in the command:** `tuffc` writes the file, then runs the program with the interpreter and the compiled code. For a program that does not end it never prints or returns, the compiled code is never run, and the record of host calls in `replay.ts` grows without bound.
- **Copy struct cost:** each read of a `copy` struct copies all of its nested fields.
- **Array copies:** reading an array name copies it recursively, even after a move was proved.
- **Moves through references:** `let x = r[0];` copies and is never a static move.
- **Error precedence:** a use-after-move is reported before a borrow conflict.
- **Text boundaries:** a range or an index works on bytes, so `&"é"[0..1]` is text that is not valid UTF-8.
- **Integer limits:** plain numbers and results are limited to the safe integer range, narrower than `USize` and `ISize`. Division truncates toward zero.
- **Literals in arithmetic:** a plain literal outside the safe range is rejected there, even beside a sized operand. It needs a suffix.
- **Hardcoded locations:** diagnostics name files through one `FILES` table, updated by hand when a stage moves.

### Compiled runs

- **Two implementations:** the runtime repeats the arithmetic of the interpreter, so each rule changes in both. A difference that no test reaches shows only as a `backend-mismatch`.
- **Shared front end:** both sides trust the kinds and moves the check records, so an error there gives two equal wrong results.
- **Code generation:** a runtime that forbids `new Function`, such as under a content security policy, fails every program and every native library.
- **Generic instances:** a program with more than 256 instances is refused, though the interpreter could run it.
- **Tag collision:** two types whose hashes are equal are refused, though the program is valid.
- **Double run:** every program runs twice, so it takes about the time of both runs.
- **Compiler gaps:** since no program is declined, a gap in the compiler refuses a program that the interpreter could run.
- **Unobserved state:** agreement compares one number or reason and the host calls, so a difference that a program does not read, such as a fn value's mode, goes unseen.
- **Two walks of a drop:** compiled drop points are emitted apart from the interpreter's, so each new way out of a block must be added to both.

## Future Work

### Functional Requirements

#### Closures and function values

- Give an untyped closure parameter its type from a `let` annotation, or from the parameter types of a call of a function value.
- Give an untyped closure in a branch or block of an argument its type, `f(if (c) x => x else y => y)`.
- Let a closure use `return`, and let a body that ends in `this` return early with a struct.
- Fit each result of a fn or closure to its annotated sized result in the checker, so `fn g() => 300; let h : &() => U8 = g; h()` is refused by a diagnostic, not a backend-mismatch.
- Own what an escaping closure uses when it escapes through a `let`, a struct, an array, or an argument, not only when written as the result, and drop an owned value when the closure ends.
- Make a closure that moves a captured array or struct a FnOnce value.
- Call any expression that gives a function, such as `(f)(1)` and `a[0](x)`.
- Use a generic or receiver fn as a value, with its type arguments or receiver given.
- Give a mutating method a value that takes `&mut` of the receiver first.
- Give the methods of each instance of a generic struct-fn their paths.

#### Borrowing and access

- Let a pattern take the parts of a reference, `let [a, b] = r;`, without moving the array. Until then, the fix text must name the index form.
- Allow compound assignment to an element or field, `a[i] += 1;`.
- Allow `&pt.x`, so a field can be borrowed like an element.
- Read a field of the struct that a fn without a return type returns, as in `mk().x`. Today the field read fails, for a call and for a let alike.
- Reject `&mut x` while a shared reference to `x` is still used later. Today the borrow check accepts it.
- Let a union member be an array or reference. The move and borrow checks must then treat union values.
- Allow `&mut` of a union name, checking writes while it is narrowed.
- Accept a mixed-member array literal as an argument or return value, not only under a let annotation.

#### Ownership and drops

- Drop a value that a closure holds when the closure ends, not when its block does.
- Allow a drop on a generic struct.
- Let an owned type have a number, boolean, or reference base, so a C handle or an allocation such as `type Alloc<T> = &mut T drop free;` can have a drop. Each then moves instead of copying.
- Declare an owned type, with its drop, in a namespace.
- Allow an owned type on an `extern type`, and let a drop call an extern fn.
- Let an extern fn leave `: Void` out, and a drop body end in a Void call.
- Let a program end without a final expression.

#### Recursion

- Allow a fn with a drop, or an owned receiver, to call itself, by ending its value once per call.
- Let a method call itself through its receiver by name, as `NAME.f()`, which does not resolve inside a method today.
- Count the depth of recursion and report a fixed limit as a diagnostic, instead of the host's stack error.
- Allow recursive data through indirection, such as an owned box, so syntax trees can be written.

#### Language

- Let `return;` leave a `Void` fn without a value.
- Accept decimal numbers, the part of the full Tuff grammar still missing.
- Return 64-bit results exactly, through a `bigint` or a typed result from the public entry.
- Let `break` and `continue` name an outer loop by a label.
- Let a block end without a final value when every path yields or returns, `{ yield 1; }`.
- Let a method that builds a struct name the type parameters of its struct-fn.
- Let a contract method say that it takes `this` by value.
- Accept a struct-fn's name as a type anywhere in its own body, as after `is` today.
- Give every diagnostic of the checker, borrow checker, and evaluator a position and a snippet, which needs each syntax node to keep where it starts and ends.

#### Text

- Add an owned `String` in a library, a struct over a growable list of bytes made by `String::from(slice : &Str)`.
- Let a Char be a union member.

#### Copy types

- Let a `copy` struct have type parameters in its fields, checking that each argument is a copy type, `copy struct W<copy T>`.
- Make the copy of a large array cheaper than its length, if reads of one in a loop prove costly.

#### Index proof gaps

- Prove an index in a loop, `while (i < s.length) s[i]` with a `mut` `i`, until the first write of `i` in the body.
- Keep a slice's length from a range whose ends are refined names, not only literals.
- Prove that the start of a range is at most its end from refinements and conditions, so that `&a[i..]` is accepted where `i <= a.length`.
- Prove a slice index from a condition on a `mut` slice or `mut` index, once the proof can see that nothing in the branch writes them.

#### Plain number gaps

- Keep the range of a plain number through array elements, loop variables, pattern names, fields, and call results, so fewer of them need a suffix.
- Convert an array of plain numbers to an array of a union, which the compiler cannot write today.

#### Arithmetic proof gaps

- Prove each `+`, `-`, `*`, and `/` of values of a type parameter bounded by `Int` before the run, so that a generic `a + b` is no longer checked only by the run. The bound must name the range the proof needs.

#### Refinement types

- Allow a refinement wherever a type is written: results, type arguments, aliases, closure and contract parameters, and `out` parameters.
- Make a fn with a refined parameter a value, with the refinement in the type of the function.
- Keep the refinement of a value that a field, result, element, or pattern gives, so it can go where a refinement is required.
- Accept a name declared inside a block of the value.
- Narrow after an `if` that has an `else` when one branch always leaves, and after a branch that leaves through a nested `if`, `match`, or block.
- Combine the refinements of one name, so `>= 5` and `<= 5` give `== 5`.
- Allow a refinement on a `mut` let or field, checking every write of it.
- Refine a Char.
- Take `*`, `/`, and parentheses in a bound, and the bounds of a type parameter.

#### Async functions

- Let `return` in an async fn give its value to the continuation.
- Decide whether the checker requires a callee to run its continuation before it returns.
- Let a method, an out fn of a namespace or module, and a closure be async, so a module can export one.
- Allow `await` in a branch, loop, or nested block, by splitting the body there too.

#### Extern types

- Let a host borrow a value of an extern type, or declare one `copy`, so a handle can be used twice without the host returning it.
- Give an extern type a drop, so a host value ends with its owner.
- Let a generic fn pass its own type parameter to a generic extern fn, under a bound that says it can cross.

#### Extern fns

- Make a function that an extern fn takes by value own what it captures, or refuse a host that keeps one past a captured value.
- Pass chars and unions to a host.
- Make `global` part of a type, written in the result of a fn, method, or out fn and in a struct field, so global text can be passed on wherever it outlives its use.
- Let a host return global text inside a struct or array.
- Let a host take `Str[L]` by value, once there is an owned `String` to hold it.
- Declare an extern fn in a namespace, so a host's functions can be grouped by path.
- Report a missing host function before the program runs.
- Let a host function be asynchronous. A plain fn could then return before the callback runs, so first decide whether async spreads to every caller of such a host or the runtime waits for it.

#### Loops

- Iterate over a range of numbers.
- Borrow two disjoint ranges of one array at once.
- Bind each element by reference, so a loop can read a large element without copying it, or change it.

#### Receivers

- Choose a method by its receiver's type, so two types can each have a method of one name.
- Let an out fn call a receiver fn on one of its fields, such as `q.get()`, which fails today with no function named `q.get`. A top-level fn is not visible inside an out fn either.
- Give a method value a result kind from its body, so a block that ends in a call of it does not keep the loan on the receiver.

#### Generics

- Compare values of an `Int` parameter with `==` and `<`, against each other and against plain numbers.
- Let a plain number be written where an `Int` parameter is required, `let s : T = 0;`, checking its range for each type argument.
- Let a struct or alias bound its parameters, `copy` included, and take a length parameter.
- Give a type parameter both bounds, `copy T : USize`, once a bound other than `Int` needs it.
- Infer a type argument from the type a call's result goes to, so `let y : U8 = id(5);` works.
- Let a plain number passed to an inferred parameter still take the sized type a later use gives it.
- Borrow a plain number where a sized reference is required, `id(&x)` for `a : &T`.

#### Operators

- Compare array fields element by element, and union fields by member and then value.
- Let a field comparison call the `eq` of a nested struct.
- Compare any two struct expressions, holding each in a hidden temporary as a method chain does. The same lets a `match` compare a field or call result with a struct case.
- Let a `match` compare a union or a value of a type parameter with literal and variable cases.

#### Namespaces

- Allow generic out fns in a namespace, `out fn id<T>(out x : T)`.
- Let an exported fn return a struct with out fns. Today a private fn must build it.
- Reach a member from a later member of the same namespace by its full path.

#### Static errors left in the run

The checker should report each of these, with the reason and message the run gives today.

- An assignment of a new reference to a reference name bound without `mut`, `r = &mut y`.
- The evaluator's own reports of unknown names. The checker rejects every such program first, so they can become one internal fault.

#### The command

- Compile and run a project without the interpreter, once the compiler is trusted alone.
- Let the project name its folders, entry module, and libraries in a configuration file.
- Report every module's errors with its file path and line.
- Write the declarations of the generic struct instances that a module names.

#### Exports to TypeScript

- Export the fns of other modules that the entry names.
- Pass text, unions, and extern handles through an exported fn.
- Offer each exported fn also in a form that returns a Result, so a caller need not catch.
- Let an exported fn read the values of top-level lets, built once at load.
- Export generic fns for chosen type arguments.

#### Source modules

- Parse each source module on its own and link the trees, so modules need no text wrapping.
- Let folders that depend on each other be linked, as long as their modules form no cycle.
- Let a source module name a sibling without its folders, or decide that full paths are required.
- Give `interpretAndCompileTuffModules` the arguments that `interpretTuff` takes.
- Let a native library import other libraries the caller gives, and use `import.meta`. Until then the command compiles a program that imports such a file, such as `cli::tuffc`, but cannot then run it in the interpreter.
- Import a type alias and a union, so `Ok` and `Err` of a library can be one `Result`, told apart by the value of their `ok` field.
- Import an interface that a library exports by an `export { ... }` statement.
- Name the source module in every diagnostic that arises in one.
- Decide whether one namespace can span several source modules.

#### Modules

- Let a method call a later sibling and a namespace member.
- Let a method read the `out` fields of an earlier module, and use what such a module gives by reference.
- Give a method that calls another module a function value, which holds that module.
- Name a module's struct in a type outside its body, or decide that it has no type name.
- Export a module from a module, so one singleton can offer another.
- Export a contract, an extern type, or an owned type with its `drop` from a module.
- Build a struct literal through the other name a pattern gave the struct.
- Borrow one field of a module while a method changes another.
- Count a method value's call as a write of its module when it runs through a closure, a fn result, or a field.

#### Checking

- Type-check the whole program before running it.
- Decide whether `&mut` is exclusive, and enforce it.
- Decide whether a shape case should read its subject without moving it, as a pattern test does.
- Accept a nested block ending in bare `this` as the last value of a fn body, `{ let y = 2U8; this }`. Only `{ this }` works today.
- Accept a Void body that ends in a Void call, `{ g() }`, and a closure whose bare body is one, `() => g()`.
- Let `Counter().increment().amount` pass the borrow check. The walker does not know the kind of that field, so it keeps the loans.

### Nonfunctional Requirements

#### Maintainability

##### Types and passes

- Record the kind of every expression the borrow check asks about, so it reads each one and never infers it a second time.
- Walk syntax trees through one typed visitor, so a pass that looks for names or calls cannot enter types or miss a kind of node.
- Lower the modules a method calls into explicit hidden members of its module, so scopes, emitted code, and the borrow check need no table of modules by id.
- Keep the per-statement state of each pass, including the recursion runs, in that pass's own state, not in module-level `WeakMap`s, so each stage's state is visible where it is made.

- Make `InterpretTuffError` a discriminated union on `reason`.
- Carry a return, a break, or a continue as a typed `Result` variant instead of a shared error value, so no pass can mistake it for a failure.
- Give every `Kind` object a tag, so no code tells kinds apart by which properties they have.
- Hold what the checker knows of a name, its refinements and lengths, in one typed record with one operation that ends each fact when the name is written or shadowed.
- Carry the `mut` mark into the kinds the borrow pass reads, so the write checks need no `isQuery` guard. Today the pass rebuilds kinds without it.
- Build every struct type through one constructor, so a rebuilt type cannot drop a property of its declaration.
- Resolve every decision the checker makes into one typed tree, so later passes need no side tables.
- Lower implicit work, such as drops and operator calls, into explicit calls before any check, so no pass has to know it is implicit.
- Hold the owned chain in one type that every rebuild of a kind or value must pass on.
- Fail to type-check when a semantic pass does not handle a statement kind.

##### Tooling and tests

- Type-check every generated `.d.ts` in the tests, over generated names and types, and call each export with values outside its declared types.
- Enforce nesting-depth limits by lint.
- Attack each proof with generated programs: every access the checker accepts must run without an internal fault. Negative, boundary, shadowed, and reassigned cases are generated, not only written by hand.
- Let test programs add sized values without a helper that returns 0 on overflow, so a test that overflows fails rather than passing with a wrong value.
- Run every lint check through the one `lint` script.
- Restore a lint check that declarations are readonly, independent of file order.
- Keep each parser and evaluator function to one grammar rule, with cursor and scope passed explicitly.
- Cite a test for each grammar rule in `parse.ts`.
- Fail the lint run when `diagrams/modules.svg` is stale.
- Check the runtime's rules against the interpreter's with generated boundary values, since each is written twice.

#### Performance

- Skip the copy of an argument that the fn provably never changes or keeps.
- Key array drop families by element type and length, so one array drop does not make unrelated arrays conflict.
- Compare struct values directly at run time instead of expanding every field into syntax.
- Iterate an array in place. A `for` loop copies it first, though the borrow rules forbid changing it.
- Move an array to its new owner without copying it.
- Reading a copy array, by name or through `*`, copies every element, so a large array of numbers read in a loop costs its length on each read.
- Index borrowers by owner, and append borrow events without copying the list.
- Keep parsing, checking, compiling, and error formatting near linear in input length. Nested loop checks are exponential now.
- Profile and benchmark before changing structure for speed, now with sources near the 64 KiB limit.
- Check, compile, and run a command's program once, not once to write the file and again to run it.
- Load the TypeScript compiler only when a native library is given, and transpile a library once, not on every call.
- Parse and check only the source modules that are reached, each once, however many import it.

#### Security Concerns

##### Tuff source

- **Untrusted input:** source text and arguments can come from files and network clients. Neither is ever executed as code. The arguments are capped in count and total bytes before any is built. The source is capped at 65,536 characters and 1024 levels, and every echoed fragment is cut to 16, the text of a native library's throw included. A snippet is the one longer echo, of at most 80 characters of a line.
- **Proofs as memory safety:** untrusted source can be compiled to a file that trusts the checker alone for bounds. The target is that every proof is tested adversarially, or that the writer offers a mode that keeps the checks for source from an untrusted origin. Neither exists.
- **Run time:** a run has no limits by design, so tuffc never stops one. Recursion lets a source run without end and exhaust the host stack, which is the only limit it meets. The target is that a caller who runs untrusted source can do so in a separate process or worker with a time and memory budget, without building that itself.
- **Checking time:** nothing limits the time a check takes. It doubles with each nested loop, so a small source can hang the caller. The target gives the front end a budget.
- **Host reach:** a program can call every registered host function with any values of its declared types, under any signature it declares. A host must register only functions that are safe for the source it runs, and check their arguments. Nothing checks what they return, and the size of a returned string is not limited. A `&Str` is text that the source chooses, so a host must not use it as a path, command, query, or markup without checking it.
- **Module sets:** a set may come from a network client. The total length of the reached modules is capped before each is scanned, which also bounds how deep linking recurses. The number and size of unreached keys are not capped.
- **Aliased `&mut`:** every `&mut` has one live holder, so a write through one name is never seen as a write through another. An array that holds a `&mut` is not copy, so reading it moves it and two names never reach the same `&mut`.
- **Textual linking:** splicing source into source lets one module change how another is read. A check of each module's braces prevents it until modules are parsed apart.

##### Native libraries

- **Code execution:** a native library runs with the full rights of the process. Whoever supplies one is as trusted as the caller's own code, so none may come from a network client, a model, or a file of unknown origin. This covers prompt injection: text a model wrote must never become a library.
- **Projects and compiled files:** running the command in a project, or running a compiled file, is running that author's TypeScript. Treat either from someone else as a program, not as data.
- **Reach from source:** a module set can call any function it imports from a given library, with any values of the signature it declares. A library given to untrusted modules must export only what is safe for them.
- **Missing controls:** there is no isolation, time limit, memory limit, or size limit, and the public entry takes libraries without a separate opt-in. The target runs them in a separate process or worker, with only the rights and time the caller grants.
- **Declared shapes:** a `--types` declaration is a promise to TypeScript code, and a value built from it is not checked. A call of an exported fn is checked, as [Values at the boundary](#values-at-the-boundary) says.
- **Callers of exports:** their values may come from a network client. The boundary reads only a value's own fields, and takes an array only at its declared length.

##### Diagnostics and tests

- **Data exposure:** diagnostics may be logged, and echoed fragments and snippets are user text. The snippet is its own field, so a caller can leave it out of a log. No redaction exists.
- **Terminal injection:** the command prints messages, so text from a source must not carry control, escape, or direction characters into them. A snippet replaces each with a visible one.
- **Test coverage:** the generated programs cover only part of the language. Arbitrary input must evaluate, return a diagnostic, or exhaust the machine, and a generator should check that accepted programs never break a borrow invariant.
