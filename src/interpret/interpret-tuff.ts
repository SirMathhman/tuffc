import {
  InterpretTuffError,
  echoInput,
} from "../diagnostics/interpret-tuff-error.ts";
import { err, ok, type Result } from "../diagnostics/result.ts";
import { evaluate, rootScope } from "./evaluate.ts";
import { parse } from "./parse.ts";
import { tokenize } from "./tokenize.ts";

const SOURCE_FILE = "src/interpret/interpret-tuff.ts";

/**
 * Longest source text accepted, in characters. Longer input is rejected before it is scanned.
 * The cap also bounds stack depth: the parser and evaluator recurse once per nesting level,
 * so raising this cap requires a nesting-depth limit first.
 */
export const MAX_SOURCE_LENGTH = 1024;

/** Runs the stages and returns the value or the first error. */
function run(tuffSourceCode: string): Result<number, InterpretTuffError> {
  if (tuffSourceCode.length > MAX_SOURCE_LENGTH) {
    return err(
      new InterpretTuffError(
        "too-long",
        SOURCE_FILE,
        echoInput(tuffSourceCode),
        `input is ${tuffSourceCode.length} characters, limit is ${MAX_SOURCE_LENGTH}`,
        `use at most ${MAX_SOURCE_LENGTH} characters.`,
      ),
    );
  }
  if (tuffSourceCode.length === 0) {
    return err(
      new InterpretTuffError(
        "malformed-expression",
        SOURCE_FILE,
        echoInput(tuffSourceCode),
        "input is empty",
        `write numbers separated by + - * /, such as "1 + 2".`,
      ),
    );
  }
  const tokens = tokenize(tuffSourceCode);
  if (!tokens.ok) return tokens;
  const tree = parse(tuffSourceCode, tokens.value);
  if (!tree.ok) return tree;
  const value = evaluate(tuffSourceCode, tree.value, rootScope());
  if (!value.ok) return value;
  return ok(Number(value.value));
}

/** Evaluates a Tuff expression of decimal integers joined by + - * / and grouping symbols. Throws InterpretTuffError on failure. */
export function interpretTuff(tuffSourceCode: string): number {
  const result = run(tuffSourceCode);
  // eslint-disable-next-line functional/no-throw-statements -- public API throws the diagnostic
  if (!result.ok) throw result.error;
  return result.value;
}
