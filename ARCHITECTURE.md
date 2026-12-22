# Architecture: tuffc

## Definitions

### Values

- **Identifier:** a name made of letters and underscores, which may contain digits after the first character. `let`, `mut`, `true`, `false`, `if`, `else`, `while`, `fn`, `struct`, `type`, `this`, `is`, `match`, `case`, and the type names (`Bool`, `U8`, `U16`, `U32`, `I8`, `I16`, `I32`) are reserved and cannot be names.
- **Value:** a typed number, boolean, array, struct, or reference. A number is either a plain Number or a sized integer (U8, U16, U32, I8, I16, I32) with its own fixed range. Boolean values keep their boolean kind inside the evaluator; the public numeric result maps `true` to 1 and `false` to 0.
- **Type:** a sized type, `Bool`, `[T; N]`, a struct name or a generic struct with its arguments, such as `Box<U8>`, `&T`, `&mut T`, or a union `A | B | ...` of sized types, `Bool`, and structs. A type works in every type position: a `let` annotation, a parameter, a return type, a struct field, an array element, and after `is`. `type NAME = T;` declares an alias: NAME stands for exactly T, and the two are the same type. An alias may take type parameters, `type NAME<T, ...> = T;`, and each use gives one argument for each, such as `NAME<U8>`; the use is replaced by T with each parameter substituted, so every parameter must appear in T. An alias follows the scope rules of a struct and may name any type, including another alias.
- **Array:** `[e1, e2, ...]`, with at least one element. Every element has one type, and an element may itself be an array. Each array keeps its length: no name, position, or reference can take an array of another length. `a[i]` reads element `i` from 0, and each array has its own storage for its elements.
- **Struct:** `struct NAME { field : T, ... }` declares a named type, and `NAME { field : value, ... }` builds one. Each field is given exactly once, in any order. A field is written only when it is declared `mut`, and a struct moves like an array. A struct name cannot be redeclared where it is visible, and a struct cannot contain itself. Struct names are separate from variable names. A struct may declare type parameters, `struct NAME<T, ...> { ... }`, and each use gives one type argument for each, such as `Box<U8> { v : 1U8 }`. Each use replaces every parameter with its argument before any check runs, so no check sees a parameter. Two uses are the same type when their struct and arguments are the same. A struct may have no fields, `struct NAME {}`, and a struct pattern may be empty, `{}`. A pattern may name its struct, such as `Some<I32> { field }`: the value must be that struct with the same arguments, or a member of the union it is matched against.

### Bindings and references

- **Scope:** the bindings and functions visible at one nesting level. A braced block opens a new scope inside the enclosing one.
- **Binding:** a name, its own value cell, and whether it is `mut`. Only a `mut` binding can be assigned, and assignment updates the nearest binding of that name without changing its type.
- **Reference:** a value that points to a cell. `&x` and `&mut x` make one, and `&a[i]` points to one element. It may stand wherever a whole value goes: an initializer, an argument, a result, a field, an element, a branch, or a case value. It is never written as the operand of an operator.
- **Writable:** `&mut x` needs a `mut` name, or a place reached through a `&mut` reference. A `&mut T` value is accepted wherever `&T` is expected, and is then read-only through that name.
- **Loan:** what a value borrows: a set of owning bindings, each shared or `&mut`. A value that holds a reference borrows its owners until its last use.
- **Pattern test:** `v is [a, b]` or `v is { x, y }` tests the shape of a name: an array of the same length, or a struct with each named field. In the then-branch of an `if` whose condition is that test, the names are bound to the parts that matched. A shape that does not match is false, not an error. The exception is a value with no array or struct shape at all, such as a number or a reference, which is a static error. The operand must be a plain name.
- **Pattern:** a let that takes the parts of a value, `let [a, _, mut c] = array;` for an array or `let { x, y: z } = value;` for a struct. A pattern is one level deep, and each part is a name or `_`. An array pattern needs exactly one part for each element. A struct pattern names any subset of the struct's fields, each once, and `field: name` renames one. A prefix `mut` or a per-name `mut` makes a name mutable. The whole value moves into the pattern, and the names take its parts. A borrowing pattern, `let &[a, b] = arr;` or `let &{ x, y } = p;`, moves nothing: each name is an immutable reference to its part, read with `*a`, and the subject must be a plain name.

