# Architecture: tuffc

## Definitions

- **Source text:** the string a Tuff program is written as. Untrusted: it may come from a user file, a network client, or a model.
- **Interpreter:** the function that turns source text into a value. `interpretTuff` is the current entry point.
- **Diagnostic:** a structured error value with four parts: what the error is, the context that caused it (input and location), why it occurred, and how to fix it. Diagnostics are the only failure channel the interpreter exposes.
- **Public entry:** the module that exports the public API and nothing else.

Invariants:

- Dependency direction is one way: public entry, then interpreter, then diagnostics. No layer imports from a layer above it.
- Input is never evaluated as code. Source text is parsed, not executed.
- Every diagnostic carries all four parts listed above.

## Structure

![Dependency direction between layers](architecture-layers.svg)

Target module layout:

- `index.ts`: public entry. Re-exports only.
- `src/interpret/`: the interpreter, one production (grammar rule) per file. Parsing and evaluation stay in separate files.
- `src/diagnostics/`: the diagnostic type and its formatting. Shared by all layers.
- Tests sit next to the module they cover (`*.test.ts`).

Folders hold at most 10 direct files and 10 direct subdirectories. Split by responsibility when a folder reaches that count.

## Potential Problems

- **Exception-based failure:** diagnostics are thrown. Callers must remember to catch them, and the type system does not show that a function can throw.
- **Hardcoded location:** the diagnostic text names the file through a constant in `src/interpret/interpret-tuff.ts`. Moving the function requires updating that constant by hand.

## Future Work

### Functional Requirements

- Accept the full Tuff grammar: signs, decimals, operators, and parentheses. Today only unsigned decimal integers are accepted.
- Report the line and column of the failing character in every diagnostic.
- Return a typed result for each interpretation, so callers can branch without catching exceptions.

### Nonfunctional Requirements

#### Maintainability

- Add a `lint` script to `package.json`. The README already tells contributors to run `bun lint`, but no such script exists.
- Replace thrown errors with a Result type, and make diagnostics a discriminated union rather than string messages.
- Keep each function and file within the project's size limits, enforced by a linter.

#### Performance

- Parsing and error formatting should run in time linear in input length. The current 1024-character cap bounds this, but the bound is a fixed constant, not a measured budget.
- Measure parsing with a benchmark before optimizing it. Profile before changing structure for speed.

#### Security Concerns

- **Untrusted input:** source text can come from files and network clients. The interpreter must never execute it. It is capped at 1024 characters and echoes at most 16 characters into diagnostics.
- **Data exposure:** diagnostics may be logged. The echoed prefix is still raw input, so a log can carry user text. No redaction is in place.
- **Missing controls:** no fuzz tests for the number parser.
