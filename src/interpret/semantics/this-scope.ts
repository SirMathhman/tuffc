// A bare this: a struct of the names in scope in the nearest fn, or in the root scope outside any fn.
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { TypeKind, type FieldDecl, type MethodDecl, type StructType, type TypeExpr } from "../syntax/ast.ts";
import { METHOD_KEY, mutOutKey, OUT_FN_PREFIX, outFnKey, outKey } from "./functions.ts";
import { SCOPE_MARK } from "./calls/signature.ts";
import { isKindEntry, isSignature, type NameKind, type NameKinds } from "./calls/signature.ts";
import { declaredKind, isAggregateCell, unknownName, valueOf, type Binding, type MutableCell, type Scope } from "./scope.ts";
import { isArrayKind, isRefKind, isSizedKind, isStructKind, isUnionKind, suffixOf, ValueKind, type Kind, type StructKind } from "./types/kinds.ts";
import { fitKind, isTyped, type Value } from "./types/operate.ts";
import { methodExport } from "./calls/call-errors.ts";

/** The struct id of every bare this. No declared struct has a negative id, so the two never match. */
const THIS_ID = -1;

/** The name a bare this gives its struct type, for messages. */
const THIS_NAME = "this";

/** An identifier: the names that a binding can have. Function signatures and the markers have spaces. */
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * The type of a value of this kind, or undefined when the kind does not name a type, such as an array
 * of unknown length or a reference of unknown referent. A plain number has the type I32 in a bare this.
 */
export function typeOfKind(kind: Kind | undefined): TypeExpr | undefined {
  if (kind === undefined) return undefined;
  if (kind === ValueKind.Number) return { kind: TypeKind.Sized, suffix: "I32" };
  if (kind === ValueKind.Boolean) return { kind: TypeKind.Bool };
  if (kind === ValueKind.Void) return { kind: TypeKind.Void };
  if (typeof kind === "string") return isSizedKind(kind) ? { kind: TypeKind.Sized, suffix: suffixOf(kind) } : undefined;
  if (isStructKind(kind)) return kind.struct;
  if (isArrayKind(kind)) {
    const element = typeOfKind(kind.element);
    if (element === undefined || kind.length === undefined) return undefined;

    return { kind: TypeKind.Array, element, length: BigInt(kind.length) };
  }
  if (isRefKind(kind)) {
    const referent = typeOfKind(kind.referent);
    return referent === undefined ? undefined : { kind: TypeKind.Ref, referent, writable: kind.writable };
  }
  if (isUnionKind(kind)) {
    const members = kind.members.map((member) => typeOfKind(member));
    const known = members.filter((member): member is TypeExpr => member !== undefined);
    return known.length === members.length ? { kind: TypeKind.Union, members: known } : undefined;
  }

  return undefined;
}

/** The struct type of a bare this: one field for each name, in the order given. */
function thisStruct(fields: readonly FieldDecl[], methods: readonly MethodDecl[]): StructType {
  return { kind: TypeKind.Struct, name: THIS_NAME, id: THIS_ID, params: [], args: [], fields, methods };
}

/** Sorts the entries by name, so the fields of a bare this always come in one order. */
function byName<T>(entries: readonly (readonly [string, T])[]): (readonly [string, T])[] {
  return [...entries].sort(([a], [b]) => (a < b ? -1 : 1));
}

/**
 * The kind of this.name at one point of the check. The name must be one of the names a bare this holds: those after
 * the last fn marker, or every name at the top level. An outer name inside a fn is unknown.
 */
export function localKind(source: string, kinds: NameKinds, name: string): Result<Kind | undefined, InterpretTuffError> {
  const entries = [...kinds];
  const start = entries.reduce((found, [key], index) => (key === SCOPE_MARK ? index : found), -1);
  const local = entries.slice(start + 1).find(([key]) => key === name);
  if (local === undefined || !isKindEntry(local[1])) return err(unknownName(FILES.check, source, name));

  return ok(local[1]);
}

/** The binding of this.name at run time: the name must be in the nearest fn's scope, or in the root outside any fn. */
export function lookupLocal(source: string, scope: Scope, name: string): Result<Binding, InterpretTuffError> {
  for (let current: Scope | undefined = scope; current !== undefined; current = current.parent) {
    const binding = current.bindings.get(name);
    if (binding !== undefined) return ok(binding);

    if (current.fnScope === true) break;
  }

  return err(unknownName(FILES.evaluate, source, name));
}

/** The kind of a bare this at one point of the check: the names after the last fn marker, or all names at the top level. */
export function thisKind(kinds: NameKinds, outOnly: boolean): Kind | undefined {
  const entries = [...kinds];
  const start = entries.reduce((found, [name], index) => (name === SCOPE_MARK ? index : found), -1);
  const fields: (readonly [string, FieldDecl])[] = [];
  const methods: MethodDecl[] = [];
  for (const [name, kind] of entries.slice(start + 1)) {
    if (name.startsWith(OUT_FN_PREFIX)) {
      if (isSignature(kind) && kind.method !== undefined) methods.push(kind.method);

      continue;
    }

    if (!IDENTIFIER.test(name) || !isKindEntry(kind) || (outOnly && !kinds.has(outKey(name)))) continue;

    const type = typeOfKind(kind);
    if (type === undefined) return undefined;

    fields.push([name, { name, type, mutable: kinds.has(mutOutKey(name)) }]);
  }

  const struct: StructKind = { struct: thisStruct(byName(fields).map(([, field]) => field), methods) };
  return struct;
}

