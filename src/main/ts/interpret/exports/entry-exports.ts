// Reads the out fns at the top level of an entry module, which a compiled file exports to TypeScript. Each "out" is blanked, so
// every later pass sees a plain fn, and each column stays where it was.
import { echoInput, FILES, InterpretTuffReason, interpretError, type InterpretTuffError } from "../../core/diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../core/diagnostics/result.ts";
import { TokenKind, tokenize, type Token } from "../../core/syntax/base/tokenize.ts";

/** The source of an entry module, and the names of the fns it exports. */
export interface EntrySource {
  readonly source: string;
  readonly exports: readonly string[];
}

/** The tokens that stand outside every pair of braces, with the place of each among all the tokens. */
function topTokens(tokens: readonly Token[]): readonly number[] {
  const found: number[] = [];
  let depth = 0;
  for (const [index, token] of tokens.entries()) {
    if (token.kind === TokenKind.CloseBrace) depth -= 1;
    if (depth === 0) found.push(index);
    if (token.kind === TokenKind.OpenBrace) depth += 1;
  }

  return found;
}

function isWord(token: Token | undefined, word: string): boolean {
  return token?.kind === TokenKind.Identifier && token.text === word;
}

/** Whether the "let" at index names a value, as in let x or let mut x, rather than taking names by a pattern. */
function namesValue(tokens: readonly Token[], index: number): boolean {
  const next = isWord(tokens[index + 1], "mut") ? tokens[index + 2] : tokens[index + 1];
  return next?.kind === TokenKind.Identifier;
}

function exportError(entry: string, cause: string, why: string, fix: string): InterpretTuffError {
  return interpretError(InterpretTuffReason.Export, FILES.interpretTuff, echoInput(entry), cause, why, fix);
}

/**
 * The entry's source with each top-level "out" of an out fn blanked, and the names of those fns. A source with no token list is
 * given back as it is, so the front end reports why.
 */
export function entryExports(entry: string, source: string): Result<EntrySource, InterpretTuffError> {
  return tokenize(source).match<Result<EntrySource, InterpretTuffError>>(
    (tokens) => {
      const marks: Token[] = [];
      const exports: string[] = [];
      const declared = new Map<string, number>();
      let bound = false;
      for (const index of topTokens(tokens)) {
        const token = tokens[index];
        if (isWord(token, "let") && namesValue(tokens, index)) bound = true;
        if (!isWord(token, "fn")) continue;

        const name = tokens[index + 1];
        if (name?.kind !== TokenKind.Identifier) continue;

        declared.set(name.text, (declared.get(name.text) ?? 0) + 1);
        const out = tokens[index - 1];
        if (out === undefined || !isWord(out, "out")) continue;

        if (bound) {
          return err(exportError(entry, `the out fn "${echoInput(name.text)}" of the entry module "${echoInput(entry)}" comes after a top-level let`, "TypeScript calls an exported fn without running the program, so a value that a let holds would not exist.", `move "out fn ${echoInput(name.text)}" above the first top-level let, and pass it the values it needs as parameters.`));
        }

        marks.push(out);
        exports.push(name.text);
      }

      const twice = exports.find((name) => (declared.get(name) ?? 0) > 1);
      if (twice !== undefined) {
        return err(exportError(entry, `the entry module "${echoInput(entry)}" declares the exported fn "${echoInput(twice)}" more than once`, "a compiled file exports one value under each name.", `rename one of the fns named "${echoInput(twice)}".`));
      }

      return ok({ source: marks.reduce((text, mark) => `${text.slice(0, mark.index)}   ${text.slice(mark.index + "out".length)}`, source), exports });
    },
    () => ok({ source, exports: [] }),
  );
}
