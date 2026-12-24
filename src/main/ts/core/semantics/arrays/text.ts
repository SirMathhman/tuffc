// Text at run time: the value of a string literal, and == and != on the bytes of two strings.
import type { InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import type { TextExpr } from "../../syntax/base/ast.ts";
import { Operator } from "../../syntax/base/tokenize.ts";
import { toCell, valueOf, type Scope } from "../state/scope.ts";
import { argsKind, textKind, textSliceKind, ValueKind } from "../types/base/kinds.ts";
import { booleanValue, isElements, isRefValue, type Typed, type Value } from "../types/base/operate.ts";

const literals = new WeakMap<TextExpr, Value>();

/**
 * A string literal: a shared reference to its bytes. Nothing can write through it, so each literal is built once, and running it
 * again costs nothing.
 */
export function textValue(expr: TextExpr): Value {
  const built = literals.get(expr) ?? buildText(expr.bytes);
  literals.set(expr, built);

  return built;
}

/** The text a host returns for the whole run: the UTF-8 bytes of its JS string, as a reference to them. */
export function hostedText(returned: unknown): Value {
  return buildText(Array.from(new TextEncoder().encode(String(returned)), (byte) => BigInt(byte)));
}

function buildText(bytes: readonly bigint[]): Value {
  const kind = textKind(bytes.length);
  const target = toCell({ kind: { element: ValueKind.Char, length: bytes.length, text: true }, elements: bytes.map((value) => ({ kind: ValueKind.Char, value })) });

  return { kind, target };
}

/** The program's arguments as `&[&Str]`: a slice of one text reference per argument, each holding the argument's UTF-8 bytes. */
export function argsValue(args: readonly string[]): Value {
  const elements = args.map((arg) => buildText(Array.from(new TextEncoder().encode(arg), (byte) => BigInt(byte))));
  const list = { kind: { element: textSliceKind(), slice: true }, elements };

  return { kind: argsKind(), target: toCell(list) };
}

/** The bytes of text, seen through any references. Undefined for a value that is not text. */
function bytesOf(value: Value): readonly Value[] | undefined {
  if (isRefValue(value)) return bytesOf(valueOf(value.target));

  return isElements(value) && "element" in value.kind && value.kind.text === true ? value.elements : undefined;
}

/** == or != of two strings, which compares their bytes. Undefined when the operator or a side is something else. */
export function compareText(source: string, op: Operator, left: Value, right: Value): Result<Typed, InterpretTuffError> | undefined {
  if (op !== Operator.Equal && op !== Operator.NotEqual) return undefined;

  const a = bytesOf(left);
  const b = bytesOf(right);
  if (a === undefined || b === undefined) return undefined;

  let same = a.length === b.length;
  for (let index = 0; same && index < a.length; index += 1) {
    const x = a[index];
    const y = b[index];
    same = x !== undefined && y !== undefined && "value" in x && "value" in y && x.value === y.value;
  }

  return ok(booleanValue(op === Operator.Equal ? same : !same));
}
