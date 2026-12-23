// The front end: the limits on the source and the arguments, then tokenize, parse, check, and the move and borrow check.
// The interpreter and the compiler both start from the tree it gives.
import { FILES, InterpretTuffReason, interpretError, type InterpretTuffError as TuffError, echoInput, thrownText } from "../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../diagnostics/result.ts";
import { check } from "./semantics/checking/check.ts";
import { checkMoves } from "./semantics/borrow/moves.ts";
import { argsKind } from "./semantics/types/kinds.ts";
import type { Expr } from "./syntax/ast.ts";
import { parse } from "./syntax/parse.ts";
import type { NativeImport } from "./syntax/parse-base.ts";
import { bracketProblem, tooDeep, treeProblem } from "./syntax/nesting.ts";
import { tokenize, type Token } from "./syntax/tokenize.ts";

/** The name a program reads its command-line arguments by. */
export const ARGS = "args";

/** Longest source text accepted, in characters. Longer input is rejected before it is scanned. */
export const MAX_SOURCE_LENGTH = 65536;

/** Most arguments a program accepts. */
export const MAX_ARGS = 64;

/** Most UTF-8 bytes all arguments hold together. Each byte is built before the run, outside the step budget. */
export const MAX_ARGS_BYTES = 1024;

/** The error for arguments over a limit, found before any of them is built. */
function argsProblem(tuffSourceCode: string, args: readonly string[]): TuffError | undefined {
  const tooLarge = (cause: string, fix: string): TuffError =>
    interpretError(InterpretTuffReason.TooLarge, FILES.interpretTuff, echoInput(tuffSourceCode), cause, "the arguments are too large to build before the program runs.", fix);
  if (args.length > MAX_ARGS) return tooLarge(`the program was given ${args.length} arguments, limit is ${MAX_ARGS}`, `pass at most ${MAX_ARGS} arguments.`);

  const bytes = args.reduce((total, arg) => total + Buffer.byteLength(arg, "utf8"), 0);
  if (bytes > MAX_ARGS_BYTES) return tooLarge(`the arguments hold ${bytes} bytes, limit is ${MAX_ARGS_BYTES}`, `pass at most ${MAX_ARGS_BYTES} UTF-8 bytes of arguments in total.`);

  return undefined;
}

/** Tokenizes, parses, and checks the source. required is given for a module set, and receives the extern fns that it imports. */
export function frontEnd(tuffSourceCode: string, args: readonly string[], required?: NativeImport[]): Result<Expr, TuffError> {
  if (tuffSourceCode.length > MAX_SOURCE_LENGTH) {
    return err(
      interpretError(
        InterpretTuffReason.TooLong,
        FILES.interpretTuff,
        echoInput(tuffSourceCode),
        `input is ${tuffSourceCode.length} characters, limit is ${MAX_SOURCE_LENGTH}`,
        "the input is too long.",
        `use at most ${MAX_SOURCE_LENGTH} characters.`,
      ),
    );
  }
  if (tuffSourceCode.length === 0) {
    return err(
      interpretError(
        InterpretTuffReason.MalformedExpression,
        FILES.interpretTuff,
        echoInput(tuffSourceCode),
        "input is empty",
        "an empty input has no expression to evaluate.",
        `write an expression, such as "1 + 2" or "true && false".`,
      ),
    );
  }

  const oversized = argsProblem(tuffSourceCode, args);
  if (oversized !== undefined) return err(oversized);

  const tokens = tokenize(tuffSourceCode);
  if (!tokens.ok) return tokens;

  const deep = bracketProblem(tuffSourceCode, tokens.value);
  if (deep !== undefined) return err(deep);

  try {
    return checkedTree(tuffSourceCode, tokens.value, required);
  } catch (thrown) {
    // A run of prefixes, such as !!!!x, nests without brackets, and can overflow before the tree can be measured.
    if (!(thrown instanceof RangeError)) return err(tooDeep(tuffSourceCode, `the program could not be read: ${thrownText(thrown)}`));

    return err(tooDeep(tuffSourceCode, "the program nests too deeply to be read"));
  }
}

/** Parses the tokens and checks the tree, whose depth is limited before the checks walk it. */
function checkedTree(tuffSourceCode: string, tokens: Token[], required: NativeImport[] | undefined): Result<Expr, TuffError> {
  const tree = parse(tuffSourceCode, tokens, required);
  if (!tree.ok) return tree;

  const deep = treeProblem(tuffSourceCode, tree.value);
  if (deep !== undefined) return err(deep);

  const checked = check(tuffSourceCode, tree.value, new Map([[ARGS, argsKind()]]));
  if (!checked.ok) return checked;

  const moved = checkMoves(tuffSourceCode, tree.value);
  if (!moved.ok) return moved;

  return ok(tree.value);
}
