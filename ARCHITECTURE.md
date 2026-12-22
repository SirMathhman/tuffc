# Architecture: tuffc

## Definitions

### Values and bindings

- **Identifier:** a name made of letters and underscores, which may contain digits after the first character. `let`, `mut`, `true`, `false`, `fn`, `match`, `case`, and the type names (`Bool`, `U8`, `U16`, `U32`, `I8`, `I16`, `I32`) are reserved and cannot be names.
- **Value:** a typed number, boolean, array, or struct. A number is either a plain Number or a sized integer (U8, U16, U32, I8, I16, I32) with its own fixed range. Boolean values retain their boolean kind inside the evaluator; the public numeric result maps `true` to 1 and `false` to 0.
- **Array:** `[e1, e2, ...]`, with at least one element. Every element has one type, and an element may itself be an array. Nested arrays must agree on their element type, though the elements of one array may differ in length. Each array keeps its length: a name, or any position that holds an array, cannot take an array of another length, so assigning one there is an error. `a[i]` reads element `i` from 0 up to one less than the length, and `a[i][j]` chains. The index is any expression that gives a number, and each array has its own storage for its elements. A reference to an array is read and written as `r[i]`; `*r` cannot read or write a whole array.
- **Struct:** `struct NAME { field : T, ... }` declares a named type, and `NAME { field : value, ... }` builds one. Each field is given exactly once, in any order. A field is written only when it is declared `mut`, and a struct is moved like an array. A struct name works everywhere a type does, and it cannot be redeclared where it is visible. A struct cannot contain itself, so recursive structs are rejected. Struct names are separate from variable names, so a variable may share a struct's name.
- **Scope:** the bindings and functions visible at one nesting level. The top level is the root scope. A braced block opens a new scope whose parent is the enclosing scope.
- **Binding:** either a value binding or a reference binding. A value binding holds a name, its own typed value cell, and whether it is `mut`. A reference binding holds a name, whether it is `mut`, whether it is shared or `&mut`, the value cell at the end of its chain, and `target`, the binding it was borrowed from. Only a `mut` binding can be assigned, and assignment updates the nearest enclosing binding of that name without changing its value kind.
- **Reference:** a binding made with `let y = &x;` or `let y = &mut x;`. `x` may be a value or another reference, so `let z = &y;` borrows a reference. A reference shares the cell of the value at the end of its chain, so reads through `*y` see later changes. Only `&mut` allows writes. A reference may also point to one element of an array, as in `let r = &a[i];`.

### Blocks

- **Block statement:** `{ statements }` with no final expression. It runs its statements in a child scope, takes no `;`, and can assign outer `mut` bindings.
- **Block expression:** `{ statements; final-expression }`. It has a value and may be an operand, as in `{ 2 + 3 } * 4`. It cannot start a statement, so a `;` after one is malformed.

### Conditionals

- **If-expression:** `if (condition) thenBranch else elseBranch`. It is an operand, so it may appear anywhere an operand can. The condition and each branch are single operands, so `if (true) 2 else 3 + 1` is `(if (true) 2 else 3) + 1`. Only the branch the condition selects runs.
- **If-statement:** `if (condition) branch [else branch]` with no value. Each branch is a braced block with no final expression, or a single assignment. The else part is optional. A braced branch takes no `;`; a bare assignment branch ends with its own `;`, so `if (c) x = 2; else x = 3;` has one `;` per assignment.

### Loops

- **While-statement:** `while (condition) { statements }` with no value and no `;` after it. The condition is checked before each run of the body, and the body runs in its own scope. A loop that runs its body more than 10000 times stops with a loop-limit diagnostic. That limit applies to each loop's own runs. Every statement run and every call also draws on one budget of 1000000 for the whole program, so nested loops stop at that total. An empty body `{}` is a valid loop body, and a statement-form if branch may be empty too.

### Functions

- **Function declaration:** `fn NAME(param: T, ...) : R => expression;` is a statement, allowed wherever a `let` is. The parameter list may be empty, the return type is required, and the body is one expression. `T` and `R` are any type `is` accepts.
- **Call:** `NAME(argument, ...)`, an operand. Functions and bindings are separate namespaces.

### Results and diagnostics

