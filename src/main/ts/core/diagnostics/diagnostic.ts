import { InterpretTuffReason } from "./reason.ts";
import { detach } from "./locate.ts";

export { InterpretTuffReason };

/** Characters of the input echoed into a diagnostic before it is cut off with "...". */
const MAX_ECHO_LENGTH = 16;

/** Shortens source text so a diagnostic stays bounded. */
export function echoInput(source: string): string {
  return source.length > MAX_ECHO_LENGTH
    ? `${source.slice(0, MAX_ECHO_LENGTH)}...`
    : source;
}

/** The text of a thrown value, cut as every echoed text is. A thrown value may itself throw when it is read. */
export function thrownText(thrown: unknown): string {
  try {
    return echoInput(String(thrown instanceof Error ? thrown.message : thrown));
  } catch {
    return "a value with no text";
  }
}

/**
 * The failure value returned by interpretTuff. The message states what failed,
 * where (the file and the echoed input), why, and how to fix it. The caller
 * passes an input that is already truncated, so the message stays bounded.
 */
export interface InterpretTuffError {
  readonly reason: InterpretTuffReason;
  readonly file: string;
  readonly input: string;
  readonly cause: string;
  readonly why: string;
  readonly fix: string;
  /** The source lines and carets that locate gave, written after the fix. Empty when the message has no position. */
  readonly snippet: string;
  readonly message: string;
}

/** What each kind of temporary holds, by the word its name starts with. */
const TEMPORARIES: Record<string, string> = { called: "the result of a call", awaited: "the awaited future" };

/**
 * Builds an InterpretTuffError from its parts. cause says what failed, why says
 * what made it fail, and fix says how to correct it. The message joins them. Each
 * why and fix is a sentence that ends with its own period.
 */
export function interpretError(
  reason: InterpretTuffReason,
  file: string,
  input: string,
  cause: string,
  why: string,
  fix: string,
): InterpretTuffError {
  // The parser reads each "_" value under a name no source can write, such as "_@5". A message writes it as it was written.
  // It also holds some values in temporaries, under names with a space, such as " called 3". A message says what they hold.
  const written = (text: string): string =>
    text.replace(/_@\d+/g, "_").replace(/(^| |") (called|awaited) \d+"?/g, (_match, before: string, word: string) => `${before === '"' ? "" : before}${TEMPORARIES[word] ?? ""}`);
  const found = detach(written(cause));
  cause = found.text;
  const snippet = found.snippet;
  why = written(why);
  fix = written(fix);
  return {
    reason,
    file,
    input,
    cause,
    why,
    fix,
    snippet,
    message: `interpretTuff failed in ${file} on input ${JSON.stringify(input)}. Cause: ${cause}. Why: ${why} Fix: ${fix}${snippet}`,
  };
}

/** The source file of each stage. */
export interface StageFiles {
  readonly interpretTuff: string;
  readonly tokenize: string;
  readonly parse: string;
  readonly evaluate: string;
  readonly operate: string;
  readonly scope: string;
  readonly check: string;
  readonly moves: string;
  readonly host: string;
  readonly nesting: string;
  readonly cli: string;
}

/** The source file of each stage. Every diagnostic names the stage that produced it. */
export const FILES: StageFiles = {
  interpretTuff: "src/main/ts/interpret/interpret-tuff.ts",
  tokenize: "src/main/ts/core/syntax/base/tokenize.ts",
  parse: "src/main/ts/core/syntax/parse.ts",
  evaluate: "src/main/ts/core/semantics/evaluate.ts",
  operate: "src/main/ts/core/semantics/types/base/operate.ts",
  scope: "src/main/ts/core/semantics/state/scope.ts",
  check: "src/main/ts/core/semantics/checking/check.ts",
  moves: "src/main/ts/core/semantics/borrow/moves.ts",
  host: "src/main/ts/core/semantics/calls/host/host.ts",
  nesting: "src/main/ts/core/syntax/base/nesting.ts",
  cli: "src/main/ts/cli/tuffc.ts",
};
