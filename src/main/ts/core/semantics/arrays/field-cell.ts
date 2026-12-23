// Finds the storage of one field of a struct.
import { FILES, InterpretTuffReason, interpretError, type InterpretTuffError, echoInput } from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { TypeKind, type FieldDecl } from "../../syntax/base/ast.ts";
import { isAggregateCell, toCell, type MutableCell } from "../state/scope.ts";
import { aKind, isArrayKind, isStructKind, ValueKind, type Kind } from "../types/base/kinds.ts";

/** A field of a struct: its declaration and its position among the fields. */
export interface FoundField {
  readonly field: FieldDecl;
  readonly position: number;
}

/** The field of this name in a value of this kind. The value must be a struct that has it. */
export function findField(file: string, source: string, kind: Kind, name: string): Result<FoundField, InterpretTuffError> {
  const fields = isStructKind(kind) ? kind.struct.fields : [];
  const position = fields.findIndex((field) => field.name === name);
  const field = fields[position];
  if (field !== undefined) return ok({ field, position });

  return err(
    interpretError(
      InterpretTuffReason.TypeMismatch,
      file,
      echoInput(source),
      `.${echoInput(name)} is read from ${aKind(kind)}, which has no field of that name`,
      "a field read names a field of a struct, and this struct declares no field of that name.",
      `use a field that the struct declares, such as p.x for struct P { x : I32 }.`,
    ),
  );
}

/** The error for reading or writing a private field outside a method of its struct. */
export function privateField(file: string, source: string, name: string): InterpretTuffError {
  return interpretError(InterpretTuffReason.TypeMismatch, file, echoInput(source), `.${echoInput(name)} is a private field`, "a field that is not declared out is private to the methods of its struct.", `declare it as out ${echoInput(name)} to read it here, or add an out fn that returns it.`);
}

/** The cell of a field, with its declaration. */
export interface FieldCell {
  readonly field: FieldDecl;
  readonly cell: MutableCell;
}

export function fieldCell(source: string, cell: MutableCell, name: string): Result<FieldCell, InterpretTuffError> {
  // An array's length is read as a field of it, though no cell stores it.
  if (name === "length" && isAggregateCell(cell) && isArrayKind(cell.kind)) {
    const length = toCell({ kind: ValueKind.USize, value: BigInt(cell.elements.length) });
    return ok({ field: { name, type: { kind: TypeKind.Sized, suffix: "USize" }, mutable: false }, cell: length });
  }

  const found = findField(FILES.evaluate, source, cell.kind, name);
  if (!found.ok) return found;

  const inner = !isAggregateCell(cell) ? undefined : cell.elements[found.value.position];
  // A struct cell holds one cell for each declared field, so the field found has one.
  return ok({ field: found.value.field, cell: inner ?? cell });
}
