// The compiler: emits JavaScript for a checked program, and runs it.
import type { InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { ok, type Result } from "../../diagnostics/result.ts";
import { argsValue } from "../semantics/arrays/text.ts";
import { toCell, type HostRecord } from "../semantics/scope.ts";
import { RETURNING } from "../semantics/types/returning.ts";
import type { Value } from "../semantics/types/operate.ts";
import type { Expr } from "../syntax/ast.ts";
import { emitExpression } from "./emit.ts";
import { ROOT_NAMES } from "./names.ts";
import { emitReturn, newEmitter, type Program } from "./emitter.ts";

export type { Program } from "./emitter.ts";

/** Compiles the program the front end gave. Undefined when it uses a construct that is not compiled yet. */
export function compile(source: string, tree: Expr): Program | undefined {
  const emitter = newEmitter(source);
  const result = emitExpression(emitter, ROOT_NAMES, tree);
  if (result === undefined) return undefined;

  emitReturn(emitter, (value: Value) => ok(value), result);
  return { code: emitter.lines.join("\n"), operations: emitter.operations, calls: emitter.calls, libraries: emitter.libraries, replay: emitter.replay, slots: emitter.slots };
}

/** Runs a compiled program with the arguments it reads as args. A program runs once, since its step budget is spent. */
export function execute(program: Program, args: readonly string[], hostLog: readonly HostRecord[] = []): Result<Value, InterpretTuffError> {
  program.replay.push(...hostLog);
  program.slots[0] = toCell(argsValue(args));

  return new Function("$", "$call", "$lib", "$returning", program.code)(program.operations, program.calls, program.libraries, RETURNING);
}
