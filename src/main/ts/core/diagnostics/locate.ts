/**
 * The start of a line that names the module whose text follows it, such as //\u0001lib::A. The linker writes one before the text of each module,
 * so a position can name its module. It is a comment, so the tokenizer reads past it.
 */
export const MODULE_MARK = "//\u0001";

/** A line that holds a module mark, and the name of the module that it gives. */
const MARK_LINE = /^\/\/\u0001(.*)$/gm;

/** The most characters of a line that a snippet shows on each side of the index. */
const MAX_SIDE = 40;

/** The most carets that mark a token. */
const MAX_CARET = 40;

/**
 * Where the character at index lies in source, for a message: its line and column, then the line with a caret line under the
 * token that starts at index. A line longer than the snippet is cut on each side, and marked with "...".
 */
export function locate(source: string, index: number): string {
  const at = Math.min(Math.max(index, 0), source.length);
  const before = source.slice(0, at);
  const lineStart = before.lastIndexOf("\n") + 1;
  const lineEnd = source.indexOf("\n", at) === -1 ? source.length : source.indexOf("\n", at);
  const line = source.slice(lineStart, lineEnd).replace(/\r$/, "");
  const column = at - lineStart;

  const from = Math.max(0, column - MAX_SIDE);
  const to = Math.min(line.length, column + MAX_SIDE);
  // Each control, format and line-separator character is shown as ?, so the source cannot write to a terminal. Each stays one character,
  // so the caret still lines up.
  const shown = `${from > 0 ? "..." : ""}${line.slice(from, to).replaceAll("\t", " ").replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, "?")}${to < line.length ? "..." : ""}`;
  const offset = (from > 0 ? "...".length : 0) + column - from;

  // A token is a run of letters, digits and underscores, or else one other character, such as a parenthesis or an operator.
  const token = /^(\w+|[^\w\s])/.exec(source.slice(at, lineEnd))?.[0].length ?? 0;
  const carets = "^".repeat(Math.min(Math.max(token, 1), MAX_CARET));
  // Lines are counted from the line after the last module mark before the index, since the text of a module follows its mark.
  const mark = [...before.matchAll(MARK_LINE)].at(-1);
  const first = mark === undefined ? 0 : (mark.index ?? 0) + mark[0].length + 1;
  const lineNumber = before.slice(first).split("\n").length;
  const module = mark === undefined ? "" : ` of module ${mark[1] ?? ""}`;
  const gutter = `${lineNumber}`;

  return `line ${lineNumber}, column ${column + 1}${module}\n  ${gutter} | ${shown}\n  ${" ".repeat(gutter.length)} | ${" ".repeat(offset)}${carets}`;
}

/** A snippet block as locate writes it: a numbered source line, and the caret line under it. */
const SNIPPET = /\n {2}\d+ \| [^\n]*\n {2} +\| *\^+/g;

/**
 * The snippets that locate put in a text, taken out of it. Gives the text without them, and the snippets, each with its line break,
 * so a message can write them after its fix.
 */
/** A text with its snippets taken out, and the snippets that were taken out. */
export interface Detached {
  readonly text: string;
  readonly snippet: string;
}

export function detach(text: string): Detached {
  return { text: text.replace(SNIPPET, ""), snippet: [...text.matchAll(SNIPPET)].map((found) => found[0]).join("") };
}
