import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../../diagnostics/result.ts";
import type { HostExpr } from "../../../syntax/base/ast.ts";
import { hostedText } from "../../arrays/text.ts";
import { lookup, valueOf, type Scope } from "../../state/scope.ts";
import { kindOfType } from "../../types/type-test.ts";
import { substitute } from "../../../syntax/types/instantiate.ts";
import { isTyped, type Value } from "../../types/base/values.ts";
import { fromJs, isCallbackFailure, toHost } from "./convert.ts";
import { fnShape, signatures } from "./shape.ts";

/** The failure of a host call that has no host function to run. */
function hostFailure(source: string, cause: string, fix: string): InterpretTuffError {
  return interpretError(InterpretTuffReason.HostFailure, FILES.host, echoInput(source), cause, "an extern fn runs a host function, and that call has none to run.", fix);
}

/**
 * The text of a &Str value, which refers to its bytes, each a Char. The bytes are decoded as UTF-8, and a byte that is not UTF-8 is
 * U+FFFD.
 */
function textOf(value: Value): string {
  if ("target" in value) return textOf(valueOf(value.target));
  if (!("elements" in value)) return "";

  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(Uint8Array.from(value.elements.map((element) => (isTyped(element) ? Number(element.value) : 0))));
}

/** The JS array of the texts of a &[&Str], each decoded as textOf decodes a &Str. */
function listOf(value: Value): string[] {
  if ("target" in value) return listOf(valueOf(value.target));
  if (!("elements" in value)) return [];

  return value.elements.map((element) => textOf(element));
}

/**
 * Runs an extern fn's body: each parameter is read from the scope and passed to the host function of the same name as a JS
 * value. The signature is trusted: what the host returns is taken as the declared type, and what it throws goes on.
 */
export function evaluateHost(source: string, expr: HostExpr, scope: Scope): Result<Value, InterpretTuffError> {
  const { name } = expr;
  const hosts = scope.run.hosts;
  // Only the object's own functions are registered, so that a name such as toString finds nothing it inherits.
  const host: unknown = Object.hasOwn(hosts, name) ? hosts[name] : undefined;
  if (typeof host !== "function") {
    return err(hostFailure(source, `no host function is registered for the extern fn "${name}"`, `pass a function named "${name}" as the second argument of interpretTuff, such as interpretTuff(source, { ${name}: () => 0 }).`));
  }

  const boundary = { source, unwind: scope.run.unwind };
  const args: unknown[] = [];
  const kinds = expr.paramTypes.map((type) => kindOfType(substitute(type, scope.typeArgs)));
  const result = kindOfType(substitute(expr.returnType, scope.typeArgs));
  for (const [index, param] of expr.params.entries()) {
    const binding = lookup(scope, param);
    if (binding === undefined) return err(hostFailure(source, `the parameter "${param}" of the extern fn "${name}" has no value`, "this is a bug in the interpreter: each parameter of an extern fn is bound when its call runs."));

    const value = valueOf(binding.cell);
    if (expr.texts.includes(param)) args.push(textOf(value));
    else args.push(expr.lists.includes(param) ? listOf(value) : toHost(boundary, kinds[index], value));
  }

  signatures.set(host, fnShape(kinds, result));
  try {
    const returned: unknown = Reflect.apply(host, undefined, args);
    return ok(expr.global ? hostedText(returned) : fromJs(boundary, result, returned));
  } catch (thrown) {
    // A function that the host was given failed, and its error came out through the host.
    if (isCallbackFailure(thrown)) return err(thrown.callback);

    return boundary.unwind === undefined ? err(hostFailure(source, `the host function of the extern fn "${name}" threw`, "give the run a way to pass on what a host throws, as interpretTuff does.")) : boundary.unwind(thrown);
  }
}