### Blocks and control flow

- **Block statement:** `{ statements }` with no final expression. It runs in a child scope, takes no `;`, and can assign outer `mut` bindings.
- **Block expression:** `{ statements; final-expression }`. It has a value and may be an operand. It cannot start a statement, so a `;` after one is malformed.
- **If-expression:** `if (condition) thenBranch else elseBranch`. It is an operand. The condition and each branch are single operands, so `if (true) 2 else 3 + 1` is `(if (true) 2 else 3) + 1`. Only the selected branch runs.
- **If-statement:** `if (condition) branch [else branch]` with no value. Each branch is a braced block with no final expression, or a single assignment, which ends with its own `;`.
- **While-statement:** `while (condition) { statements }` with no value and no `;` after it. The body runs in its own scope, and may be empty. One loop may run its body 10000 times, and the whole program draws on one budget of 1000000 statement runs and calls.

### Functions

- **Function declaration:** `fn NAME(param: T, ...) : R => expression;` is a statement, allowed wherever a `let` is. The parameter list may be empty, the return type is required, and the body is one expression.
- **Generic function:** `fn NAME<T, ...>(param: T, ...) : R => expression;` declares type parameters that the parameter types, return type, and body may use.
- **Void function:** `fn NAME(param: T, ...) : Void => { statements };` returns no value. Its braced body may end in a statement, or be empty, and its call gives no value. Void is not a type anywhere else.
- **Call:** `NAME(argument, ...)`, an operand. A generic function is called with explicit type arguments, `NAME<U8>(argument, ...)`, one for each parameter. Functions and bindings are separate namespaces.

### Results and diagnostics

- **Source text:** the string a Tuff program is written as. Untrusted: it may come from a user file, a network client, or a model.
- **Interpreter:** the function that turns source text into a value. `interpretTuff` is the current entry point.
- **Diagnostic:** a structured error value with four parts: what the error is, the context that caused it (input and location), why it occurred, and how to fix it. Diagnostics are the only failure channel the interpreter exposes.
- **Public entry:** the module that exports the public API and nothing else.
- **Result:** a discriminated union of `{ ok: true, value }` and `{ ok: false, error }`. Every stage and the public entry return one; nothing is thrown.

### Invariants: layers and code

- Dependency direction is one way: public entry, then interpreter, then diagnostics. No layer imports from a layer above it.
- Input is never evaluated as code. Source text is parsed, not executed.
- Every diagnostic carries all four parts.
- Every token is consumed by the grammar. Input with leftover tokens is rejected as a whole, never partly evaluated.
- No classes and no thrown exceptions in `src/`. Failures are values, and the lint configuration enforces both rules.
- Types are declared, never asserted. Object type literals, `as` and angle-bracket assertions, `x!`, `any`, `@ts-ignore`, `@ts-expect-error`, and string literal types are banned and lint-enforced.
- A blank line follows each `if`, `while`, and `for` statement unless the next statement is also one of them. The lint configuration enforces this.

### Invariants: names and calls

