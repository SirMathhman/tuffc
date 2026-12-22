# Architecture: tuffc

Tuffc is an interpreter for the Tuff language. This document has five parts:

- [Definitions](#definitions): the terms of the language.
- [Invariants](#invariants): the rules that must always hold.
- [Structure](#structure): the modules and the direction of their dependencies.
- [Potential Problems](#potential-problems): known risks and limits.
- [Future Work](#future-work): what is still to be done.

## Definitions

### Names and values

- **Identifier:** letters and underscores, which may contain digits after the first character.
- **Reserved words:** `let`, `mut`, `true`, `false`, `if`, `else`, `while`, `fn`, `struct`, `type`, `this`, `is`, `match`, `case`, `Bool`, `U8`, `U16`, `U32`, `I8`, `I16`, `I32`. None of them can be a name.
- **Value:** a number, boolean, array, struct, or reference.
- **Number:** either a plain number or a sized integer (`U8`, `U16`, `U32`, `I8`, `I16`, `I32`) with its own fixed range.
- **Boolean:** keeps its kind inside the evaluator. The public result maps `true` to 1 and `false` to 0.

### Types

A type is one of: a sized type, `Bool`, `[T; N]`, a struct (with arguments if generic, such as `Box<U8>`), `&T`, `&mut T`, or a union `A | B | ...` of sized types, `Bool`, and structs.

A type works in every type position: a `let` annotation, a parameter, a return type, a struct field, an array element, and after `is`.

A type alias, `type NAME = T;`, makes NAME and T the same type.

- A generic alias, `type NAME<T, ...> = T;`, takes one argument per parameter at each use, and every parameter must appear in its type.
- An alias follows the scope rules of a struct and may name any type, including another alias.

### Arrays

- `[e1, e2, ...]` has at least one element, all of one type. An element may itself be an array.
- An array keeps its length: no name, position, or reference can take an array of another length.
- `a[i]` reads element `i`, counting from 0.
- Each array has its own storage for its elements.

### Structs

- `struct NAME { field : T, ... }` declares a type, and `NAME { field : value, ... }` builds one.
- Each field is given exactly once, in any order. Only a field declared `mut` can be written.
- A struct moves like an array. It may have no fields, and cannot contain itself.
- A struct name cannot be redeclared where it is visible. Struct names are separate from variable names.

A generic struct, `struct NAME<T, ...> { ... }`, takes one type argument per parameter at each use, such as `Box<U8> { v : 1U8 }`. The arguments replace the parameters before any check runs, so no check sees a parameter. Two uses are the same type when their struct and arguments match.

### Bindings and references

- **Scope:** the bindings and functions visible at one nesting level. A braced block opens a new scope.
- **Binding:** a name, its own value cell, and whether it is `mut`. Only a `mut` binding can be assigned. Assignment updates the nearest binding of that name and keeps its type.
- **Reference:** a value that points to a cell, made by `&x` or `&mut x`. `&a[i]` points to one element. It may go wherever a whole value goes, but is never the operand of an operator.
- **Writable:** `&mut x` needs a `mut` name, or a place reached through a `&mut` reference. A `&mut T` is accepted where `&T` is expected, and is then read-only through that name.
- **Loan:** what a value borrows: a set of owning bindings, each shared or `&mut`. A value holding a reference borrows its owners until its last use.

### Patterns

A **pattern** is a let that takes the parts of a value: `let [a, _, mut c] = array;` or `let { x, y: z } = value;`.

- It is one level deep, and each part is a name or `_`.
- An array pattern has one part per element. A struct pattern names any subset of the fields, each once, and `field: name` renames one.
- A prefix `mut`, or a `mut` on one name, makes names mutable.
- The whole value moves into the pattern.
- A borrowing pattern, `let &[a, b] = arr;`, moves nothing. Each name is an immutable reference to its part, read with `*a`, and the subject must be a plain name.
- A pattern may name its struct, `Some<I32> { field }`. The value must be that struct with the same arguments, or a union member it matches. A struct pattern may be empty, `{}`.

A **pattern test**, `v is [a, b]` or `v is { x, y }`, asks whether a plain name has that shape.

- In the then-branch of an `if` on the test, the names are bound to the parts.
- A shape that does not match is false. A value with no array or struct shape at all, such as a number or a reference, is a static error.

### Blocks and control flow

- **Block statement:** `{ statements }` with no final expression. It runs in a child scope, takes no `;`, and can assign outer `mut` bindings.
- **Block expression:** `{ statements; final-expression }`. It may be an operand. It cannot start a statement, so a `;` after one is malformed.
- **If-expression:** `if (condition) a else b`, an operand. The condition and branches are single operands, so `if (true) 2 else 3 + 1` is `(if (true) 2 else 3) + 1`. Only the chosen branch runs.
- **If-statement:** `if (condition) branch [else branch]` with no value. Each branch is a braced block with no final expression, or a single assignment with its own `;`.
- **While-statement:** `while (condition) { statements }`, with no value and no `;`. The body has its own scope and may be empty.
- **Budget:** one loop may run its body 10000 times, and a program may run 1000000 statements and calls in all.

### Functions

- **Declaration:** `fn NAME(param: T, ...) : R => expression;` is a statement, allowed wherever a `let` is. The parameters may be empty, the return type is required, and the body is one expression.
- **Generic function:** `fn NAME<T, ...>(...) : R => expression;`. The parameter types, return type, and body may use the type parameters.
- **Void function:** `fn NAME(...) : Void => { statements };` returns no value.
- **Call:** `NAME(argument, ...)` is an operand. A generic function takes explicit type arguments, `NAME<U8>(...)`.
- Functions and bindings are separate namespaces.

### Results and diagnostics

- **Source text:** the string a Tuff program is written as. It is untrusted: it may come from a user file, a network client, or a model.
- **Interpreter:** the function from source text to a value. `interpretTuff` is the current entry point.
- **Result:** `{ ok: true, value }` or `{ ok: false, error }`. Every stage and the public entry return one, and nothing is thrown.
- **Diagnostic:** an error value with four parts: what the error is, its context (input and location), why it occurred, and how to fix it. It is the only way the interpreter reports failure.
- **Public entry:** the module that exports the public API and nothing else.

## Invariants

### Code

- Dependencies run one way: public entry, interpreter, diagnostics. No layer imports from one above it.
- Source text is parsed, never executed as code.
- Every diagnostic carries all four parts.
- The grammar consumes every token. Input with leftover tokens is rejected whole, never partly evaluated.
- `src/` has no classes and no thrown exceptions.
- Types are declared, never asserted: object type literals, `as` and angle-bracket assertions, `x!`, `any`, `@ts-ignore`, `@ts-expect-error`, and string literal types are banned.
- A blank line follows each `if`, `while`, and `for` statement unless the next statement is also one of them.

Lint enforces the last three.

### Names and calls

- A name is declared before it is read or assigned. Lookup walks outward through enclosing scopes only.
- A function is callable only after its declaration, in that scope or a nested one.
- A body sees its parameters and the names declared before the function, never the function itself, so there is no recursion.
- A later declaration of a name replaces an earlier one.
- Every name in a body must be declared, even if the function is never called.
- A call passes the declared number of arguments. Each argument and the result follow the rules of an annotated `let`.
- An array or struct argument moves into its parameter.

### Generic functions

- The body is checked once, with each type parameter opaque: equal only to itself. It may move, store, and return a `T`, but not use it as a number.
- Each call substitutes its type arguments into the parameter and result types, and the run binds them for the body. No check sees an unresolved parameter from a call.
- `x is U8` on an opaque `T` reads the run-time value and gives a boolean. It never narrows `T`.

### this and out let

- A bare `this` is a struct value of the names in scope: inside a fn, its parameters and the body names visible there; outside any fn, the root names. Names of closed blocks are not in it.
- Its fields are sorted by name. A plain number is an I32 field, a scalar is copied, and an aggregate moves when `this` is moved.
- `this.name` reads, assigns, and indexes a name from that same set, so an outer name is unknown to it inside a fn. `this.f()` calls a fn by the same rule.
- `this` is never a binding, and `this.name` never reads a field of a struct value.
- A fn whose body ends in a bare `this` needs no return type. Its name is the struct type, and its fields are the `out` names of the body. Any other fn needs a declared return type.
- `out let x = ...` exports `x` as a field, and a plain `let x` does not. `out let mut` makes the field mutable.
- A later plain `let` of the same name removes the field.
- An `out let` outside any fn, or a second `out let` of one name in a fn, is malformed.

### Out fns

`out fn NAME(out p : T, ...) => body;` in a fn body is a method of the struct that fn returns, called as `NAME.f(...)`.

- Its body sees only the fn's out lets (the receiver's fields) and its own `out` params (the call's arguments). A call moves nothing and reads no other name.
- A plain param in an out fn, or an `out` param in any other fn, is malformed.
- A field and a method of one fn cannot share a name.
- It may take a receiver first, in any receiver form. The receiver is the struct the fn returns, and names the nearest enclosing fn without a return type.
- An out fn in a fn with a declared return type is malformed, since no struct has it. An out let or out fn inside an out fn body is malformed, since the body exports nothing.

Bodies are checked after the struct is known, so fields include out lets declared after the out fn. A fn without a return type is therefore checked twice: once to find its struct, then with the out fn bodies. A nested such fn is skipped in the first pass, so nesting cost grows linearly.

### Out fn return types

An out fn's result type is the type of its body, which must be known and not a reference. It may instead declare one of two return types:

- `Void`: it gives no value and may change the out lets.
- `&mut NAME.this`: it may change the out lets and returns a reference to its receiver, which must be a `&mut` receiver.

For both, the name it is called through must be `mut`, and each out let it assigns must be declared `out let mut`. Both are checked before running. A call writes that name, so using a live reference to it is a misuse.

### Receiver fns

`fn f(RECEIVER, ...) => body;` declares a method of the struct NAME. The receiver is the first parameter, in one of three forms, and `NAME.this.field` reads a field of it:

- `&NAME.this`: a shared reference. The method cannot write it.
- `&mut NAME.this`: a mutable reference. The method may assign its fields, and the caller's name must be `mut`.
- `NAME.this`: the struct value, which the call moves into the method.

Further rules:

- The method cannot write the receiver name itself, but may copy it into a `mut` let.
- A receiver fn may declare a return type. Without one, its body's type must not be a reference.
- The receiver at a call must be a struct value: `r.f()` with `let r = &p` cannot call a receiver fn (it can call an out fn).
- A receiver fn cannot share a name with a method of its struct.
- A write through a name that holds a shared reference to a struct is refused, even through a let copy.
- `&NAME.this` and `&mut NAME.this` are written only as call arguments. `let q = NAME.this` binds the receiver under another name.
- The body sees the names visible where the fn is declared, plus the receiver and params.

### Method calls

- `NAME.f(...)` calls the out fn `f` of NAME's struct if it has one. Otherwise it calls the plain fn `f`, whose first parameter is a reference to that struct, with `&NAME` as the first argument. NAME is still usable afterwards.
- `EXPR.f(...)` on a value that is not a name, such as `Counter().increment()`, holds the value in a `mut` temporary. The temporary lives until the end of the suffix chain, so `Counter().increment().increment().amount` is one block.
- A method that returns a reference to its receiver gives a result that carries a mutable loan on the receiver.
- A reference to a temporary cannot leave its chain, so `let r = Counter().increment();` is a reference misuse.

### Void

- `Void` is only written as a return type.
- A call to a Void fn is a statement, such as `g();`. Using its value is refused: in a let, an argument, an operand, the final value of a block, or the program. A let of a block whose result is Void is refused too.
- A Void body may be braced and end in a statement, or be empty. It may assign outer `mut` names.
- A Void body cannot give a value, such as `{ 5I32 }`, or end in a Void call, such as `{ g() }`.

### Assignment

- `NAME[index]... = expression;` writes one element, and `NAME.field = expression;` one field, possibly through a longer path.
- The name must be `let mut` or a `&mut` reference, every field on the path must be `mut`, and the value must have the part's type.
- `NAME op= expression;` (op one of `+ - * /`) stores `NAME op expression`, with the rules of `=`. The same holds for `*NAME op= expression;`.
- An index outside the array is an `index-out-of-range` diagnostic when the program runs.

### Programs, conditions, and match

- A program ends in an expression that is a number or boolean. An array, struct, or reference result is rejected as a type mismatch.
- Conditions are booleans. The two branches of an if-expression have compatible types.
- `match (value) { case PATTERN => value; ... }` on a number or boolean takes literal or `_` patterns of the value's type, fitting a sized value.
- `_` comes last. The cases cover every value, their results have compatible types, and only the first match runs.

### Shape cases

A match on an array or struct takes shape cases, such as `case [a, b] => a + b;` or `case { x, y } => x;`.

- A shape case covers every value of its shape, so `_` is not needed. Its names are visible only in its own value.
- A shape that cannot fit a known subject, such as `[a, b]` on a length-3 array, is a static error.
- An aggregate subject needs at least one shape case.
- The subject moves whole, unless every shape case is borrowed: `case &[a, b] => *a + *b;` borrows the parts of a named subject.
- Borrowed and consuming shape cases cannot share a match, since each covers every value of its shape.
- A case that an earlier one already covers is an error.

### References

- `*` passes through one reference. A `*` chain read ends at a number or boolean.
- An array or struct behind a reference is used by element or field, `r[0]` or `r.x`, never whole with `*`.
- A write through a `*` chain needs the last reference passed to be `&mut`. Earlier shared ones do not block it.
- Such a write may replace a number, a boolean, or a reference.
- Repointing a reference name, `r = &y;`, needs `let mut r`.
- `&T` points to exactly `T`: a plain number does not satisfy `&I32`, because a later write would change the cell's type.
- Behind a `&mut`, mutability and type must match exactly.

One compatibility rule decides every place that accepts a type: lets, arguments, results, fields, elements, assignments, and joining if and match results.

### Moves and borrows

These are conservative checks made before the program runs.

- Arrays and structs move. A moved element blocks use of its whole array until reassigned. A move in one branch or in a loop counts as a possible move.
- While a value that borrows an owner is used later, the owner cannot be moved or written. It cannot be read while a `&mut` borrow is used later.
- A reference cannot outlive its owner, whether it leaves through a block result, an outer variable, a container, a function result, or a `&mut` argument.
- A reference is an error once its owner has moved.
- A call that returns references borrows from every reference argument and everything the function captures.
- A `&mut` reachable through any argument may receive any reference the call can see.
- What holds for one run of a loop body holds for any number of runs.
- A function's effects on captured names happen again at each call. Its stores also count at the declaration.
- A pattern test reads its operand and moves nothing. Its names are copies of the parts, or immutable references with `v is &[a, b]`.

### Operators

Precedence, loosest first: `||`, `&&`, equality (`==` `!=` `is`), ordering (`<` `>` `<=` `>=`), `+` `-`, `*` `/`, prefix `!`. Binary operators associate to the left.

- `+ - * /` take two numbers of one type and give that type. Ordering takes the same and gives a boolean.
- `==` and `!=` take two values of one type and give a boolean.
- `&&`, `||`, and `!` take booleans only, and `&&` and `||` short-circuit. Numbers and booleans never convert.
- Arrays, structs, and references take no operator.
- A result outside a sized type's range is an `overflow` diagnostic at run time.

### Literals and numbers

- A literal may take a size suffix, `100U8`. One outside its range is an `overflow` diagnostic.
- A plain number takes the sized type of the other operand in `+ - * /`, so `1 + 2U8` is U8.
- It takes the type of the name, element, or field it is assigned to, so `let mut x = 0U8; x = 1;` stores 1.
- It takes a sized `T` where `T` is declared: a let annotation, an argument, or a return value.
- It takes the sized type of the other result in an if or match, so `if (true) { 300 } else { 1U8 }` overflows.
- In each case the value must fit. Comparisons and `==` still refuse the mix.

Otherwise, a value given to `let x: T` must already have type `T`.

### The is test and aliases

- `x is T` gives 1 when `x` has type `T`, else 0, without error.
- A plain number matches a sized type whose range holds it. A boolean matches only `Bool`.
- An array matches `[T; N]` by length and elements.
- A reference matches `&T` when its target is exactly `T`, and a `&mut` reference also matches `&T`.
- `Number` is not a type.
- The parser resolves an alias, so no check sees its name, and an alias name is not a value.
- A struct literal needs the struct's own name, not an alias.

### Unions

- A union holds a value of one member. A member that is a union is flattened into its members.
- A value fits a union when exactly one member holds it, so a plain number that fits two is an error.
- A union may have struct members, `Some<T> | None<T>`. A match on it needs a named case per member, or `_`.
- In the then-branch of `if (x is T)`, `x` has type `T`. In the else-branch it has the members left over.
- A narrowed name cannot be assigned in that branch, directly or by a call whose body assigns it.
- A union name cannot be borrowed with `&mut`.
- An operator on a union value is an error until it is narrowed.

## Structure

![Dependency direction between layers](diagrams/architecture-layers.svg)

Dependencies run one way: diagnostics, syntax modules, semantic modules, then `interpret-tuff.ts`. A module imports only from modules earlier in that order. A module that needs a function from one that imports it receives the function as a parameter, so no two files import each other.

![Module dependency graph](diagrams/modules.svg)

In the graph, each folder is a box, and an arrow joins two neighbors in one box: the parts of the two paths where they first differ. Red arrows are in a cycle between folders, blue ones go into or out of a folder, grey ones go from file to file, and dashed ones import only types. A green box imports nothing outside itself, and a purple box does.

Regenerate it with `bun run diagram`, or keep it current with `bun run diagram:watch`.

### Top level

- `index.ts`: public entry. Re-exports only.
- `src/interpret/interpret-tuff.ts`: wires tokenize, parse, check, the move and borrow check, and evaluate.
- `src/diagnostics/`: the diagnostic type, formatting, and input truncation. Shared by all layers.
- `scripts/`: developer tooling. It draws the module graph, and with `--check` fails on any import cycle between files or folders. Nothing in `src/` imports it.

### Syntax: core

- `tokenize.ts`: source text to tokens with positions. Knows characters, not grammar.
- `ast.ts`: statement, expression, and type shapes. No logic.
- `parse.ts`: parser entry point.
- `parse-expr.ts`: one grammar rule per function, with precedence encoded in the rules. Array literals and suffixes live here.
- `parse-base.ts`: parser context and error helpers.
- `parse-ref.ts`: `&[mut] NAME[index]...`.
- `access.ts`: the path of an assignment or read, shared with the checks.

### Syntax: forms

- `parse-match.ts`, `parse-struct-literal.ts`: match and struct literals.
- `parse-call.ts`: calls, with optional type arguments, and method calls on a value that is not a name.
- `parse-pattern.ts`: let patterns, the `is` test, and their name checks.
- `statements/`: blocks, assignments, `if`, `while`, `fn`, `struct`, and `type`. A this-fn with a braced body takes an optional `;`, and every other fn needs one.
- `statements/parse-type-params.ts`: the `<T, ...>` list after a `fn` or `struct` name.
- `types/parse-type.ts`: every type form.
- `types/instantiate.ts`: replaces a generic struct's parameters with arguments.
- `types/same-type.ts`: struct identity. `types/type-name.ts`: type names in messages.

### Semantics: core

- `check.ts`: infers types in every branch before anything runs.
- `check-ref.ts`: static rules for making, reading, and writing through references.
- `evaluate.ts`: tree and scope to a value. Does no parsing.
- `scope.ts`: bindings, functions, lookup, stores, and the step budget.
- `narrow.ts`: kinds inside each branch of an `is` test, and assignment to narrowed names.
- `match.ts`: case rules, shape cases, and selection.
- `patterns.ts`: the names a let pattern binds, with their kinds and run-time parts.

### Semantics: calls

- `functions.ts`: static and run-time rules for declarations and calls.
- `method-call.ts`: runs `NAME.f(...)` on a struct, with a body that sees only its fields and params.
- `out-fn.ts`: checks an out fn.
- `receiver-call.ts`: the plain call `f(&NAME, ...)` that `NAME.f(...)` stands for, shared by checking and running.
- `void-call.ts`: refuses a Void call wherever its value is used.
- `call-errors.ts`: diagnostics of a call, shared by checking and running.
- `name-keys.ts`: the keys that mark names in the checker's name map. Imports nothing.
- `this-scope.ts`: a bare `this` and `this.name`, checked and run.

### Semantics: types and parts

- `types/kinds.ts`: kinds of values, the compatibility relation, and the join of two kinds.
- `types/operate.ts`: value and cell models, and operator meaning.
- `types/type-test.ts`: type matching, annotation, and `is`.
- `types/this-result.ts`: the checked struct of a this-fn. The parser gives it a placeholder return type, checking records the result on it, and readers use `resolveStruct`.
- `arrays/evaluate-array.ts`, `assign-element.ts`, `references.ts`: array access, element writes, and `&` and `*` at run time.
- `arrays/field-cell.ts`, `kind-lengths.ts`: field lookup and length compatibility.
- `structs/`: literal and path-write checks, and struct evaluation.

`arrays/` never imports `structs/`.

### Semantics: the borrow checker

`semantics/borrow/` holds everything about moves and loans.

- `moves.ts`: walks statements and expressions.
- `walk-borrows.ts`: references, containers, and calls.
- `flow.ts`: the state at one point, with pure copy and join helpers.
- `summaries.ts`: what a function does to outer names and parameters, replayed at each call.
- `loans.ts`: loan sets and which kinds can hold a reference.
- `borrow-conflicts.ts`: the last-use check and its diagnostics.

Loans form a graph, so a change to what a holder borrows reaches everyone who borrows that holder. Branches get distinct binding ids, and loops run to a fixed point.

### Folders and tests

Syntax modules live in `src/interpret/syntax/` and semantic modules in `src/interpret/semantics/`, grouped by responsibility. A folder holds at most 10 files and 10 subfolders. The root holds only configuration and the public entry, and diagrams live in `diagrams/`.

Tests live in `tests/`, with interpreter tests in `tests/interpret/` grouped by language feature, lint-rule tests in `tests/config/`, and script tests in `tests/scripts/`. Production modules never sit beside tests or import from `tests/`.

## Potential Problems

### Statements and blocks

- **Unchosen branch names:** an unknown name in an unrun branch, `zz` in `if (true) 1U8 else zz`, is reported only when that branch runs.
- **Statement or expression if:** an `if` that starts a statement is a statement only when braced branches have no final expression and bare branches are assignments. A `let` in a bare branch is malformed. Each branch is parsed once, so parse time stays linear.
- **Leading-brace scan:** whether a leading brace starts a statement or expression depends on what precedes its `}`. A `;` after a block is checked on tokens, since empty-statement blocks are stored as bare expressions.
- **Nesting depth:** the parser and evaluator recurse per level, bounded only by `MAX_SOURCE_LENGTH`. Raising it needs a depth limit first, or a `RangeError` escapes as a non-diagnostic.

### Operator surprises

Each fix text must tell the user the way out.

- **Suffix on every operand:** `let x = 1U8; x == 1` is a type mismatch. Suffix the literal.
- **`is` binding:** `1 == 1 is U8` is `(1 == 1) is U8`. Parenthesize.
- **Single-operand branches:** `if (true) 2 * 3 else 4` is rejected, and `if (true) 1 else 2 == 2` gives 0.
- **Chained comparisons:** `1 < 2 < 3` is a type mismatch. Write a range test.
- **Ampersand lexing:** `&&x` is one `&&` token, and `a && &x` puts a reference in an operand.

### Borrow checker limits

Cells are garbage collected, so a hole in the checker would give a silently wrong answer, not a crash.

- **Conservative replay:** a call repeats every access, use, and store of the body on every path, so some safe programs are rejected.
- **One walk per body:** a body is checked once, where declared. A move inside it does not leave the outer name moved.
- **Loop cost:** each loop body is walked at least twice, so check time doubles per nesting level.
- **Opaque moves:** `T` may be an array, so `[x, x]` with `x : T` is a use-after-move even if every call passes a number.
- **Pattern moves:** `let { x } = p;` leaves `p.y` unusable. A partial move would need per-field tracking.
- **Borrowing patterns:** the subject cannot be written while a name is still used.
- **Exclusivity is undecided:** `&mut x` can be written through while `&x` is still used later.

### Static and runtime split

- **Unknown kinds:** a kind or length unknown before running is checked at run time. The borrow checker assumes it holds references.
- **Bare this numbers:** each plain number in scope is an I32 field, so one out of range makes every use of `this` overflow, even if unread.
- **Arithmetic under an annotation:** a literal inside arithmetic is range-checked only when it runs.
- **No-case diagnostic:** exhaustive matching makes the run-time match failure a backstop only.
- **Type parameters:** a function declared in a generic body cannot name the outer parameter in its signature. A let in it that names one is reported as a malformed expression only when it runs.

### Runtime and tooling

- **Loop budget:** only statement runs and calls are counted. Conditions and operands are bounded by the source cap alone.
- **Array copies:** reading an array name copies it recursively, even after a move was proved.
- **Moves through references:** `let x = r[0];` copies and is never a static move.
- **Error precedence:** a use-after-move is reported before a borrow conflict.
- **Integer limits:** plain numbers are exact only in the safe integer range, and division truncates toward zero.
- **Hardcoded locations:** diagnostics name files through one `FILES` table, updated by hand when a stage moves.

## Future Work

### Functional Requirements

#### Language

- Let a union member be an array or reference. The move and borrow checks must then treat union values.
- Accept a mixed-member array literal as an argument or return value, not only under a let annotation.
- Allow `&mut` of a union name, checking writes while it is narrowed.
- Accept the full Tuff grammar: unary `-` and decimals.
- Let a loop stop early with `break` and `continue`.
- Let a pattern take the parts of a reference, `let [a, b] = r;`, without moving the array. Until then, the fix text must name the index form.
- Allow compound assignment to an element or field, `a[i] += 1;`.
- Allow `&pt.x`, so a field can be borrowed like an element.
- Report the line and column of the failing character in every diagnostic.

#### Checking

- Type-check the whole program before running it.
- Decide whether `&mut` is exclusive, and enforce it.
- Decide whether a shape case should read its subject without moving it, as a pattern test does.
- Accept a nested block ending in bare `this` as the last value of a fn body, `{ let y = 2U8; this }`. Only `{ this }` works today.
- Accept a Void body that ends in a Void call, `{ g() }`.
- Let `Counter().increment().amount` pass the borrow check. The walker does not know the kind of that field, so it keeps the loans.
- Name the temporary clearly in every message. Some still show ` receiver N`.

### Nonfunctional Requirements

#### Maintainability

- Make `InterpretTuffError` a discriminated union on `reason`.
- Enforce folder-size and nesting-depth limits by lint.
- Run every lint check through the one `lint` script.
- Restore a lint check that declarations are readonly, independent of file order.
- Keep each parser and evaluator function to one grammar rule, with cursor and scope passed explicitly.
- Cite a test for each grammar rule in `parse.ts`.
- Fail the lint run when `diagrams/modules.svg` is stale.

#### Performance

- Move an array to its new owner without copying it.
- Index borrowers by owner, and append borrow events without copying the list.
- Keep parsing, checking, and error formatting near linear in input length. Nested loop checks are exponential now.
- Profile and benchmark before changing structure for speed.

#### Security Concerns

- **Untrusted input:** source text can come from files and network clients. It must never be executed. It is capped at 1024 characters, and every echoed fragment is cut to 16.
- **Data exposure:** diagnostics may be logged, and echoed fragments are raw user text. No redaction exists.
- **Missing controls:** there are no fuzz or property tests. Arbitrary input must evaluate or return a diagnostic, and a generator should check that accepted programs never break a borrow invariant.