- **Source text:** the string a Tuff program is written as. Untrusted: it may come from a user file, a network client, or a model.
- **Interpreter:** the function that turns source text into a value. `interpretTuff` is the current entry point.
- **Diagnostic:** a structured error value with four parts: what the error is, the context that caused it (input and location), why it occurred, and how to fix it. Diagnostics are the only failure channel the interpreter exposes.
- **Public entry:** the module that exports the public API and nothing else.
- **Result:** a discriminated union of `{ ok: true, value }` and `{ ok: false, error }`. Every stage and the public entry return one; nothing is thrown.

### Invariants: layers and input

- Dependency direction is one way: public entry, then interpreter, then diagnostics. No layer imports from a layer above it.
- Input is never evaluated as code. Source text is parsed, not executed.
- Every diagnostic carries all four parts listed above.
- Every token of the source is consumed by the grammar. Input with leftover tokens is rejected as a whole, never partly evaluated.
- No classes and no thrown exceptions in `src/`. Failures are values, and the lint configuration enforces both rules as errors.
- Types are declared, never asserted. Object type literals, `as` and angle-bracket assertions, non-null assertions (`x!`), `any`, and `@ts-ignore` or `@ts-expect-error` comments are banned everywhere. The lint configuration enforces each as an error. Narrow a value with a type guard instead. String literal types, including template literal types, are banned as well: a fixed string is an enum member, and a type position never holds a string value.
- Blank lines separate control flow. A blank line follows each `if`, `while`, and `for` statement unless the next statement is also one of them. The lint configuration enforces this.

### Invariants: language

- A name must be declared before it is read or assigned. Lookup walks outward through enclosing scopes only.
- A function can be called only by the statements after its declaration, in that scope or a nested one. Its body sees its parameters and the names declared before it, never itself, so recursion is impossible. A later declaration of the same name replaces an earlier one. Every name in a body must be declared when the function is declared, even if the function is never called.
- A call passes the declared number of arguments. Each argument and the result follow the rules of an annotated `let` for the declared type. An array argument moves into its parameter. Each call spends one step of the program's budget.
- A reference is created only as the whole initializer of a let, and it is never read as a value. Its value is read or written only through a `*` chain: each `*` passes through one reference, and the chain must end at a typed value.
- A statement if's condition is a boolean. Its branches run in their own scope, and it has no value.
- `NAME[index]... = expression;` writes one element. The name must be `mut`, each index is a number, and the value has the element's type. Whole-array assignment `NAME = [...]` follows the same rules as a scalar assignment.
- A reference to an array, or to one element, is made with `let r = &[mut] a[i]...;`. Writes through `r[i] = v;` follow the `*` rule: the last reference in the chain must be `&mut`. `*r` on an array is rejected, since arrays are written one element at a time.
- Arrays move. `let b = a;`, `x = a;`, `[a]`, and `let x = outer[i];` (when that element is an array) move that element out of `outer`. Until that same element is reassigned, `outer` cannot be used at all, not even its other elements. A moved name cannot be used until it is given a new value with `let mut`. A move in one branch of an if, or in a loop, counts as a possible move. A borrow lasts until its last use. A move or write of the owner is an error while a reference that borrows it is used later, and a read of the owner is an error only while a `&mut` borrow is used later. A reference is an error once its array has moved. Moving an element with a non-literal index moves the whole array.
- An array's elements all have the same type. A program whose final value is an array is rejected, since the result is a number. An index outside the array is an `index-out-of-range` diagnostic when the program runs, because the index is an expression that is only known then.
- A field is written as `NAME.field = expression;` (or through a longer path such as `NAME.a.x = ...`, or `NAME[i].x = ...`). The name must be `let mut`, and every field on the path must be declared `mut`. A field is read with `.field` through any name that can read it, including a shared or `&mut` reference, so `let r = &p; r.x` reads and `let r = &mut p; r.x = v;` writes.- A compound assignment `NAME op= expression;` (with op one of `+ - * /`) stores `NAME op expression`. It reads the target first, and it follows the same rules as `=`: the target must be mutable and the kinds must match. The same holds for `*NAME op= expression;`.
- Booleans are valid expression values and binding initializers. `true` maps to public result 1 and `false` to 0, but arithmetic accepts numbers only; mutable assignment preserves the binding's original value kind.
- A write through a `*` chain is allowed only when the last reference the chain passes through is `&mut`. Shared references earlier in the chain do not block it: `let mut x = 1; let mut y = &mut x; let z = &y; **z = 2;` is valid.
- A program ends in a final expression. The top level can never be a block statement, and a block with no final expression is always a block statement.
- An if-expression's condition is a boolean, and its two branches have the same type. Because only the selected branch runs, the branch types are checked on the tree by `check.ts`, never by running both branches.
- `match (value) { case PATTERN => value; ... }` takes a number or boolean value. Each pattern is a number or boolean literal, or `_`, which matches any value. A pattern must have the value's type, and a plain number pattern must fit a sized value. The cases cover every value when `_` is one of them or both `true` and `false` are. `_` must be the last case, and the values of the cases must have the same type. Only the first matching case runs.

