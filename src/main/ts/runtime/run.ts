// Runs a compiled program. A compiled file imports this, and this folder imports nothing else of tuffc but the reasons.
import { InterpretTuffReason } from "../core/diagnostics/reason.ts";
import { newMachine, type Machine } from "./machine.ts";
import { fail, isTrap } from "./trap.ts";
import { link, type Hosts, type Import } from "./natives.ts";

/** A compiled program: its body, which takes the checks it calls and gives the value the program ends with. */
export type Compiled = (machine: Machine) => unknown;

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

/** The number a program ends with: a boolean is 1 or 0, and a program that ends with no value ends with 0. */
function numberOf(value: unknown): number {
  if (typeof value === "bigint") {
    const whole = Number(value);
    return Number.isSafeInteger(whole) ? whole : fail(InterpretTuffReason.TooLarge, `the result ${value} is outside the safe integer range of ±${Number.MAX_SAFE_INTEGER}`, "a program returns a number, which holds only the safe integer range exactly, and this result is outside it.", "make the result a value within the range, such as by reading a smaller value from the program.");
  }
  if (typeof value === "boolean") return value ? 1 : 0;

  if (typeof value === "number" || value === undefined) return value ?? 0;
  // A union that the program ends with gives its member's value.
  if (typeof value === "object" && value !== null && "t" in value && "v" in value) return numberOf(value.v);

  return fail(InterpretTuffReason.TypeMismatch, "the program ends with an array, a struct, a reference, or a fn, but a number or boolean is returned", "a program returns a single number or boolean.", "end the program with one, such as an element or a field of the value.");
}

function failed(entry: string, reason: InterpretTuffReason, cause: string, why: string, fix: string): Outcome {
  return { ok: false, reason, message: `interpretTuff failed: ${reason} in the module ${JSON.stringify(entry)}. Cause: ${cause}. Why: ${why} Fix: ${fix}` };
}

/** Runs program with its arguments. hosts gives the host functions, and is called first, since loading them may fail. */
export function execute(entry: string, program: Compiled, args: readonly string[] = [], hosts: () => Hosts = () => ({})): Outcome {
  try {
    return { ok: true, value: numberOf(program(newMachine(args, hosts()))) };
  } catch (thrown) {
    if (isTrap(thrown)) return failed(entry, thrown.reason, thrown.cause, thrown.why, thrown.fix);
    if (thrown instanceof RangeError) return failed(entry, InterpretTuffReason.TooDeep, "the program nests too deeply to be run", "each level of nesting takes stack space.", "nest fewer calls and expressions.");

    return failed(entry, InterpretTuffReason.InternalError, "the compiled code threw an error that no check of the program gives", "tuffc wrote code that fails, which no program should make it do.", "report the source as a bug in tuffc.");
  }
}

/** Runs a compiled file as a program: it prints the number, or the error and a failing exit code. */
export function run(entry: string, program: Compiled, imports: readonly Import[] = [], scripts: Readonly<Record<string, string>> = {}): void {
  const outcome = execute(entry, program, [], () => link(imports, scripts));
  if (outcome.ok) {
    console.log(outcome.value);
    return;
  }

  console.error(outcome.message);
  process.exitCode = 1;
}