/**
 * The error for an out let, or an out fn when method is true, that cannot export its name: one outside any fn, which
 * has no struct to export to, or one whose name an earlier one of the same fn already exports. Undefined when valid.
 */
export function outProblem(source: string, name: string, kinds: NameKinds, method: boolean): InterpretTuffError | undefined {
  const entries = [...kinds];
  const start = entries.reduce((found, [key], index) => (key === SCOPE_MARK ? index : found), -1);
  const label = method ? "out fn" : "out let";
  if (start !== -1 && kinds.has(METHOD_KEY)) return methodExport(source, name, label);

  const noun = method ? "method" : "field";
  const key = method ? outFnKey(name) : outKey(name);
  if (start === -1) {
    const example = method ? `fn Pt() => { out fn ${echoInput(name)}() => 1; this }` : `fn Pt() => { out let ${echoInput(name)} = 1; this }`;
    return interpretError(
      InterpretTuffReason.MalformedExpression,
      FILES.check,
      echoInput(source),
      `the ${label} "${echoInput(name)}" is outside any fn, so there is no struct for it to be a ${noun} of`,
      `${label} makes a name a ${noun} of the struct that a fn returns, and only a name in a fn body has such a struct.`,
      `move the ${label} into the body of a fn that ends in this, such as ${example}.`,
    );
  }

  const other = method ? outKey(name) : outFnKey(name);
  if (entries.slice(start + 1).some(([existing]) => existing === other)) {
    return interpretError(
      InterpretTuffReason.MalformedExpression,
      FILES.check,
      echoInput(source),
      `the name "${echoInput(name)}" is both a field and a method of one fn`,
      "a field and a method of one struct are read as NAME and NAME(...), so one name cannot be both.",
      `rename the out let or the out fn "${echoInput(name)}", so each has its own name.`,
    );
  }
  if (entries.slice(start + 1).some(([existing]) => existing === key)) {
    return interpretError(
      InterpretTuffReason.MalformedExpression,
      FILES.check,
      echoInput(source),
      `the ${noun} "${echoInput(name)}" is exported by two ${label}s of one fn`,
      `a struct holds each ${noun} once, so each out name of a fn can appear in one ${label} only.`,
      `remove the second ${label} of "${echoInput(name)}", or give it another name.`,
    );
  }

  return undefined;
}

/** The out lets of the nearest fn, with their kinds: the names a method of the struct it returns reads. */
export function outFields(kinds: NameKinds): [string, NameKind][] {
  const entries = [...kinds];
  const start = entries.reduce((found, [name], index) => (name === SCOPE_MARK ? index : found), -1);

  return entries.slice(start + 1).filter(([name, kind]) => IDENTIFIER.test(name) && !isSignature(kind) && kinds.has(outKey(name)));
}

/** A plain number becomes an I32, since a bare this declares each field with a type. Aggregates are changed inside. */
function withTypedNumbers(source: string, value: Value): Result<Value, InterpretTuffError> {
  if (isTyped(value)) {
    if (value.kind !== ValueKind.Number) return ok(value);

    const fit = fitKind(ValueKind.I32, value.value, source);
    return fit.ok ? ok({ kind: ValueKind.I32, value: fit.value }) : fit;
  }
  if (!("elements" in value)) return ok(value);

  const elements: Value[] = [];
  for (const element of value.elements) {
    const typed = withTypedNumbers(source, element);
    if (!typed.ok) return typed;

    elements.push(typed.value);
  }

  return ok({ ...value, elements });
}

/**
 * The type of a binding's cell at run time. A run-time array kind does not carry its length, so an array's
 * length is its number of elements, and its element type is the type of its first element.
 */
function typeOfCell(cell: MutableCell): TypeExpr | undefined {
  if (!isAggregateCell(cell)) return typeOfKind(declaredKind(cell));
  if (isStructKind(cell.kind)) return cell.kind.struct;

  const [first] = cell.elements;
  if (first === undefined) return undefined;

  const element = typeOfCell(first);
  return element === undefined ? undefined : { kind: TypeKind.Array, element, length: BigInt(cell.elements.length) };
}

/** The value of a bare this at run time: a struct of the names visible in the nearest fn, or in the root outside any fn. */
export function thisValue(source: string, scope: Scope, outOnly: boolean): Result<Value, InterpretTuffError> {
  const found = new Map<string, Binding>();
  for (let current: Scope | undefined = scope; current !== undefined; current = current.parent) {
    for (const [name, binding] of current.bindings) {
      if (!found.has(name)) found.set(name, binding);
    }
    if (current.fnScope === true) break;
  }

  const fields: FieldDecl[] = [];
  const elements: Value[] = [];
  for (const [name, binding] of byName([...found])) {
    if (outOnly && binding.out !== true) continue;
    // A bare this moves the value of each owning name it holds into its struct, so the name no longer drops it.
    if (binding.owner !== undefined) binding.owner.moved = true;

    const type = typeOfCell(binding.cell);
    if (type === undefined) {
      return err(
        interpretError(
          InterpretTuffReason.TypeMismatch,
          FILES.evaluate,
          echoInput(source),
          `the name "${echoInput(name)}" has no type that a bare this can give it`,
          "a bare this is a struct, and each name in it needs a type, which an array of unknown length or a reference of unknown referent does not have.",
          "give the array a length by writing its elements, or bind the value to a name with a known type before using this.",
        ),
      );
    }

    const element = withTypedNumbers(source, valueOf(binding.cell));
    if (!element.ok) return element;

    fields.push({ name, type, mutable: binding.out === true && binding.mutable });
    elements.push(element.value);
  }

  const kind: StructKind = { struct: thisStruct(fields, []) };
  return ok({ kind, elements });
}