### Invariants: operators

- Precedence, loosest first: `||`, `&&`, equality (`==` `!=` `is`), ordering (`<` `>` `<=` `>=`), `+` `-`, `*` `/`, then prefix `!`. Binary operators associate to the left, so `1 < 2 == true` is valid and `1 < 2 == 2 < 3` compares two booleans.
- `+ - * /` take two operands of the same numeric type and give that type. `< > <= >=` take two operands of the same numeric type and give a boolean. A result outside a sized type's range is an `overflow` diagnostic when the program runs.
- A number literal may take a size suffix: `100U8`, `1U16`, `1U32`, `1I8`, `1I16`, or `1I32`. A literal outside its range is an `overflow` diagnostic. A plain number does not mix with a sized integer, so `1U8 + 1` is a type error.
- `==` and `!=` take two values of the same type and give a boolean.
- `let x: T = value;` gives x the type T, where T is any type that `is` accepts, including Bool. A plain number takes a sized T when its value fits, and any other value must already have type T. Otherwise the let is an `overflow` or `type-mismatch` diagnostic, and the compile-time check catches the cases it can see. A reference cannot have an annotation.
- `x is T` gives 1 when x has the type T and 0 otherwise, at the equality level. T is a sized type (`U8`, `U16`, `U32`, `I8`, `I16`, `I32`), `Bool`, or an array type `[T; N]`, where N is a plain number. A suffixed value matches only its own sized type, and a plain number matches a sized type whose range holds it. A boolean matches only `Bool`, and a plain number never matches `Bool`. The name `Number` is not a type, so `1 is Number` is malformed. An array matches when its length is N and each element matches T. Any other value gives 0, with no error. `is` is a reserved word, and so are the type names `Bool`, `U8`, `U16`, `U32`, `I8`, `I16`, and `I32`, so `let Bool = 1;` is malformed.
- `&&`, `||`, and `!` take booleans only. There is no implicit conversion between numbers and booleans.
- `&&` and `||` short-circuit: when the left side decides the result, the right side is not run.
- Arrays take no operator. Any operator with an array operand is a type mismatch, and the fix is to index the array first.

## Structure

![Dependency direction between layers](diagrams/architecture-layers.svg)

Dependencies run one way: diagnostics, then the syntax modules, then the semantic modules, then `interpret-tuff.ts`. A module imports only from modules earlier in that order.

![Module dependency graph](diagrams/modules.svg)

Each folder in the graph is a box. An arrow joins two neighbors in one box: the parts of the importer's path and the imported path where they first differ. So `a.ts` importing `b/c/d.ts` draws `a.ts` to `b/`. Arrows into one box that look alike merge into one line. A red arrow is part of a cycle between folders, a blue one goes into or out of a folder, and a grey one goes from file to file. A dashed arrow imports only types. A green box imports nothing outside itself, and a purple box does. The diagram's legend repeats this.

Regenerate the graph with `bun run diagram`, or keep it current while editing with `bun run diagram:watch`.

- `index.ts`: public entry. Re-exports only.
- `src/interpret/interpret-tuff.ts`: wires the stages together: tokenize, parse, evaluate. `check.ts` and then `moves.ts` run before evaluate.
- `src/diagnostics/`: the diagnostic type, its formatting, and input truncation. Shared by all layers.
- `scripts/`: developer tooling outside `src/`. It reads the import graph of `index.ts` and `src/`, and draws `diagrams/modules.svg`. With `--check` it also reads `scripts/`, and fails on any import cycle, between files or between the files and folders that sit in one folder. It imports nothing from `src/`, and nothing in `src/` imports it.

### Syntax modules

