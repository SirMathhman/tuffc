// Runs a compiled program. A compiled file imports this, and this folder imports nothing else of tuffc but the reasons.
import { InterpretTuffReason } from "../core/diagnostics/reason.ts";
import { newMachine, type Machine } from "./machine.ts";
import { isTrap, pass, raise } from "./trap.ts";
import type { Hosts } from "./hosts.ts";

/** A compiled program: its body, which takes the checks it calls and gives the number the program ends with. */
export type Compiled = (machine: Loading) => number;

/** The machine of a run, with the exports that a run which loads a file fills. */
export interface Loading extends Machine {
  readonly exports?: Exports;
}

/** A fn that a compiled file exports. */
export type ExportedFn = (...args: readonly unknown[]) => unknown;

/** The fns that a program keeps for TypeScript, by name. */
export type Exports = Record<string, ExportedFn>;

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
 * Error that holds the diagnostic.
 */
export function load(entry: string, program: Compiled): Exports {
  const exports: Exports = {};
  const outcome = execute(entry, program, [], {}, exports);
  if (!outcome.ok) return raise(outcome.message);

  return Object.fromEntries(Object.entries(exports).map(([name, fn]) => [name, checked(entry, fn)]));
}

/** The fn, with a failed check in a call of it thrown as an Error. */
function checked(entry: string, fn: ExportedFn): ExportedFn {
  return (...args) => {
    try {
      return fn(...args);
    } catch (thrown) {
      if (!isTrap(thrown)) return pass(thrown);

      return raise(failed(entry, thrown.reason, thrown.cause, thrown.why, thrown.fix).message);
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
