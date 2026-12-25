// The boundary of a fn that a compiled file exports. TypeScript is not checked by Tuff, so each argument is checked against its
// declared type, and copied, before the fn runs, and each result is copied on the way out.
import { InterpretTuffReason } from "../core/diagnostics/reason.ts";
import { BIG_RANGES, RANGES } from "./machine.ts";
import { fail } from "./trap.ts";

/** The forms of value that cross the boundary. */
export enum ShapeKind {
  Number = "number",
  Boolean = "boolean",
  Array = "array",
  Struct = "struct",
}

/** The comparison of a refinement, with its bound written in digits. */
export interface Bound {
  readonly relation: string;
  readonly value: string;
}

/** A sized integer, named by its suffix in lower case, such as u8. */
export interface NumberShape {
  readonly kind: ShapeKind.Number;
  readonly type: string;
  readonly refinement?: Bound;
}

export interface BooleanShape {
  readonly kind: ShapeKind.Boolean;
}

export interface ArrayShape {
  readonly kind: ShapeKind.Array;
  readonly element: Shape;
  readonly length: number;
}

/** A field of a struct shape. must is the one value of a field of the type true or false. */
export interface FieldShape {
  readonly name: string;
  readonly shape: Shape;
  readonly must?: boolean;
}

export interface StructShape {
  readonly kind: ShapeKind.Struct;
  readonly id: number;
  readonly name: string;
  readonly fields: readonly FieldShape[];
}

export type Shape = NumberShape | BooleanShape | ArrayShape | StructShape;

const HOLDS: ReadonlyMap<string, (value: bigint, bound: bigint) => boolean> = new Map([
  ["==", (value: bigint, bound: bigint) => value === bound],
  ["!=", (value: bigint, bound: bigint) => value !== bound],
  ["<", (value: bigint, bound: bigint) => value < bound],
  ["<=", (value: bigint, bound: bigint) => value <= bound],
  [">", (value: bigint, bound: bigint) => value > bound],
  [">=", (value: bigint, bound: bigint) => value >= bound],
]);

/** A short text of a value that TypeScript passed, for a message. */
function shown(value: unknown): string {
  if (typeof value === "bigint") return `${value}n`;
  if (typeof value === "string") return JSON.stringify(value.slice(0, 40));
  if (Array.isArray(value)) return `an array of ${value.length}`;
  if (typeof value === "object" && value !== null) return "an object";

  return typeof value === "function" ? "a function" : String(value);
}

function mismatch(path: string, value: unknown, wanted: string): never {
  return fail(InterpretTuffReason.TypeMismatch, `the argument "${path}" is ${shown(value)}, where ${wanted} is required`, "a compiled fn relies on the types its Tuff source declares, and nothing checks TypeScript before the call.", `pass ${wanted} as "${path}".`);
}

function takeNumber(value: unknown, shape: NumberShape, path: string): unknown {
  const big = BIG_RANGES.get(shape.type);
  const [low, high] = big ?? RANGES.get(shape.type) ?? [0, 0];
  const whole = big === undefined ? typeof value === "number" && Number.isInteger(value) : typeof value === "bigint";
  const wanted = big === undefined ? `a whole number for ${shape.type}` : `a bigint for ${shape.type}`;
  if (!whole || (typeof value !== "number" && typeof value !== "bigint")) return mismatch(path, value, wanted);
  if (value < low || value > high) return fail(InterpretTuffReason.Overflow, `the argument "${path}" is ${shown(value)}, outside the range of ${shape.type}, which holds ${low} to ${high}`, "a value must stay inside the range of its type, and this one leaves it.", `pass a value from ${low} to ${high} as "${path}".`);

  const { refinement } = shape;
  if (refinement !== undefined && HOLDS.get(refinement.relation)?.(BigInt(value), BigInt(refinement.value)) !== true) return mismatch(path, value, `a value ${refinement.relation} ${refinement.value}`);

  return value;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function takeStruct(value: unknown, shape: StructShape, path: string): unknown {
  if (!isRecord(value)) return mismatch(path, value, `an object for the struct ${shape.name}`);

  return Object.fromEntries(
    shape.fields.map((field) => {
      const at = `${path}.${field.name}`;
      // Only the object's own fields are read, so an inherited one is missing.
      const part = take(Object.hasOwn(value, field.name) ? value[field.name] : undefined, field.shape, at);
      if (field.must !== undefined && part !== field.must) return mismatch(at, part, String(field.must));

      return [field.name, part];
    }),
  );
}

/** The value as the fn takes it: checked against the shape, and copied, so the caller keeps no part of it. */
export function take(value: unknown, shape: Shape, path: string): unknown {
  if (shape.kind === ShapeKind.Number) return takeNumber(value, shape, path);
  if (shape.kind === ShapeKind.Boolean) return typeof value === "boolean" ? value : mismatch(path, value, "a boolean");
  if (shape.kind === ShapeKind.Struct) return takeStruct(value, shape, path);
  if (!Array.isArray(value) || value.length !== shape.length) return mismatch(path, value, `an array of ${shape.length}`);

  return Array.from({ length: shape.length }, (_, index) => take(value[index], shape.element, `${path}[${index}]`));
}
