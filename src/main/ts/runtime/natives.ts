// The extern fns of a compiled program: loads the scripts of its native libraries, calls a host function, and converts the
// values that go to it and come from it. It fails where the interpreter fails, with the same reason.
import { InterpretTuffReason } from "../core/diagnostics/reason.ts";
import { fail, isTrap, pass } from "./trap.ts";

/** A host function, as a run calls it. */
export type Host = (...args: readonly unknown[]) => unknown;

/** The host functions of a run, by the name of the extern fn each gives. */
export type Hosts = Readonly<Record<string, Host>>;

/** A function that a module imports: its name, and the library it is from. */
export interface Import {
  readonly name: string;
  readonly library: string;
}

/** What a value is, on the side of the host. */
export enum ShapeKind {
  Number,
  Boolean,
  Void,
  Array,
  Struct,
  Union,
  /** A value that no host takes or gives, such as a reference. */
  Other,
}

/** The type of one value that crosses to a host or back. */
export interface Shape {
  readonly k: ShapeKind;
  /** The type of a number. */
  readonly t?: string;
  /** The length of an array that has one. */
  readonly n?: number;
  readonly e?: Shape;
  readonly f?: readonly FieldShape[];
  /** The members of a union, each with its tag. */
  readonly m?: readonly (readonly [number, Shape])[];
}

export interface FieldShape {
  readonly n: string;
  readonly s: Shape;
  /** The refinement the field declares, and the type as it is written. */
  readonly ok?: (value: unknown) => boolean;
  readonly r?: string;
}

/** The smallest and largest value of each sized type. */
const BOUNDS: ReadonlyMap<string, readonly [bigint, bigint]> = new Map([
  ["u8", [0n, 255n]],
  ["u16", [0n, 65535n]],
  ["u32", [0n, 4294967295n]],
  ["u64", [0n, 18446744073709551615n]],
  ["usize", [0n, 18446744073709551615n]],
  ["i8", [-128n, 127n]],
  ["i16", [-32768n, 32767n]],
  ["i32", [-2147483648n, 2147483647n]],
  ["i64", [-9223372036854775808n, 9223372036854775807n]],
  ["isize", [-9223372036854775808n, 9223372036854775807n]],
]);

const BIG: ReadonlySet<string> = new Set(["u64", "i64", "usize", "isize"]);

function hostFailure(cause: string, why: string, fix: string): never {
  return fail(InterpretTuffReason.HostFailure, cause, why, fix);
}

function thrownText(thrown: unknown): string {
  // A thrown value may have no text, such as an object without a prototype.
  try {
    return String(thrown instanceof Error ? thrown.message : thrown);
  } catch {
    return "a value with no text";
  }
}

/** Runs code of a host, whose throw is a failure that cause names. A check that fails inside it stays that failure. */
function guarded<T>(run: () => T, cause: string, why: string, fix: string): T {
  try {
    return run();
  } catch (thrown) {
    return isTrap(thrown) ? pass(thrown) : hostFailure(`${cause} threw: ${thrownText(thrown)}`, why, fix);
  }
}

/** The module.exports that running the script of a library leaves. */
function loaded(library: string, script: string): unknown {
  return guarded(() => {
    const module = { exports: {} };
    new Function("module", "exports", script)(module, module.exports);
    return module.exports;
  }, `the native library "${library}"`, "a native library is run before the program, and this one could not be.", "correct the library, which must not import other modules or use top-level await.");
}

function isHost(value: unknown): value is Host {
  return typeof value === "function";
}

/** The function a library exports under a name, called with the library's exports as this. */
function exported(library: string, exports: unknown, name: string): Host {
  const fix = `export it, such as export function ${name}() { return 0; }.`;
  return guarded(() => {
    const own = (typeof exports === "object" || typeof exports === "function") && exports !== null && Object.hasOwn(exports, name);
    const fn: unknown = own ? Reflect.get(exports, name) : undefined;
    if (!isHost(fn)) return hostFailure(`the native library "${library}" exports no function named "${name}"`, "each imported name must be a function of the library's exports.", fix);

    return (...args: readonly unknown[]): unknown => Reflect.apply(fn, exports, args);
  }, `reading "${name}" of the native library "${library}"`, "an export is read before the program runs.", fix);
}

