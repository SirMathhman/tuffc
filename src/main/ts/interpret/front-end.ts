// The front end: the limits on the source and the arguments, then tokenize, parse, check, and the move and borrow check.
// The interpreter and the compiler both start from the tree it gives.
import { FILES, InterpretTuffReason, interpretError, type InterpretTuffError as TuffError, echoInput } from "../core/diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../core/diagnostics/result.ts";
import { check } from "../core/semantics/checking/check.ts";
import { exitProblem } from "../core/semantics/checking/values/exit-problem.ts";
import type { TypeTable } from "../core/semantics/state/query.ts";
import { checkMoves } from "../core/semantics/borrow/moves.ts";
import { ARGS, argsKind } from "../core/semantics/types/base/kinds.ts";
import type { Expr } from "../core/syntax/base/ast.ts";
import { parse } from "../core/syntax/parse.ts";
import type { ImportedTypes, ModuleTypes, NativeImport } from "../core/syntax/base/parse-base.ts";
import { bracketProblem, thrownError, treeProblem } from "../core/syntax/base/nesting.ts";
import { tokenize, type Token } from "../core/syntax/base/tokenize.ts";

export { ARGS };

/** Longest source text accepted, in characters. Longer input is rejected before it is scanned. */
export const MAX_SOURCE_LENGTH = 65536;

/** Most arguments a program accepts. */
export const MAX_ARGS = 64;

/** Most UTF-8 bytes all arguments hold together. Each byte is built before the run, not by it. */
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

/**
 * Tokenizes, parses, and checks the source. required is given for a module set, and receives the extern fns that it imports.
 * types, when given, receives the type of each expression.
 */
export function frontEnd(tuffSourceCode: string, args: readonly string[], required?: NativeImport[], types?: TypeTable, imported?: ImportedTypes, exported?: Map<string, ModuleTypes>): Result<Expr, TuffError> {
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
  return tokens.andThen((found) => {
    const deep = bracketProblem(tuffSourceCode, found);
    if (deep !== undefined) return err(deep);

    try {
      return checkedTree(tuffSourceCode, found, required, types, imported, exported);
    } catch (thrown) {
      // A run of prefixes, such as !!!!x, nests without brackets, and can overflow before the tree can be measured.
      return err(thrownError(tuffSourceCode, thrown));
    }
  });
}

/** Parses the tokens and checks the tree, whose depth is limited before the checks walk it. */
function checkedTree(tuffSourceCode: string, tokens: Token[], required: NativeImport[] | undefined, types: TypeTable | undefined, imported: ImportedTypes | undefined, exported: Map<string, ModuleTypes> | undefined): Result<Expr, TuffError> {
  return parse(tuffSourceCode, tokens, required, imported, exported).andThen((tree) => {
    const deep = treeProblem(tuffSourceCode, tree);
    if (deep !== undefined) return err(deep);

    const recorded: TypeTable = types ?? new Map();
    return check(tuffSourceCode, tree, new Map([[ARGS, argsKind()]]), recorded).andThen((checked) => {
      return checkMoves(tuffSourceCode, tree, recorded).andThen(() => {
        // The exit is checked last, so that a move or a borrow that the program breaks is reported as it is.
        const exit = exitProblem(tuffSourceCode, checked);
        if (exit !== undefined) return err(exit);

        return ok(tree);
      });
    });
  });
}
