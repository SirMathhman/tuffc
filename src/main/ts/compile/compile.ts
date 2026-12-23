// The compiler: emits JavaScript for a checked program, and runs it.
import type { InterpretTuffError } from "../core/diagnostics/diagnostic.ts";
import { ok, type Result } from "../core/diagnostics/result.ts";
import { argsValue } from "../core/semantics/arrays/text.ts";
import { toCell, type HostFns, type HostRecord } from "../core/semantics/scope.ts";
import { RETURNING } from "../core/semantics/types/returning.ts";
import type { Value } from "../core/semantics/types/operate.ts";
import type { Expr } from "../core/syntax/ast.ts";
import { emitExpression } from "./emit.ts";
import { ROOT_NAMES } from "./names.ts";
import { emitReturn, newEmitter, type Program } from "./emitter.ts";

export type { Program } from "./emitter.ts";

/** The names by which the compiled JavaScript reads its helpers, in the order a body takes them. */
export const HELPERS: readonly string[] = ["$", "$call", "$lib", "$returning"];

/** The compiled JavaScript as a function, which takes the helpers of its program. */
export type Body = (...helpers: unknown[]) => Result<Value, InterpretTuffError>;

/**
 * Compiles the program the front end gave. Undefined when it uses a construct that is not compiled yet. With hosts, the compiled
 * code calls them itself, and without them it replays the calls of an interpreted run.
 */
export function compile(source: string, tree: Expr, hosts?: HostFns): Program | undefined {
  const emitter = newEmitter(source, hosts);
  const result = emitExpression(emitter, ROOT_NAMES, tree);
  if (result === undefined) return undefined;

  emitReturn(emitter, (value: Value) => ok(value), result);
  return { code: emitter.lines.join("\n"), operations: emitter.operations, calls: emitter.calls, libraries: emitter.libraries, replay: emitter.replay, slots: emitter.slots };
}

/**
 * Runs a compiled program with the arguments it reads as args. A program runs once, since its step budget is spent. body is the
 * program's JavaScript as a function, when it was written to a file and read back from it.
 */
export function execute(program: Program, args: readonly string[], hostLog: readonly HostRecord[] = [], body?: Body): Result<Value, InterpretTuffError> {
  program.replay.push(...hostLog);
  program.slots[0] = toCell(argsValue(args));

  const built = new Function(...HELPERS, program.code);
  const run: Body = body ?? ((...helpers) => built(...helpers));
  return run(program.operations, program.calls, program.libraries, RETURNING);
}