/** The hosts of the imports, each under its library's path. Each library is run once. */
export function link(imports: readonly Import[], scripts: Readonly<Record<string, string>>): Hosts {
  const libraries = new Map<string, unknown>();
  return Object.fromEntries(imports.map(({ name, library }): [string, Host] => {
    const script = Object.hasOwn(scripts, library) ? scripts[library] : undefined;
    if (script === undefined) return hostFailure(`no native library is named "${library}"`, "an import takes its functions from a library that the module was compiled with.", `compile the module with "${library}".`);

    if (!libraries.has(library)) libraries.set(library, loaded(library, script));

    return [`${library}::${name}`, exported(library, libraries.get(library), name)];
  }));
}

/** The JS value of a Tuff value: a number, a boolean, an array, or an object of its fields by name. */
function outgoing(name: string, shape: Shape, value: unknown): unknown {
  if (typeof value === "bigint") {
    const whole = Number(value);
    return Number.isSafeInteger(whole) ? whole : fail(InterpretTuffReason.TooLarge, `the extern fn "${name}" is given ${value}, which is outside the safe integer range of ±${Number.MAX_SAFE_INTEGER}`, "a host function takes numbers as JS numbers, which hold only the safe integer range exactly.", `pass a number within the range to "${name}".`);
  }

  const { e, f, m } = shape;
  if (shape.k === ShapeKind.Array && e !== undefined && Array.isArray(value)) return value.map((part) => outgoing(name, e, part));
  if (shape.k === ShapeKind.Struct && f !== undefined && Array.isArray(value)) return Object.fromEntries(f.map((field, index) => [field.n, outgoing(name, field.s, value[index])]));
  if (shape.k === ShapeKind.Union && m !== undefined && typeof value === "object" && value !== null && "t" in value && "v" in value) {
    const member = m.find(([tag]) => tag === value.t);
    return member === undefined ? undefined : outgoing(name, member[1], value.v);
  }

  return shape.k === ShapeKind.Number || shape.k === ShapeKind.Boolean ? value : undefined;
}

/** What a JS value is, in the words of a diagnostic. */
function described(js: unknown): string {
  if (js === null || js === undefined) return String(js);
  if (Array.isArray(js)) return "an array";
  if (js instanceof Promise) return "a Promise";
  if (typeof js === "number") return Number.isInteger(js) ? "an unsafe integer" : "a number that is not whole";

  return `a value of type ${typeof js}`;
}

/** One result being converted: the extern fn, and the step that each part of a result uses. */
interface Incoming {
  readonly name: string;
  readonly step: () => void;
}

function wrong(into: Incoming, where: string, got: string, want: string): never {
  return fail(InterpretTuffReason.TypeMismatch, `the host function "${into.name}" returned ${got}${where}, where ${want} is required`, "the host function must return a JS value of the extern fn's return type.", `make "${into.name}" return ${want}, or change the extern fn's return type to match it.`);
}

function incomingNumber(into: Incoming, where: string, type: string, js: unknown): number | bigint {
  const whole = typeof js === "number" && Number.isSafeInteger(js) ? BigInt(js) : typeof js === "bigint" ? js : undefined;
  if (whole === undefined) return wrong(into, where, described(js), "a whole number");

  const bounds = BOUNDS.get(type);
  if (bounds !== undefined && (whole < bounds[0] || whole > bounds[1])) return fail(InterpretTuffReason.Overflow, `${whole} is outside the range of ${type}, which holds ${bounds[0]} to ${bounds[1]}`, "a value must stay inside the range of its type, and this one leaves it.", `keep the value between ${bounds[0]} and ${bounds[1]}.`);
  if (BIG.has(type)) return whole;

  const number = Number(whole);
  return Number.isSafeInteger(number) ? number : fail(InterpretTuffReason.TooLarge, `${whole} is outside the safe integer range of ±${Number.MAX_SAFE_INTEGER}`, "a plain number is exact only within the safe integer range.", "return a number within the range.");
}

