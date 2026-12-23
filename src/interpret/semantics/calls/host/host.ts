import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError } from "../../../../diagnostics/diagnostic.ts";
import { err, type Result } from "../../../../diagnostics/result.ts";
import type { HostExpr } from "../../../syntax/ast.ts";
import { lookup, valueOf, type HostRecord, type Scope } from "../../scope.ts";
import { kindOfType } from "../../types/type-test.ts";
import type { Value } from "../../types/values.ts";
import { fromJs, toJs, type HostCall } from "./convert.ts";

/** The failure of a host call, which names the extern fn, the host function, and what went wrong. */
function hostFailure(source: string, cause: string, fix: string): InterpretTuffError {
  return interpretError(InterpretTuffReason.HostFailure, FILES.host, echoInput(source), cause, "an extern fn runs a host function, and that call did not give a value Tuff can use.", fix);
}

/** The text of a thrown value, cut as every echoed text is. A thrown value may itself throw when it is read. */
function thrownText(thrown: unknown): string {
  try {
    return echoInput(String(thrown instanceof Error ? thrown.message : thrown));
  } catch {
    return "a value with no text";
  }
}

/** Passes the parameters to the registered host function, and converts its result to the declared type. Host code here may throw. */
function callHost(call: HostCall, expr: HostExpr, given: (args: string) => void): Result<Value, InterpretTuffError> {
  const { source, scope, name } = call;
  const hosts = scope.budget.hosts;
  // Only the object's own functions are registered, so that a name such as toString finds nothing it inherits.
  const host = Object.hasOwn(hosts, name) ? hosts[name] : undefined;
  if (typeof host !== "function") {
    return err(hostFailure(source, `no host function is registered for the extern fn "${name}"`, `pass a function named "${name}" as the second argument of interpretTuff, such as interpretTuff(source, { ${name}: () => 0 }).`));
  }

  const args: unknown[] = [];
  for (const param of expr.params) {
    const binding = lookup(scope, param);
    if (binding === undefined) return err(hostFailure(source, `the parameter "${param}" of the extern fn "${name}" has no value`, "this is a bug in the interpreter: each parameter of an extern fn is bound when its call runs."));

    const arg = toJs(call, valueOf(binding.cell));
    if (!arg.ok) return arg;

    args.push(arg.value);
  }

  given(JSON.stringify(args));
  return fromJs(call, "", kindOfType(expr.returnType), host(...args));
}

/**
 * Runs an extern fn's body: each parameter is read from the scope and passed to the host function of the same name as a JS
 * value, and the host's result becomes the declared return type. A missing host function, a throw, or a wrong result is an error.
 */
export function evaluateHost(source: string, expr: HostExpr, scope: Scope): Result<Value, InterpretTuffError> {
  const { replay } = scope.budget;
  if (replay !== undefined) {
    const values = expr.params.flatMap((param) => {
      const binding = lookup(scope, param);
      return binding === undefined ? [] : [valueOf(binding.cell)];
    });
    return replayHost(source, expr, values, scope, replay.shift());
  }

  const before = scope.budget.remaining;
  let args: string | undefined;
  const result = guardedCall({ source, scope, name: expr.name }, expr, (text) => {
    args = text;
  });
  scope.budget.hostLog?.push({ name: expr.name, args, spent: before - scope.budget.remaining, result });

  return result;
}

/**
 * Gives an extern fn the result its call had when the interpreter ran it. The call must be of the same fn with the same
 * arguments, or the two runs differ.
 */
export function replayHost(source: string, expr: HostExpr, values: readonly Value[], scope: Scope, record: HostRecord | undefined): Result<Value, InterpretTuffError> {
  const args: unknown[] = [];
  for (const value of values) {
    const arg = toJs({ source, scope, name: expr.name }, value);
    if (arg.ok) args.push(arg.value);
  }

  const same = record !== undefined && record.name === expr.name && (record.args === undefined || record.args === JSON.stringify(args));
  if (!same) {
    return err(
      interpretError(InterpretTuffReason.BackendMismatch, FILES.host, echoInput(source), `the compiled code called the extern fn "${expr.name}" as the interpreter did not`, "both runs must call the same extern fns with the same arguments, in the same order.", "fix the compiler, in src/interpret/compile/, so that it runs the call as the interpreter does."),
    );
  }

  scope.budget.remaining -= record.spent;
  return record.result;
}

function guardedCall(call: HostCall, expr: HostExpr, given: (args: string) => void): Result<Value, InterpretTuffError> {
  const { source } = call;
  // The try also covers the conversion of the result, since reading it can run host code, such as a getter.
  try {
    return callHost(call, expr, given);
  } catch (thrown) {
    return err(hostFailure(source, `the host function "${expr.name}" threw: ${thrownText(thrown)}`, `fix "${expr.name}" so it returns a value, or catch the failure inside it.`));
  }
}