- `this.name` reads, assigns, and indexes the name in the same set a bare `this` holds: inside a fn, the fn's parameters and body names, and outside any fn, the root names. An outer name inside a fn is unknown to `this.name`. `this.f()` calls a fn by the same rule, so a root fn is unknown inside a fn. `this` is reserved, so it is never a binding, and `this.name` never reads a field of a struct value.
- A bare `this` is a struct value of the names in scope: inside a fn, the parameters and the body names visible at that point, and outside any fn, the root names visible there. Names of closed blocks are not in it. Fields are sorted by name. A plain number is an I32 field, a scalar is copied, and an aggregate moves when `this` is moved.
- `out let x = ...` exports `x` to the struct value a fn returns, and a plain `let x` names no field. A fn whose body ends in a bare `this` as its last expression needs no return type: its name is the struct type, and its fields are the `out` names of the body. An `out let mut` gives its field mutability. A `let` of the same name without `out` removes the field. An `out let` outside any fn, or a second `out let` of a name that the same fn already exports, is malformed. A fn whose body does not end in `this` still needs a declared return type.
- `out fn NAME(out p : T, ...) => body;` in a fn body is a method of the struct that fn returns, called as `NAME.f(...)`. Its return type is the type of its body, which must be known and not a reference. Its body sees only the fn's out lets and its own `out` params, which are the receiver's fields and the call's arguments, so a call moves nothing and reads no other name. A plain param in an out fn, or an `out` param in any other fn, is malformed. A field and a method of one fn cannot share a name. An out fn may take a receiver first, in any of the three receiver forms, and the receiver is the struct the fn returns. Out fn bodies are checked after the struct is known, so the fields include out lets declared after the out fn: a fn without a return type is checked twice, the first time to find its struct and the second time with the out fn bodies. A receiver names the nearest enclosing fn without a return type. An out let or out fn inside an out fn body is malformed, since the body exports nothing, and so is an out fn in a fn with a declared return type, since no struct has it as a method. A nested fn without a return type is not checked in the first check of its enclosing body, so the cost of nesting grows linearly.
- A name must be declared before it is read or assigned. Lookup walks outward through enclosing scopes only.
- A function can be called only by the statements after its declaration, in that scope or a nested one. Its body sees its parameters and the names declared before it, never itself, so recursion is impossible. A later declaration of the same name replaces an earlier one. Every name in a body must be declared, even if the function is never called.
- A call passes the declared number of arguments. Each argument and the result follow the rules of an annotated `let` for the declared type. An array or struct argument moves into its parameter.
- A generic function's body is checked once, with each type parameter opaque: it is a kind of its own, equal only to itself, so the body may move, store, and return a `T` but may not use it as a number. Each call substitutes its type arguments into the parameter and result types, and the run binds them for the body, so no check sees an unresolved parameter from a call. In a generic body, `x is U8` on an opaque `T` reads the run-time value and gives a boolean. It never narrows `T`, so no branch treats `T` as a concrete type.

### Invariants: receivers

- `fn f(RECEIVER, ...) => body;` declares a method of the struct NAME, and the receiver must be the first parameter. RECEIVER is one of three forms, all named `NAME.this`, and `NAME.this.field` reads a field of it: `&NAME.this` is a shared reference, which the method cannot write; `&mut NAME.this` is a mutable reference, so the method may assign its fields, and the caller's name must be mut, which is checked when the call runs; `NAME.this` is the struct value itself, which the call moves into the method. The method cannot write the receiver name, but may copy it into a mut let. A receiver fn may declare a return type, which its body is checked against. Without one, its type is the type of its body, which must not be a reference. A receiver must be a struct value, so a reference name such as `r` with `let r = &p` cannot call a method. A receiver fn cannot share a name with a method of its struct, and only a &mut receiver can have its fields assigned. A write through a name that holds a shared reference to a struct is refused when checked, even through a let copy. The reference forms `&NAME.this` and `&mut NAME.this` are written only as call arguments; `let q = NAME.this` binds the receiver under another name. Its body sees the names visible where the fn is declared, plus the receiver and its params.
- `NAME.f(...)` calls the out fn f of the struct that NAME holds when it has one. Otherwise it calls the plain fn f, whose first parameter is a reference to that struct, with `&NAME` as the first argument. The name is still shared after the call.
- `EXPR.f(...)` on a value that is not a name, such as `Counter().increment()`, first holds the value in a mut temporary. The temporary lives until the end of the suffix chain that follows, so `Counter().increment().increment().amount` is one block. A method whose return type is a reference, such as an out fn with `: &mut NAME.this`, returns a reference to its receiver, and its result carries a mutable loan on the receiver. A reference to a temporary may not leave its chain, so `let r = Counter().increment();` is refused as a reference misuse.