function incomingArray(into: Incoming, where: string, shape: Shape, js: unknown): unknown {
  const { e, n } = shape;
  if (e === undefined || !Array.isArray(js)) return wrong(into, where, described(js), "an array");
  if (n !== undefined && js.length !== n) return wrong(into, where, `an array of ${js.length}`, `an array of ${n}`);

  // Read by index, so the length just checked is the length built.
  return Array.from({ length: js.length }, (_, index) => {
    into.step();
    return incoming(into, ` for element ${index}${where}`, e, js[index]);
  });
}

function incomingStruct(into: Incoming, where: string, fields: readonly FieldShape[], js: unknown): unknown {
  if (typeof js !== "object" || js === null || Array.isArray(js)) return wrong(into, where, described(js), "an object of the struct's fields");

  return fields.map((field) => {
    into.step();
    // Reflect.get also reads a getter of a class. Properties that are not fields are ignored.
    const value = incoming(into, ` for the field "${field.n}"${where}`, field.s, Reflect.get(js, field.n));
    if (field.ok !== undefined && !field.ok(value)) return fail(InterpretTuffReason.TypeMismatch, `${value} is not allowed by ${field.r} for the field "${field.n}" that the host function "${into.name}" returned`, "a refinement keeps only the values that satisfy it, and this value does not.", `make "${into.name}" return a value that satisfies ${field.r} for that field, or change the refinement.`);

    return value;
  });
}

/** The Tuff value of a JS result. A result of another JS type, or a number out of range, is a failure. */
function incoming(into: Incoming, where: string, shape: Shape, js: unknown): unknown {
  // A rejection that nothing handles would stop the process after the diagnostic is printed.
  if (js instanceof Promise) js.catch(() => undefined);
  if (shape.k === ShapeKind.Void) return js === undefined ? undefined : wrong(into, where, described(js), "undefined");
  if (shape.k === ShapeKind.Boolean) return typeof js === "boolean" ? js : wrong(into, where, described(js), "a boolean");
  if (shape.k === ShapeKind.Number) return incomingNumber(into, where, shape.t ?? "number", js);
  if (shape.k === ShapeKind.Array) return incomingArray(into, where, shape, js);
  if (shape.k === ShapeKind.Struct) return incomingStruct(into, where, shape.f ?? [], js);

  return wrong(into, where, described(js), "a number, boolean, Void, array, or struct");
}

/** One call of an extern fn: its host function, the values it is given, and the types of those and of the result. */
export interface HostCall {
  readonly name: string;
  readonly args: readonly unknown[];
  readonly params: readonly Shape[];
  readonly result: Shape;
}

export function callHost(hosts: Hosts, step: () => void, call: HostCall): unknown {
  const { name, args, params, result } = call;
  // Only the object's own functions are hosts, so that a name such as toString finds nothing it inherits.
  const host = Object.hasOwn(hosts, name) ? hosts[name] : undefined;
  if (!isHost(host)) return hostFailure(`no host function is registered for the extern fn "${name}"`, "an extern fn runs a host function.", `give a host function named "${name}".`);

  // The guard also covers the conversion of the result, since reading it can run host code, such as a getter.
  return guarded(() => incoming({ name, step }, "", result, host(...params.map((shape, index) => outgoing(name, shape, args[index])))), `the host function "${name}"`, "an extern fn runs a host function, and that call did not give a value Tuff can use.", `fix "${name}" so it returns a value, or catch the failure inside it.`);
}