- `tokenize.ts`: source text to tokens, each with its position. Knows characters, not grammar.
- `ast.ts`: the statement and expression types, shared by the parser and every later stage. Holds no logic.
- `parse.ts`: parser entry point. Wires the parser together.
- `parse-expr.ts`: tokens to an expression tree. One grammar rule per function, precedence encoded in the rules. Owns the parser context, which receives the block parser as a parameter so the two files do not import each other.
- `parse-assign.ts`: assignments and the `;` that ends them.
- `parse-if.ts`: the if form, as a statement or an expression. Parses each branch once. It takes the block parser as a parameter, so it does not import parse-block.
- `parse-while.ts`: the while form. Takes the block parser as a parameter, like parse-if.ts.
- `parse-fn.ts`: the `fn` declaration statement. Calls are parsed in `parse-expr.ts`.
- `parse-struct-literal.ts`: `NAME { field : value, ... }`. Checks that each field is given once and that no field is missing. Struct names resolve at parse time through the parser context, so `parse-struct.ts` declares them.
- `access.ts`: the accessor path of an assignment or read, a list of field names and indexes, shared by the parser and the checks.
- `statements/parse-struct.ts`: the `struct` declaration statement.
- `parse-block.ts`: statements and braces.
- `parse-match.ts`: `match (value) { case ... }`. Takes the operand and expression parsers as parameters, so it does not import `parse-expr.ts`.
- `parse-type.ts`: the type after `is`, a sized type, `Bool`, or `[T; N]`. `parse-base.ts` holds the parser context and error helpers that `parse-expr.ts` and `parse-type.ts` share. `ast-type.ts`, beside `ast.ts`, holds the type shapes.
- Array literals and `[index]` suffixes are parsed in `parse-expr.ts`, where the suffix applies to any operand.

### Semantic modules

- `check.ts`: walks the tree before anything runs, in every branch including the ones that would not run. It checks each if's condition kind, that both branches of an if-expression have the same kind, that each assignment's value kind matches its target, and that each operator's operands have the kinds it takes, and it checks each match's cases through `match.ts`. Assignments through `*` chains are not checked, because their kind is not known before running. Unknown names, reference misuse, and forbidden writes are not yet checked here.
- `evaluate.ts`: expression tree and scope to a value. Runs statements. Does no parsing.
- `scope.ts`: bindings, functions, lookup, `*` chain resolution, and the program's step budget. Does not import the evaluator.
- `functions.ts`: the static and runtime rules for declarations and calls. It receives the checker's `inferKind` and the evaluator as parameters, so it imports neither.
- `evaluate-array.ts`: array literals, indexing, and the walk from an array to one element. It receives `evaluate` as a parameter, so the two files do not import each other.
- `references.ts`: `let` with `&` and `*` assignment. Each receives `evaluate` as a parameter, like the array modules.
- `assign-element.ts`: element assignment. Each element has its own cell, so the write changes only that element. It checks the reference chain before writing.
- `moves.ts`: the static move check, run after `check.ts`. It tracks each binding by id, with the paths moved out of it: the whole array, or an element path such as `0` or `0.1`. Branches join their moved paths, a match's cases join the same way, and each loop body is walked twice.
- `flow.ts`: what the move check knows at one point, and the pure helpers that copy and join it.
- `borrow-conflicts.ts`: the last-use check, run after the walk. It compares each owner access with the later uses of the references that borrow it.
- `type-test.ts`: whether a value matches a type after `is`.
- `structs/`: struct checks and evaluation. `check-struct.ts` checks a literal and its fields, `check-place.ts` checks a write to a path, and `evaluate-struct.ts` builds a value. `arrays/field-cell.ts` finds the field a path names; it sits with the array modules, which walk paths, so `arrays/` never imports `structs/`. Each receives the evaluator or checker as a parameter, like the array modules.
- `match.ts`: the static rules for match cases and the runtime choice of the case that runs. Takes the expression evaluator as a parameter, so it does not import `evaluate.ts`.
- `kind-lengths.ts`: the kind helpers for array lengths and the length mismatch error, shared by `check.ts`.
- `operate.ts`: value and type models, and the meaning of each operator on evaluated values. A type is a scalar kind or an array of a type. `operandProblem` holds the operand rules, shared with `check.ts` so both report the same text. Adding an operator changes the token table, one precedence rule, and this module.

### Folders and tests

Syntax modules live in `src/interpret/syntax/`, and semantic modules in `src/interpret/semantics/`. Each is grouped by responsibility: `syntax/types/` and `syntax/statements/`, and `semantics/arrays/` and `semantics/types/`. Folders hold at most 10 direct files and 10 direct subdirectories; past that, group by responsibility into further subfolders. The root holds configuration and the public entry only; diagrams live in `diagrams/`.