### Invariants: assignment and programs

- `NAME[index]... = expression;` writes one element, and `NAME.field = expression;` writes one field, possibly through a longer path. The name must be `let mut` or a `&mut` reference, every field on the path must be `mut`, and the value must have the part's type.
- `NAME op= expression;` (op one of `+ - * /`) stores `NAME op expression`, with the same rules as `=`. The same holds for `*NAME op= expression;`.
- A program ends in a final expression that is a number or boolean. An array, struct, or reference result is rejected.
- An index outside the array is an `index-out-of-range` diagnostic when the program runs.
- A statement-if condition and an if-expression condition are booleans. The two branches of an if-expression have compatible types.
- `match (value) { case PATTERN => value; ... }` takes a number or boolean. Each pattern is a literal or `_`, has the value's type, and fits a sized value. `_` must be last. The cases must cover every value, and their results must have compatible types. Only the first matching case runs.
- A match on an array or struct takes shape cases, such as `case [a, b] => a + b;` or `case { x, y } => x;`. A shape case covers every value of its shape, so `_` is not needed. Its names are visible only in its own value. A shape that does not fit a known subject, such as `[a, b]` on a length-3 array, is a static error, as in a let. An aggregate subject needs at least one shape case. Matching an aggregate subject moves it whole, as a let does, unless every shape case is borrowed: `case &[a, b] => *a + *b;` borrows the parts of a named subject instead, so the subject is not moved. Borrowed and consuming shape cases cannot share one match, because each covers every value of its shape, so the second is an error. A shape case after an earlier case that already matches every value of it is an error, since it can never run.

### Invariants: references

- `*` passes through one reference. A read through a `*` chain must end at a number or boolean. An array or struct behind a reference is used by element or field, such as `r[0]` or `r.x`, never as a whole with `*`.
- A write through a `*` chain is allowed only when the last reference passed through is `&mut`. Earlier shared references do not block it.
- A write through a `*` chain may replace a number, a boolean, or a reference.
- Assigning a reference name, such as `r = &y;`, points it elsewhere and needs `let mut r`.
- `&T` points to exactly `T`: a plain number does not satisfy `&I32`, because a later write would change the cell's type.
- Behind a `&mut`, inner types are invariant: mutability and type must match exactly.
- One compatibility rule decides every place that accepts a type: lets, arguments, results, fields, elements, assignments, and the joining of if and match results.

### Invariants: moves and borrows

These are conservative checks made before the program runs.

- Arrays and structs move. Until a moved element is reassigned, its whole array cannot be used. A move in one branch or in a loop counts as a possible move.
- A move or write of an owner is an error while a value that borrows it is used later. A read of an owner is an error only while a `&mut` borrow is used later.
- A reference may not outlive its owner, whether it leaves through a block result, an outer variable, a container, a function result, or a `&mut` argument.
- A call that returns a value holding references borrows from every reference argument and everything the function captures.
- A `&mut` reachable through any argument, however deeply nested, may receive any reference the call can see.
- What holds for one run of a loop body holds for any number of runs.
- A function's effects on captured names happen again at each call. Its stores also count at the declaration, on top of what a holder borrowed before.
- A reference is an error once its owner has moved.
- A pattern test, `v is [a, b]` or `v is { x }`, reads its operand and moves nothing. Names it binds in the then-branch are copies of the parts, so writing one never changes the operand. With a prefix &, `v is &[a, b]` binds immutable references to the parts instead, so the then-branch reads them with `*`; the operand is still not moved.

### Invariants: operators

- Precedence, loosest first: `||`, `&&`, equality (`==` `!=` `is`), ordering (`<` `>` `<=` `>=`), `+` `-`, `*` `/`, then prefix `!`. Binary operators associate to the left.
- `+ - * /` take two operands of the same numeric type and give that type. Ordering operators take the same and give a boolean.
- `==` and `!=` take two values of the same type and give a boolean.
- `&&`, `||`, and `!` take booleans only, and `&&` and `||` short-circuit. There is no implicit conversion between numbers and booleans.
- A result outside a sized type's range is an `overflow` diagnostic when the program runs.
- Arrays, structs, and references take no operator.

