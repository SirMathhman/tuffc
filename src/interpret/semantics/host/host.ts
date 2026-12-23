import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../../diagnostics/result.ts";
import type { HostExpr } from "../../syntax/ast.ts";
import { lookup, valueOf, type Scope } from "../scope.ts";
import { isArrayKind, isScalarKind, isStructKind, ValueKind, type Kind } from "../types/kinds.ts";
import { booleanValue, fitKind } from "../types/operate.ts";
import { isTyped, type Value } from "../types/values.ts";
import { kindOfType } from "../types/type-test.ts";

/** The failure of a host call, which names the extern fn, the host function, and what went wrong. */
function hostFailure(source: string, cause: string, fix: string): InterpretTuffError {
  return interpretError(InterpretTuffReason.HostFailure, FILES.evaluate, echoInput(source), cause, "an extern fn runs a host function, and that call did not give a value Tuff can use.", fix);
}

/** The failure of a host function's result that does not have the declared type. */
function wrongResult(source: string, name: string, got: string, want: string): InterpretTuffError {
  return interpretError(InterpretTuffReason.TypeMismatch, FILES.evaluate, echoInput(source), `the host function "${name}" returned ${got}, where ${want} is required`, "an extern fn's return type is declared in Tuff, and the host function must return a JS value of that type.", `make "${name}" return ${want}, or change the extern fn's return type to match it.`);
}

/** The JS value of a Tuff value: a number, a boolean, undefined for Void, an array, or an object of its fields by name. */
export function toJs(value: Value): unknown {
  if (isTyped(value)) {
    if (value.kind === ValueKind.Boolean) return value.value !== 0n;
    if (value.kind === ValueKind.Void) return undefined;

    return Number(value.value);
  }
  if (!("elements" in value)) return undefined;
  if (isStructKind(value.kind)) {
    const fields = value.kind.struct.fields.map((field, index) => {
      const element = value.elements[index];
      return [field.name, element === undefined ? undefined : toJs(element)];
    });

    return Object.fromEntries(fields);
  }

  return value.elements.map(toJs);
}

/** The Tuff value of a JS result of the given kind. A result of another JS type, or a number out of range, is an error. */
function fromJs(source: string, name: string, kind: Kind, js: unknown): Result<Value, InterpretTuffError> {
  if (kind === ValueKind.Void) return js === undefined ? ok({ kind: ValueKind.Void, value: 0n }) : err(wrongResult(source, name, typeof js, "undefined"));
  if (kind === ValueKind.Boolean) return typeof js === "boolean" ? ok(booleanValue(js)) : err(wrongResult(source, name, typeof js, "a boolean"));
  if (isScalarKind(kind)) {
    const whole = typeof js === "number" && Number.isInteger(js) ? BigInt(js) : typeof js === "bigint" ? js : undefined;
    if (whole === undefined) return err(wrongResult(source, name, typeof js, "a whole number"));

    const fitted = fitKind(kind, whole, source);
    return fitted.ok ? ok({ kind, value: fitted.value }) : fitted;
  }
  if (isArrayKind(kind)) {
    if (!Array.isArray(js)) return err(wrongResult(source, name, typeof js, "an array"));
    if (kind.length !== undefined && js.length !== kind.length) return err(wrongResult(source, name, `an array of ${js.length}`, `an array of ${kind.length}`));

    const elements: Value[] = [];
    for (const item of js) {
      const element = fromJs(source, name, kind.element, item);
      if (!element.ok) return element;

      elements.push(element.value);
    }

    return ok({ kind, elements });
  }
  if (isStructKind(kind)) {
    if (typeof js !== "object" || js === null) return err(wrongResult(source, name, typeof js, "an object of the struct's fields"));

    const record: Record<string, unknown> = { ...js };
    const elements: Value[] = [];
    for (const field of kind.struct.fields) {
      const element = fromJs(source, name, kindOfType(field.type), record[field.name]);
      if (!element.ok) return element;

      elements.push(element.value);
    }

    return ok({ kind, elements });
  }

  return err(wrongResult(source, name, typeof js, "a number, boolean, Void, array, or struct"));
}

/**
 * Runs an extern fn's body: each parameter is read from the scope and passed to the host function of the same name as a JS
 * value, and the host's result becomes the declared return type. A missing host function, a throw, or a wrong result is an error.
 */
export function evaluateHost(source: string, expr: HostExpr, scope: Scope): Result<Value, InterpretTuffError> {
  const hosts = scope.budget.hosts;
  if (hosts === undefined || !Object.hasOwn(hosts, expr.name)) {
    return err(hostFailure(source, `no host function is registered for the extern fn "${expr.name}"`, `pass a function named "${expr.name}" as the second argument of interpretTuff, such as interpretTuff(source, { ${expr.name}: () => 0 }).`));
  }

  const args: unknown[] = [];
  for (const param of expr.params) {
    const binding = lookup(scope, param);
    if (binding === undefined) return err(hostFailure(source, `the parameter "${param}" of the extern fn "${expr.name}" has no value`, "this is a bug in the interpreter: each parameter of an extern fn is bound when its call runs."));

    args.push(toJs(valueOf(binding.cell)));
  }

  const host = hosts[expr.name];
  let result: unknown;
  try {
    result = host?.(...args);
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    return err(hostFailure(source, `the host function "${expr.name}" threw: ${message}`, `fix "${expr.name}" so it returns a value, or catch the failure inside it.`));
  }

  return fromJs(source, expr.name, kindOfType(expr.returnType), result);
}