Tests live in `tests/`. The interpreter tests in `tests/interpret/` are grouped into `arrays/`, `statements/`, `operators/`, and `types/`, and the rest stay at the top. Production modules never sit beside their tests and never import from `tests/`. Tests of configuration files, such as the lint rules, live in `tests/config/`. Tests of the developer scripts live in `tests/scripts/`.

## Potential Problems

### Language and parsing

- **Statement or expression if:** an if at the start of a statement is a statement only when its braced branches have no final expression and its bare branches are assignments. Otherwise it is an expression. Each branch is parsed once and reused by whichever form is chosen, so parse time stays linear in nesting depth. A `;` after an expression if that contains a block is rejected. A `let` in a bare branch is malformed.
- **Leading-brace scan:** a brace at the start of a statement is a block statement or a block expression, depending on whether a final expression follows its `}`. The parser must scan to the closing brace to decide. Blocks with no statements are stored as bare expressions, so a `;` after a block is checked on tokens rather than on the tree. Any statement containing a block is rejected if it ends in `;`.
- **Nesting depth:** the parser and evaluator recurse once per grouping level (parenthesis, brace, or `!`), and the evaluator once per operator in a left-leaning chain. Nesting depth is bounded only by `MAX_SOURCE_LENGTH`. If that cap is raised, deep input can exhaust the stack, and the resulting `RangeError` is not a diagnostic. Any increase of the cap needs a depth limit first.

### Evaluation and tooling

- **Nested loop budget:** the 10000-run limit applies to each loop separately, so nested loops can run up to the product of their limits, but the program's step budget of 1000000 stops the total. Only statement runs and calls are counted, so loop conditions and the operands of expressions are not budgeted; the source cap bounds those.
- **Unchecked dereferences:** `check.ts` checks the operands of every operator in every branch, so `false && 1` and `if (false) { 1 + true } else 2` are rejected. A `*` operand has no kind until the program runs, so `if (false) { *r + true } else 2` is accepted. Only the untaken branch hides this, so the fix needs a pass that follows references.
- **Function bodies are move-checked once:** the walk happens at the declaration. An outer array that moves between the declaration and a call, and is read by the body, is accepted, and a body that moves an outer array leaves it usable outside. A run copies the array, so neither crashes.
- **Suffix on every operand:** a sized integer combines only with a literal that carries the same suffix, so `let x = 1U8; x + 1` is a type mismatch. The fix text must say to suffix the literal, such as `x + 1U8`, not to remove the suffix from the typed name.
- **Equality-level `is` chains:** `is` binds at the equality level, left to right, so `1 is U8 == 1` is `(1 is U8) == 1`, a type mismatch, and `1 == 1 is U8` is `(1 == 1) is U8`, which gives 0. A reader may expect `is` to bind tighter. The fix text must say to parenthesize.
- **Arithmetic under an annotation:** the compile-time check range-checks every plain literal that can be the value of an annotated let, in every branch of an if, in every array element, in every case of a match, and in a block's result. A literal inside arithmetic is not checked until the program runs, so `let x: U8 = if (true) 1 else (300 + 1); x` gives 1, because the else branch with its arithmetic does not run. Such an arithmetic result is checked at run time only.
- **Unreachable no-case diagnostic:** a match over a number needs `_`, and a match over a boolean needs both `true` and `false` or `_`, so every value has a case. The runtime diagnostic for a value that matches no case cannot be reached with literal patterns. It stays as a backstop, and the static rule is the one that matters.
- **Single-operand branches:** a condition or branch containing an operator must be parenthesized or braced. `if 1 < 2 2 else 3` and `if (true) 2 * 3 else 4` are rejected. `if (true) 1 else 2 == 2` is `(if (true) 1 else 2) == 2`, so it gives 0. The condition is not an expression because `if a *b` would be read as multiplication, not dereference. The fix text must say to parenthesize.
- **Chained comparisons:** `1 < 2 < 3` parses and then fails as a type mismatch. A reader may expect a range test, so the fix text must say how to write one.
- **Write rule through chains:** only the last reference of a `*` chain needs `&mut`, so a shared reference earlier in the chain does not block a write. A reader may expect the opposite, so the diagnostic must name the shared reference that blocks the write.
- **Hardcoded location:** every stage names its file through one `FILES` table in `src/diagnostics/diagnostic.ts`. Moving a stage still requires updating that table by hand, and a test checks each stage's file.
- **Unchecked array references:** `check.ts` does not follow references, so the kind of `r[i]` is unknown before running. A wrong element type through a reference, such as `r[0] + true`, is reported only when the program runs.
- **Unknown lengths:** the static check knows an array's length from a literal, a name, or a branch of an if whose branches agree, and it knows the lengths inside an array only when every element has the same lengths there. A value read through a reference, an if whose branches differ, and a non-uniform literal have unknown lengths at some position. Assigning such a value is checked when it runs, not before.
- **Array copies:** reading an array name copies the whole array, and nested arrays copy recursively. Reading an element copies only that element. A move is checked before running, but at run time it still copies the array, so the copy cost remains.
- **Error precedence:** the move walk reports a use of a moved array before the borrow check runs. So `let a = [1]; let r = &a; let b = a; r[0]` reports use-after-move on `r`, and a program with both a move and a conflicting write may report only one of them. Both are errors; the reason named can differ from the rule that applies first.
- **Moves through references:** the element kind of a reference is unknown before running, so `let x = r[0];` through a reference copies the element and is never a static move. The move check cannot see that an array element is being moved out of a borrowed array.
- **Integer arithmetic limits:** plain Number results are exact only within the safe integer range, and division truncates toward zero. Sized integers are checked against their own range instead, so an overflow is an error, not a wrap. Callers must be told both facts through the diagnostic or the documentation.