### Invariants: void

- `Void` is the return type of a fn that gives no value, and it is only written there. A call to a Void fn is a statement, such as `g();`, and any other use of its value is refused: a let, an argument, an operand, the final value of a block, or the program. A let of a block whose result is Void is refused the same way. A Void out fn, `out fn NAME() : Void => { ... };`, changes the out lets of its struct: the name it is called through must be mut, and each out let it assigns must be declared `out let mut`; both are checked before running. A call writes the name it is called through, so a live reference to that name is a misuse. A body may not end in a Void call, such as `{ g() }`, which is refused, since its value is used. A Void body may assign outer mut names, and a body that gives a value, such as `{ 5I32 }`, is refused against the Void return type.

### Invariants: literals and types

- A number literal may take a size suffix, such as `100U8` or `1I32`. A literal outside its range is an `overflow` diagnostic. A plain number does not mix with a sized integer, except in arithmetic and assignment: + - * / give a plain number the sized type of the other operand, and assignment gives it the type of the name, element, or field it is stored in; the value must fit either way, so `1 + 2U8` is U8 and `let mut x = 0U8; x = 1;` stores 1. Comparisons and == still refuse the mix.
- `let x: T = value;` gives x the type T. A plain number takes a sized T when its value fits; any other value must already have type T.
- `x is T` gives 1 when x has the type T and 0 otherwise, without error. A plain number matches a sized type whose range holds it, and a boolean matches only `Bool`. An array matches `[T; N]` by length and elements. A reference matches `&T` when its target is exactly `T`; a `&mut` reference also matches `&T`. `Number` is not a type.
- A type alias is resolved while parsing, so the tree and every check see the aliased type itself, never the alias name. An alias name is not a value. A generic alias is resolved the same way, with its arguments substituted, so a struct literal may not name an alias: a literal needs the struct's own name, with its arguments if it is generic.
- A union holds a value of one member, and a union member that is itself a union is flattened to its members. A value fits a union when exactly one member holds it, so a plain number that fits two members is an error. A union may have struct members, such as `Some<T> | None<T>`; a match on it needs a named case for each member, or `_`. A plain number in an if or match result takes the sized type of the other result, so `0` joins with an I32 as I32, and its value must fit that type: `if (true) { 300 } else { 1U8 }` is an overflow diagnostic, as an annotated let would be. In the then-branch of `if (x is T)` the name x has type T, and in the else-branch the members left over. A narrowed name cannot be assigned inside that branch, directly or by a call made there whose body assigns it, and a union name cannot be borrowed with `&mut`. An operator on a union value is an error until it is narrowed.

## Structure

![Dependency direction between layers](diagrams/architecture-layers.svg)

Dependencies run one way: diagnostics, then the syntax modules, then the semantic modules, then `interpret-tuff.ts`. A module imports only from modules earlier in that order.

![Module dependency graph](diagrams/modules.svg)

Each folder in the graph is a box. An arrow joins two neighbors in one box: the parts of the importer's path and the imported path where they first differ. A red arrow is part of a cycle between folders, a blue one goes into or out of a folder, and a grey one goes from file to file. A dashed arrow imports only types. A green box imports nothing outside itself, and a purple box does.

Regenerate the graph with `bun run diagram`, or keep it current with `bun run diagram:watch`.

### Top level

- `index.ts`: public entry. Re-exports only.
- `src/interpret/interpret-tuff.ts`: wires tokenize, parse, `check.ts`, the move and borrow check, and evaluate.
- `src/diagnostics/`: the diagnostic type, its formatting, and input truncation. Shared by all layers.
- `scripts/`: developer tooling. It draws `diagrams/modules.svg`, and with `--check` fails on any import cycle, between files or between folders. Nothing in `src/` imports it.

