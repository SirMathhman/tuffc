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
  const shown = `${from > 0 ? "..." : ""}${line.slice(from, to).replaceAll("\t", " ")}${to < line.length ? "..." : ""}`;
  const offset = (from > 0 ? "...".length : 0) + column - from;

  // A token is a run of letters, digits and underscores, or else one other character, such as a parenthesis or an operator.
  const token = /^(\w+|[^\w\s])/.exec(source.slice(at, lineEnd))?.[0].length ?? 0;
  const carets = "^".repeat(Math.min(Math.max(token, 1), MAX_CARET));
  const lineNumber = before.split("\n").length;
  const gutter = `${lineNumber}`;

  return `line ${lineNumber}, column ${column + 1}\n  ${gutter} | ${shown}\n  ${" ".repeat(gutter.length)} | ${" ".repeat(offset)}${carets}`;
}
