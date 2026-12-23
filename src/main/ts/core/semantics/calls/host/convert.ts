// The conversion of values between Tuff and the JS of a host function.
import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../../diagnostics/result.ts";
import { spendStep, type Scope } from "../../state/scope.ts";
import { TypeKind, type TypeExpr } from "../../../syntax/base/ast.ts";
import { isArrayKind, isScalarKind, isStructKind, ValueKind, type ArrayKind, type Kind, type StructKind } from "../../types/base/kinds.ts";
import { booleanValue, fitKind } from "../../types/base/operate.ts";
import { runtimeRefinement } from "../../types/refinement/refinement.ts";
import { kindOfType } from "../../types/type-test.ts";
import { isTyped, type Value } from "../../types/base/values.ts";

/** One call of a host function: the program, the scope of the call, and the name of the extern fn. */
export interface HostCall {
  readonly source: string;
  readonly scope: Scope;
  readonly name: string;
}

/** The failure of a host function's result that does not have the declared type. where names the part of the result, if any. */
function wrongResult(call: HostCall, where: string, got: string, want: string): InterpretTuffError {
  return interpretError(InterpretTuffReason.TypeMismatch, FILES.host, echoInput(call.source), `the host function "${call.name}" returned ${got}${where}, where ${want} is required`, "an extern fn's return type is declared in Tuff, and the host function must return a JS value of that type.", `make "${call.name}" return ${want}, or change the extern fn's return type to match it.`);
}

/** What a JS value is, in the words of a diagnostic. */
function described(js: unknown): string {
  if (js === null || js === undefined) return String(js);
  if (Array.isArray(js)) return "an array";
  if (js instanceof Promise) return "a Promise";
  if (typeof js === "number") return Number.isInteger(js) ? "an unsafe integer" : "a number that is not whole";

  return `a value of type ${typeof js}`;
}

/** The JS number of a Tuff number, which a JS number must hold exactly. */
function toNumber(call: HostCall, value: bigint): Result<number, InterpretTuffError> {
  const number = Number(value);
  if (Number.isSafeInteger(number)) return ok(number);

  return err(interpretError(InterpretTuffReason.TooLarge, FILES.host, echoInput(call.source), `the extern fn "${call.name}" is given ${value}, which is outside the safe integer range of ±${Number.MAX_SAFE_INTEGER}`, "a host function takes numbers as JS numbers, which hold only the safe integer range exactly.", `pass a number within ±${Number.MAX_SAFE_INTEGER} to "${call.name}".`));
}

/** The JS value of a Tuff value: a number, a boolean, an array, or an object of its fields by name. */
export function toJs(call: HostCall, value: Value): Result<unknown, InterpretTuffError> {
  if (isTyped(value)) return value.kind === ValueKind.Boolean ? ok(value.value !== 0n) : toNumber(call, value.value);
  if (!("elements" in value)) return ok(undefined);

  const parts: unknown[] = [];
  for (const element of value.elements) {
    const part = toJs(call, element);
    if (!part.ok) return part;

    parts.push(part.value);
  }
  if (!isStructKind(value.kind)) return ok(parts);

  return ok(Object.fromEntries(value.kind.struct.fields.map((field, index) => [field.name, parts[index]])));
}

/** A number result: a safe integer, or a bigint of any size, inside the range of its type. */
function fromNumber(call: HostCall, where: string, kind: ValueKind, js: unknown): Result<Value, InterpretTuffError> {
  const whole = typeof js === "number" && Number.isSafeInteger(js) ? BigInt(js) : typeof js === "bigint" ? js : undefined;
  if (whole === undefined) return err(wrongResult(call, where, described(js), "a whole number"));

  const fitted = fitKind(kind, whole, call.source);
  return fitted.ok ? ok({ kind, value: fitted.value }) : fitted;
}

/** One element or field of a result, which uses a step of the budget, so that a huge result stops as a long loop does. */
function fromPart(call: HostCall, where: string, kind: Kind, js: unknown): Result<Value, InterpretTuffError> {
  const spent = spendStep(call.source, call.scope);
  return spent === undefined ? fromJs(call, where, kind, js) : err(spent);
}

function fromArray(call: HostCall, where: string, kind: ArrayKind, js: unknown): Result<Value, InterpretTuffError> {
  if (!Array.isArray(js)) return err(wrongResult(call, where, described(js), "an array"));
  if (kind.length !== undefined && js.length !== kind.length) return err(wrongResult(call, where, `an array of ${js.length}`, `an array of ${kind.length}`));

  const elements: Value[] = [];
  // Read by index, so the length just checked is the length built.
  for (let index = 0; index < js.length; index += 1) {
    const element = fromPart(call, ` for element ${index}${where}`, kind.element, js[index]);
    if (!element.ok) return element;

    elements.push(element.value);
  }

  return ok({ kind, elements });
}

/** A field of a struct as the struct declares it: its name and its type. */
interface NamedField {
  readonly name: string;
  readonly type: TypeExpr;
}

/** The error for a field of a host result whose number breaks the refinement the struct declares for the field, or undefined. */
function refinedField(call: HostCall, field: NamedField, value: Value): InterpretTuffError | undefined {
  if (field.type.kind !== TypeKind.Sized) return undefined;

  return runtimeRefinement(call.source, field.type, value, {
    where: `the field "${field.name}" that the host function "${call.name}" returned`,
    file: FILES.host,
    fix: (type) => `make "${call.name}" return a value that satisfies ${type} for that field, or change the refinement.`,
  });
}

function fromStruct(call: HostCall, where: string, kind: StructKind, js: unknown): Result<Value, InterpretTuffError> {
  if (typeof js !== "object" || js === null || Array.isArray(js)) return err(wrongResult(call, where, described(js), "an object of the struct's fields"));

  const elements: Value[] = [];
  for (const field of kind.struct.fields) {
    // Reflect.get also reads a getter of a class. Properties that are not fields are ignored.
    const element = fromPart(call, ` for the field "${field.name}"${where}`, kindOfType(field.type), Reflect.get(js, field.name));
    if (!element.ok) return element;

    const broken = refinedField(call, field, element.value);
    if (broken !== undefined) return err(broken);

    elements.push(element.value);
  }

  return ok({ kind, elements });
}

/** The Tuff value of a JS result of the given kind. A result of another JS type, or a number out of range, is an error. */
export function fromJs(call: HostCall, where: string, kind: Kind, js: unknown): Result<Value, InterpretTuffError> {
  // A rejection that nothing handles would stop the host's process after the diagnostic is returned.
  if (js instanceof Promise) js.catch(() => undefined);
  if (kind === ValueKind.Void) return js === undefined ? ok({ kind: ValueKind.Void, value: 0n }) : err(wrongResult(call, where, described(js), "undefined"));
  if (kind === ValueKind.Boolean) return typeof js === "boolean" ? ok(booleanValue(js)) : err(wrongResult(call, where, described(js), "a boolean"));
  if (isScalarKind(kind)) return fromNumber(call, where, kind, js);
  if (isArrayKind(kind)) return fromArray(call, where, kind, js);
  if (isStructKind(kind)) return fromStruct(call, where, kind, js);

  return err(wrongResult(call, where, described(js), "a number, boolean, Void, array, or struct"));
}