Modules that need a function from a module that imports them receive it as a parameter, so no two files import each other.

### Syntax: core modules

- `tokenize.ts`: source text to tokens with positions. Knows characters, not grammar.
- `ast.ts`: statement, expression, and type shapes. No logic.
- `parse.ts`: parser entry point.
- `parse-expr.ts`: one grammar rule per function, precedence encoded in the rules. Array literals and suffixes live here.
- `parse-base.ts`: parser context and error helpers.
- `parse-ref.ts`: `&[mut] NAME[index]...`.
- `access.ts`: the path of an assignment or read, shared by parser and checks.

### Syntax: forms

- `parse-match.ts` and `parse-struct-literal.ts`: match and struct literals.
- `parse-call.ts`: a name followed by `(` or `<...>(`, a call with optional explicit type arguments, and a method call on a value that is not a name, which holds the value in a temporary.
- `statements/`: blocks, assignments, if, while, `fn`, `struct`, and `type` alias declarations. A this-fn whose body is a braced block needs no `;` after it, and a `;` there is optional; every other fn needs one.
- `parse-pattern.ts`: the `[...]` and `{...}` parts of a let pattern, the `is` pattern test, and their name checks.
- `statements/parse-type-params.ts`: the `<T, ...>` list after a `fn` or `struct` name.
- `types/parse-type.ts`: every type form, including `&T` and `&mut T`.
- `types/instantiate.ts`: replaces a generic struct's parameters with type arguments. `types/same-type.ts`: struct identity. `types/type-name.ts`: type names in messages.

### Semantics: checking and running

- `check.ts`: infers types in every branch before anything runs.
- `check-ref.ts`: the static rules for making, reading through, and writing through references.
- `evaluate.ts`: tree and scope to a value. Does no parsing.
- `scope.ts`: bindings, functions, lookup, stores, and the step budget.
- `functions.ts`: static and runtime rules for declarations and calls.
- `name-keys.ts`: the keys that mark names in the checker's name map, such as `mutableKey` and `outFieldKey`. It imports nothing.
- `this-scope.ts`: the struct value of a bare `this` and the names of `this.name`, checked and run.
- `out-fn.ts`: checks an out fn, whose body sees only the out lets and params of its fn. A method call is run by `functions.ts`.
- `method-call.ts`: runs NAME.f(...) as a method of the struct that NAME holds, with a body that sees only the struct's fields and its params.
- `receiver-call.ts`: the plain call f(&NAME, ...) that a receiver call NAME.f(...) stands for, which checking and running share.
- `call-errors.ts`: the diagnostics of a call, such as an unknown function or a wrong argument count, which checking and running share.
- `void-call.ts`: checks a call, and refuses a Void call wherever its value is used rather than run as a statement.
- `types/this-result.ts`: the checked struct of a this-fn, which the parser gives a placeholder return type. Checking records the result on the placeholder struct itself, and types and values read it through `resolveStruct`.
- `match.ts`: case rules, shape cases, and selection.
- `patterns.ts`: the names a let pattern binds, with their kinds before running, and their parts at run time.
- `types/kinds.ts`: the kinds of values, the one compatibility relation, and the join of two kinds.
- `types/operate.ts`: value and cell models, and operator meaning.
- `types/type-test.ts`: type matching, annotation, and `is`.
- `narrow.ts`: the kinds inside each branch of an `is` test, and the assignment rule for narrowed names.

### Semantics: parts of values

- `arrays/evaluate-array.ts`, `assign-element.ts`, `references.ts`: array access, element writes, and `&` and `*` at run time.
- `arrays/field-cell.ts` and `kind-lengths.ts`: field lookup and type or length compatibility.
- `structs/`: literal and path-write checks, and struct evaluation.

`arrays/` never imports `structs/`.

### Semantics: the borrow checker

One folder, `semantics/borrow/`, holds everything about moves and loans:

