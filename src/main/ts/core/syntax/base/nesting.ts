// The nesting-depth limit. The parser, checker, interpreter, and compiler recurse once per level of nesting, so source nested
// too deeply would overflow the stack. Brackets are counted before parsing and the levels of the tree after it.
import { locate } from "../../diagnostics/locate.ts";
import { FILES, InterpretTuffReason, echoInput, interpretError, thrownText, type InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { TokenKind, type Token } from "./tokenize.ts";

/** Most levels of nesting that source may have. */
export const MAX_NESTING = 1024;

/** The error for source nested more deeply than the limit, where the cause says how it was found. */
export function tooDeep(source: string, cause: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.TooDeep,
    FILES.nesting,
    echoInput(source),
    cause,
    "each level of nesting takes stack space to read and run, so deeper source could overflow the stack.",
    `nest at most ${MAX_NESTING} levels, such as by naming inner expressions with let or grouping a long chain in parentheses.`,
  );
}

/** Whether what was thrown says that the stack or the memory of the host ran out. */
export function exhausted(thrown: unknown): boolean {
  return thrown instanceof RangeError && /call stack|out of memory/i.test(thrown.message);
}

/**
 * The error for what was thrown while source was read or run. Running out of the stack is what nesting causes, and anything
 * else is a fault of tuffc.
 */
export function thrownError(source: string, thrown: unknown): InterpretTuffError {
  if (exhausted(thrown)) return tooDeep(source, "the program nests too deeply to be read or run");

  const why = "tuffc threw, which no program should make it do.";
  const fix = "report the source as a bug in tuffc.";
  return interpretError(InterpretTuffReason.InternalError, FILES.interpretTuff, echoInput(source), `tuffc failed: ${thrownText(thrown)}`, why, fix);
}

const OPENING: ReadonlySet<TokenKind> = new Set([TokenKind.OpenParen, TokenKind.OpenBrace, TokenKind.OpenBracket]);
const CLOSING: ReadonlySet<TokenKind> = new Set([TokenKind.CloseParen, TokenKind.CloseBrace, TokenKind.CloseBracket]);

/** The error for brackets nested past the limit, or undefined. */
export function bracketProblem(source: string, tokens: readonly Token[]): InterpretTuffError | undefined {
  let depth = 0;
  for (const token of tokens) {
    if (OPENING.has(token.kind)) depth += 1;
    if (CLOSING.has(token.kind)) depth -= 1;
    if (depth > MAX_NESTING) return tooDeep(source, `the bracket at ${locate(source, token.index)} is nested more than ${MAX_NESTING} levels deep`);
  }

  return undefined;
}

/** An object of the tree, and the number of nodes around it. */
interface Visit {
  readonly value: unknown;
  readonly depth: number;
}

/** The error for a tree with more levels of nodes than the limit, or undefined. It does not recurse, so no tree overflows it. */
export function treeProblem(source: string, tree: unknown): InterpretTuffError | undefined {
  const seen = new Set<unknown>();
  const pending: Visit[] = [{ value: tree, depth: 0 }];
  for (let visit = pending.pop(); visit !== undefined; visit = pending.pop()) {
    const { value } = visit;
    if (typeof value !== "object" || value === null || seen.has(value)) continue;

    seen.add(value);
    // A list, or a map of names, holds nodes without being a level of its own.
    const depth = visit.depth + (Object.hasOwn(value, "kind") ? 1 : 0);
    if (depth > MAX_NESTING) return tooDeep(source, `the program holds more than ${MAX_NESTING} levels of nested parts`);

    for (const child of Object.values(value)) pending.push({ value: child, depth });
  }

  return undefined;
}