## Future Work

### Functional Requirements

- Accept the full Tuff grammar: signed operands (unary `-`) and decimals, in the same expression grammar as the existing operators, grouping, and bindings.
- Type-check the whole program before running it, so an ill-typed program is rejected even where the faulty code would not execute.
- Let a loop stop early with break and continue.
- Let an unsuffixed number take the sized type its context needs, so `let x = 1U8; x + 1` is accepted and `let x: U8 = 1` is possible.
- Compound assignment to an array element, such as `a[i] += 1;`. Only plain `=` is supported for elements now.
- Check element kinds through references, so `r[0] + true` is a static error when `r` borrows an array of numbers.
- Allow a reference to a struct field, such as `let r = &pt.x;`, so a field can be borrowed the way an element can. Until then, a field is reached only through its struct name.
- Report the line and column of the failing character in every diagnostic.

### Nonfunctional Requirements

#### Maintainability

- Make `InterpretTuffError` a discriminated union on `reason`, so each reason carries only the fields it needs.
- Keep each function and file within the project's size limits, enforced by a linter. Enforce a folder-size limit and a nesting-depth limit as well, since recursive descent makes nesting depth the main structural risk.
- Run every lint check through the one `lint` script: ESLint with the functional rules (no thrown statements, immutable types) set as errors, and the circular-dependency check, `bun scripts/diagram.ts --check`. Immutable types are the basis for the Result type.
- Keep the immutability rule on for every file. Where a recursive type needs an exception, suppress that one declaration with a reason, not the rule for a whole file.
- Ban string literal types, including template literal types, in every TypeScript file, with each banned form tested in `tests/config/`.
- Keep each parser and evaluator function to one grammar rule, with the cursor and scope passed explicitly rather than held in closures. A single function that holds the whole grammar exceeds the function-length limit, so the grammar is split across the parser files.
- Add a test for each grammar rule in the comment at the top of `parse.ts`, so each rule cites a test rather than being reverse-engineered from test cases.

#### Performance

- Move an array to its new owner without copying it. Moves are already checked before running, so the copy is only a run-time cost.
- Parsing and error formatting should run in time linear in input length. The current 1024-character cap bounds this, but the bound is a fixed constant, not a measured budget.
- Measure parsing with a benchmark before optimizing it. Profile before changing structure for speed.

#### Security Concerns

- **Untrusted input:** source text can come from files and network clients. The interpreter must never execute it. It is capped at 1024 characters. Every piece of source a diagnostic repeats (input, names, numbers) must be cut to 16 characters.
- **Data exposure:** diagnostics may be logged. Echoed fragments are still raw input, so a log can carry user text. No redaction is in place.
- **Missing controls:** no fuzz or property tests for the tokenizer, parser, and evaluator. Arbitrary input must either evaluate correctly or return a diagnostic.
