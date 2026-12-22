# Architecture: tuffc

## Definitions

- **Source text:** the string a Tuff program is written as. Untrusted: it may come from a user file, a network client, or a model.
- **Interpreter:** the function that turns source text into a value. `interpretTuff` is the current entry point.
- **Diagnostic:** a structured error value with four parts: what the error is, the context that caused it (input and location), why it occurred, and how to fix it. Diagnostics are the only failure channel the interpreter exposes.
- **Public entry:** the module that exports the public API and nothing else.
- **Identifier:** a name made of letters and underscores, which may contain digits after the first character. `let` and `mut` are reserved and cannot be names.
- **Scope:** the bindings visible at one nesting level. The top level is the root scope. A braced block opens a new scope whose parent is the enclosing scope.
- **Binding:** a name, its value, and whether it is `mut`. Only a `mut` binding can be assigned, and assignment updates the nearest enclosing binding of that name.

Invariants:

- Dependency direction is one way: public entry, then interpreter, then diagnostics. No layer imports from a layer above it.
- Input is never evaluated as code. Source text is parsed, not executed.
- Every diagnostic carries all four parts listed above.
- Every token of the source is consumed by the grammar. Input with leftover tokens is rejected as a whole, never partly evaluated.
- A name must be declared before it is read or assigned. Lookup walks outward through enclosing scopes only.

## Structure

![Dependency direction between layers](diagrams/architecture-layers.svg)

Target module layout:

- `index.ts`: public entry. Re-exports only.
- `src/interpret/tokenize.ts`: source text to tokens. Knows characters, not grammar.
- `src/interpret/parse.ts`: tokens to statements and an expression tree. One grammar rule per function, precedence encoded in the rules. Parentheses take one expression. The top level and braces take statements, where an expression statement ends in `;`, followed by a final expression. A block with no statements is its bare expression. The parser stays in one file, because expressions and blocks are mutually recursive.
- `src/interpret/evaluate.ts`: expression tree and scope to a value. Runs let and assignment statements against scopes. Does no parsing.
- `src/interpret/interpret-tuff.ts`: wires the three stages together.
- `src/diagnostics/`: the diagnostic type and its formatting. Shared by all layers.
- Tests sit next to the module they cover (`*.test.ts`).

Folders hold at most 10 direct files and 10 direct subdirectories. Split by responsibility when a folder reaches that count. The root holds configuration and the public entry only; diagrams live in `diagrams/`.

## Potential Problems

- **Exception-based failure at the boundary:** the stages return a `Result`, but `interpretTuff` still throws the diagnostic. Callers must remember to catch it, and the type system does not show that the function can throw.
- **Hardcoded location:** each stage names its own file in a constant (for example, `src/interpret/tokenize.ts`). Moving a stage requires updating its constant by hand.
- **Shared error reasons:** callers branch on the reason. Bad characters, malformed expressions, and leftover tokens need distinct reasons, or callers cannot tell them apart.
- **Integer arithmetic limits:** results are exact only within the safe integer range, and division truncates toward zero. Callers must be told both facts through the diagnostic or the documentation.
- **Two lint pipelines:** `bun lint` (configured in `bunfig.toml`) and the ESLint config run separately. Rules set in one do not reach the other, so a rule can look enabled and never fire.
- **Nesting depth:** the parser and evaluator recurse once per grouping level (parenthesis or brace). Nesting depth is bounded only by `MAX_SOURCE_LENGTH`. If that cap is raised, deep input can exhaust the stack, and the resulting `RangeError` is not a diagnostic. Any increase of the cap needs a depth limit first.

## Future Work

### Functional Requirements

- Accept the full Tuff grammar: signed operands, decimals, and unary operators, in the same expression grammar as the existing operators, grouping, and bindings.
- Report the line and column of the failing character in every diagnostic.
- Return a typed result for each interpretation, so callers can branch without catching exceptions.

### Nonfunctional Requirements

#### Maintainability

- Make `interpretTuff` return a `Result` instead of throwing, which changes the public contract. Make diagnostics a discriminated union rather than a class with string messages.
- Keep each function and file within the project's size limits, enforced by a linter. Enforce a folder-size limit and a nesting-depth limit as well, since recursive descent makes nesting depth the main structural risk.
- Run every lint rule through one pipeline, with the functional rules (no thrown statements, immutable types) set as errors. Immutable types are the basis for the Result type above.
- Keep each parser and evaluator function to one grammar rule, with the cursor and scope passed explicitly rather than held in closures. A single function that holds the whole grammar exceeds the function-length limit and cannot be split across files.

#### Performance

- Parsing and error formatting should run in time linear in input length. The current 1024-character cap bounds this, but the bound is a fixed constant, not a measured budget.
- Measure parsing with a benchmark before optimizing it. Profile before changing structure for speed.

#### Security Concerns

- **Untrusted input:** source text can come from files and network clients. The interpreter must never execute it. It is capped at 1024 characters and echoes at most 16 characters into diagnostics.
- **Data exposure:** diagnostics may be logged. The echoed prefix is still raw input, so a log can carry user text. No redaction is in place.
- **Missing controls:** no fuzz or property tests for the tokenizer, parser, and evaluator. Arbitrary input must either evaluate correctly or throw a diagnostic.
