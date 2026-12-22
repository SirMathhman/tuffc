import {
  InterpretTuffError,
  echoInput,
} from "../diagnostics/interpret-tuff-error.ts";
import { evaluate } from "./evaluate.ts";
import { parse } from "./parse.ts";
import { tokenize } from "./tokenize.ts";

const SOURCE_FILE = "src/interpret/interpret-tuff.ts";

/**
 * Longest source text accepted, in characters. Longer input is rejected before it is scanned.
 * The cap also bounds stack depth: the parser and evaluator recurse once per nesting level,
 * so raising this cap requires a nesting-depth limit first.
 */
export const MAX_SOURCE_LENGTH = 1024;

/** Evaluates a Tuff expression of decimal integers joined by + - * /. */
export function interpretTuff(tuffSourceCode: string): number {
  if (tuffSourceCode.length > MAX_SOURCE_LENGTH) {
    throw new InterpretTuffError(
      "too-long",
      SOURCE_FILE,
      echoInput(tuffSourceCode),
      `input is ${tuffSourceCode.length} characters, limit is ${MAX_SOURCE_LENGTH}`,
      `use at most ${MAX_SOURCE_LENGTH} characters.`,
    );
  }
  if (tuffSourceCode.length === 0) {
    throw new InterpretTuffError(
      "malformed-expression",
      SOURCE_FILE,
      echoInput(tuffSourceCode),
      "input is empty",
      `write numbers separated by + - * /, such as "1 + 2".`,
    );
  }
  const tree = parse(tuffSourceCode, tokenize(tuffSourceCode));
  return Number(evaluate(tuffSourceCode, tree));
}