- `moves.ts`: walks statements and expressions.
- `walk-borrows.ts`: references, containers, and calls.
- `flow.ts`: the state at one point, and pure copy and join helpers. Loans form a graph, so a change to what a holder borrows reaches everyone who borrows that holder. Branches get distinct binding ids, and loops run to a fixed point.
- `summaries.ts`: what a function's body does to outer names and through its parameters, replayed at each call.
- `loans.ts`: loan sets and which kinds can hold a reference.
- `borrow-conflicts.ts`: the last-use check and its diagnostics.

### Folders and tests

Syntax modules live in `src/interpret/syntax/` and semantic modules in `src/interpret/semantics/`, each grouped by responsibility. Folders hold at most 10 direct files and 10 subdirectories. The root holds configuration and the public entry only; diagrams live in `diagrams/`.

Tests live in `tests/`. Interpreter tests in `tests/interpret/` are grouped by language feature. Production modules never sit beside their tests or import from `tests/`. Lint-rule tests live in `tests/config/`, and script tests in `tests/scripts/`.

## Potential Problems

### Statements and blocks

- **Unchosen branch names:** an unknown name in a branch that is not run, such as `zz` in `if (true) 1U8 else zz`, is not reported by the checks, so it shows only when that branch runs.
- **Statement or expression if:** an if starting a statement is a statement only when its braced branches have no final expression and its bare branches are assignments. Each branch is parsed once, so parse time stays linear. A `let` in a bare branch is malformed.
- **Leading-brace scan:** whether a leading brace starts a statement or an expression depends on what precedes its `}`. A `;` after a block is checked on tokens, since empty-statement blocks are stored as bare expressions.
- **Nesting depth:** the parser and evaluator recurse per nesting level. Depth is bounded only by `MAX_SOURCE_LENGTH`; raising it needs a depth limit first, or a `RangeError` escapes as a non-diagnostic.

### Operator surprises

- **Suffix on every operand:** `let x = 1U8; x + 1` is a type mismatch. The fix text must say to suffix the literal.
- **`is` binding:** `is` binds at the equality level, so `1 == 1 is U8` is `(1 == 1) is U8`. The fix text must say to parenthesize.
- **Single-operand branches:** `if 1 < 2 2 else 3` and `if (true) 2 * 3 else 4` are rejected, and `if (true) 1 else 2 == 2` gives 0.
- **Chained comparisons:** `1 < 2 < 3` fails as a type mismatch, so the fix text must show how to write a range test.
- **Ampersand lexing:** `&&x` is one `&&` token, and `a && &x` puts a reference in an operand. The diagnostic says so.

### Borrow checker limits

The evaluator's cells are garbage collected, so a hole would give a silently wrong answer rather than a crash.

- **Conservative replay:** a call repeats every access, use, and store of the body, whichever path would run, so some safe programs are rejected.
- **One walk per body:** a function body is checked once, where declared. A move inside it does not leave the outer name moved.
- **Loop cost:** each loop body is walked at least twice, so the check's time doubles with each level of loop nesting.
- **Opaque moves:** a generic body treats each `T` as a type that may be an array, so `[x, x]` with `x : T` is a use-after-move even when every call passes a number. The check is conservative by design.
- **Pattern moves:** a pattern moves its whole value, so `let { x } = p;` leaves `p.y` unusable even though only `x` was taken. The rule is simple and conservative; a partial move would need per-field tracking. A borrowing pattern moves nothing, but its names keep the borrow of the subject, so the subject cannot be written while a name is still used.
- **Exclusivity is undecided:** `&mut x` can be made, and written through, while `&x` is still used later. The language owner must decide whether `&mut` is exclusive.

### Static and runtime split

