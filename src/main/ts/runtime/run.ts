// Runs a compiled program. A compiled file imports this, and this folder imports nothing else of tuffc but the reasons.
import { InterpretTuffReason } from "../core/diagnostics/reason.ts";
import { newMachine, type Machine } from "./machine.ts";
import { isTrap, pass, raise } from "./trap.ts";
import { take, type Shape } from "./boundary.ts";
import type { Hosts } from "./hosts.ts";

/** A compiled program: its body, which takes the checks it calls and gives the number the program ends with. */
export type Compiled = (machine: Loading) => number;

/** The machine of a run, with the exports that a run which loads a file fills. */
export interface Loading extends Machine {
  readonly exports?: Exports;
}

/** A fn as TypeScript calls it. */
export type ExportedCall = (...args: readonly unknown[]) => unknown;

/** A parameter of an exported fn: its name, and the shape its argument is checked against. */
export interface ParamShape {
  readonly name: string;
  readonly shape: Shape;
}

/** A fn that a program keeps for TypeScript, with its signature. A fn that gives Void has no result shape. */
export interface Exported {
  readonly call: ExportedCall;
  readonly params: readonly ParamShape[];
  readonly result?: Shape;
}

/** The fns that a program keeps for TypeScript, by name. */
export type Exports = Record<string, Exported>;

/** A run that ends with a number. */
export interface Finished {
  readonly ok: true;
  readonly value: number;
}

/** A run that stops at a failed check, with its reason and message. */
export interface Stopped {
  readonly ok: false;
  readonly reason: InterpretTuffReason;
  readonly message: string;
}

export type Outcome = Finished | Stopped;

function failed(entry: string, reason: InterpretTuffReason, cause: string, why: string, fix: string): Stopped {
  return { ok: false, reason, message: `interpretTuff failed: ${reason} in the module ${JSON.stringify(entry)}. Cause: ${cause}. Why: ${why} Fix: ${fix}` };
}

/** Runs program with its arguments and host functions. Only a failed check is caught: what else is thrown goes on. */
export function execute(entry: string, program: Compiled, args: readonly string[] = [], hosts: Hosts = {}, exports?: Exports): Outcome {
  try {
    return { ok: true, value: program({ ...newMachine(args, hosts), exports }) };
  } catch (thrown) {
    if (!isTrap(thrown)) return pass(thrown);

    return failed(entry, thrown.reason, thrown.cause, thrown.why, thrown.fix);
  }
}

/**
 * The exported fns of a compiled file, without running its program. A failed check, in the load or in a call, is thrown as an
 * Error that holds the diagnostic and its reason.
 */
export function load(entry: string, program: Compiled): Record<string, ExportedCall> {
  // No prototype, so a fn of any name is kept as a property of its own.
  const exports: Exports = Object.create(null);
  const outcome = execute(entry, program, [], {}, exports);
  if (!outcome.ok) return raise(outcome.message, outcome.reason);

  return Object.fromEntries(Object.entries(exports).map(([name, exported]) => [name, checked(entry, name, exported)]));
}

/** The fn behind its boundary: each argument checked and copied, the result copied, and a failed check thrown as an Error. */
function checked(entry: string, name: string, { call, params, result }: Exported): ExportedCall {
  return (...args) => {
    try {
      const value = call(...params.map((param, index) => take(args[index], param.shape, param.name)));
      return result === undefined ? undefined : structuredClone(value);
    } catch (thrown) {
      if (!isTrap(thrown)) return pass(thrown);

      return raise(failed(entry, thrown.reason, `in a call of the exported fn "${name}", ${thrown.cause}`, thrown.why, thrown.fix).message, thrown.reason);
    }
  };
}

/** Runs a compiled file as a program: it prints the number, or the error and a failing exit code. */
export function run(entry: string, program: Compiled): void {
  const outcome = execute(entry, program);
  if (outcome.ok) {
    console.log(outcome.value);
    return;
  }

  console.error(outcome.message);
  process.exitCode = 1;
}
