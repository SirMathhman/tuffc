// Finds the native functions that a source module imports. Every extern fn of a source module must take its function from an
// import written before it, since a source module has no other host.
import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError } from "../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../diagnostics/result.ts";
import { TokenKind, type Token } from "./syntax/tokenize.ts";

/** One function that a source module imports from a native library. */
export interface NativeImport {
  readonly name: string;
  readonly library: string;
}

function isWord(token: Token | undefined, text: string): boolean {
  return token?.kind === TokenKind.Identifier && token.text === text;
}

/** The names and library of the import that starts at pos. A malformed one keeps its names, so the front end reports it. */
function importAt(tokens: readonly Token[], pos: number): readonly NativeImport[] {
  const names: string[] = [];
  let at = pos + 2;
  while (at < tokens.length && tokens[at]?.kind !== TokenKind.CloseBrace) {
    const token = tokens[at];
    if (token?.kind === TokenKind.Identifier && token.text !== "extern") names.push(token.text);

    at += 1;
  }

  const library = tokens[at + 3];
  return names.map((name) => ({ name, library: library?.kind === TokenKind.Identifier ? library.text : "" }));
}

/** The imports of the tokens of the source module named module. */
export function scanExterns(tokens: readonly Token[], module: string): Result<readonly NativeImport[], InterpretTuffError> {
  const imports: NativeImport[] = [];
  for (let at = 0; at < tokens.length; at++) {
    if (isWord(tokens[at], "let") && tokens[at + 1]?.kind === TokenKind.OpenBrace && isWord(tokens[at + 2], "extern")) imports.push(...importAt(tokens, at));

    const name = tokens[at + 2];
    if (isWord(tokens[at], "extern") && isWord(tokens[at + 1], "fn") && name?.kind === TokenKind.Identifier && !imports.some((imported) => imported.name === name.text)) {
      return err(
        interpretError(
          InterpretTuffReason.HostFailure,
          FILES.interpretTuff,
          echoInput(module),
          `the extern fn "${echoInput(name.text)}" of the module "${echoInput(module)}" has no import before it`,
          "a source module takes each native function from a library that it names, and no import names this one.",
          `write let { extern ${name.text} } = extern nativeLib; before it, naming the library that has the function.`,
        ),
      );
    }
  }

  return ok(imports);
}