- **Unknown kinds:** a value whose kind or length is not known before running is checked when it runs. The borrow checker must treat an unknown kind as holding references.
- **Bare this numbers:** each plain number in scope is an I32 field of a bare `this`, so one unsuffixed number outside the I32 range makes every use of `this` an overflow at run time, even when the program never reads that number.
- **Arithmetic under an annotation:** a literal inside arithmetic is range-checked only when it runs.
- **Unreachable no-case diagnostic:** exhaustiveness makes the runtime match failure a backstop only.
- **Parameter kind:** a type parameter has its own kind, `ParamKind`, which fits only the same parameter. Uses substitute type arguments before checks, so the kind appears only in a generic body. A let annotation that still holds a parameter is reported as a malformed expression. A function declared inside a generic body is rejected when it names the outer type parameter in its parameters or return type, since it does not inherit the outer type arguments. A let inside such a body that names the parameter is still reported when it runs.

### Runtime and tooling

- **Loop budget:** only statement runs and calls are counted; loop conditions and operands are bounded by the source cap alone.
- **Array copies:** reading an array name copies it recursively, even after a move was proved.
- **Moves through references:** `let x = r[0];` through a reference copies and is never a static move.
- **Error precedence:** a use-after-move is reported before a borrow conflict.
- **Integer limits:** plain numbers are exact only in the safe integer range, and division truncates toward zero.
- **Hardcoded locations:** diagnostics name files through one `FILES` table that must be updated by hand when a stage moves.

## Future Work

### Functional Requirements

#### Language

- Let a union member be an array or reference, which needs the move and borrow checks to treat a union value.
- Accept an array literal with mixed member types as a call argument or a return value, not only under a let annotation.
- Allow `&mut` of a union name, with a check of writes made while the name is narrowed.
- Accept the full Tuff grammar: unary `-` and decimals.
- Let a loop stop early with break and continue.
- Let a pattern take the parts of a reference, `let [a, b] = r;` with `r : &[U8; 2]`, without moving the array it refers to. Today the pattern rejects a reference, and the fix text must name the index form.
- Let an unsuffixed number take the sized type its context needs in a let, argument, or return. An if or match result already does.
- Compound assignment to an element or field, such as `a[i] += 1;`.
- Allow `&pt.x`, so a field can be borrowed the way an element can.
- Report the line and column of the failing character in every diagnostic.

#### Checking

- Type-check the whole program before running it, so no type error is left to the run.
- Decide whether `&mut` is exclusive, and enforce the decision.
- Decide whether a shape case should read its subject without moving it, as a pattern test does, and make the document and the check agree.
- Accept a nested block with statements whose last expression is bare `this` as the last value of a fn body, such as `fn Pt() => { out let x = 1U8; { let y = 2U8; this } }`. Today only a braced `{ this }` is accepted.
- Accept a Void body that ends in a Void call, `fn k() : Void => { g() };`, since it gives no value. Today it is refused.
- Let a field read on a temporary's method result, such as `Counter().increment().amount`, pass the borrow check. The walker does not know the kind of that field, so it keeps the loans, and the block is refused.
- Name the temporary in a reference-misuse message. It shows as ` receiver N`, which the user did not write.

### Nonfunctional Requirements

#### Maintainability

- Make `InterpretTuffError` a discriminated union on `reason`.
- Enforce folder-size and nesting-depth limits by lint.
- Run every lint check through the one `lint` script.
- Restore a lint check that declarations are readonly, with verdicts that do not depend on the order files are linted in.
- Keep each parser and evaluator function to one grammar rule, with cursor and scope passed explicitly.
- Cite a test for each grammar rule in `parse.ts`.
- Fail the lint run when `diagrams/modules.svg` is stale.

#### Performance

- Move an array to its new owner without copying it.
- Index borrowers by owner, and append borrow events without copying the list; each is now scanned or copied at every step.
- Keep parsing, checking, and error formatting near linear in input length. Nested loop checks are exponential now.
- Profile and benchmark before changing structure for speed.

#### Security Concerns

- **Untrusted input:** source text can come from files and network clients. It must never be executed. It is capped at 1024 characters, and every echoed fragment is cut to 16.
- **Data exposure:** diagnostics may be logged, and echoed fragments are raw user text. No redaction exists.
- **Missing controls:** no fuzz or property tests. Arbitrary input must evaluate or return a diagnostic, and a generator should also check that accepted programs never observe a broken borrow invariant.
