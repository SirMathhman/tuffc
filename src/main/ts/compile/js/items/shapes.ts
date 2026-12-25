// The shape of a value that crosses to TypeScript, read from a declared type. The .d.ts file, the declarations of --types, and
// the checks of a call from TypeScript all take the form of a type from here.
import { err, ok, type Result } from "../../../core/diagnostics/result.ts";
import { allResults } from "../../../core/diagnostics/result-loops.ts";
import { TypeKind, type ArrayType, type SizedType, type StructType, type TypeExpr } from "../../../core/syntax/base/ast.ts";
import { resolveStruct } from "../../../core/semantics/types/this-result.ts";
import { ShapeKind, type Shape } from "../../../runtime/boundary.ts";

/** Why a type has no shape. The cause is absent when the type itself is the problem, so the caller names where it stands. */
export interface ShapeProblem {
  readonly cause?: string;
}

/** What a user of shapes allows. */
export interface ShapeRules {
  /** Whether an owned array type, which carries a drop, has a shape. */
  readonly owned: boolean;
  /** The shape of a struct, or why it has none. */
  readonly struct: (struct: StructType) => Result<Shape, ShapeProblem>;
}

function numberShape(type: SizedType): Shape {
  const { refinement } = type;
  const bound = refinement === undefined ? undefined : { relation: refinement.relation, value: String(refinement.value) };
  return { kind: ShapeKind.Number, type: type.suffix.toLowerCase(), refinement: bound };
}

function arrayShape(type: ArrayType, rules: ShapeRules): Result<Shape, ShapeProblem> {
  // A slice is a view of part of an array, which a plain array does not hold.
  if (type.slice === true || type.lengthParam !== undefined || (!rules.owned && (type.owned?.length ?? 0) > 0)) return err({});

  return shapeOfType(type.element, rules).map((element) => ({ kind: ShapeKind.Array, element, length: Number(type.length) }));
}

/** The shape of a type. A reference, union, char, fn, or slice has none. */
export function shapeOfType(type: TypeExpr, rules: ShapeRules): Result<Shape, ShapeProblem> {
  if (type.kind === TypeKind.Sized) return ok(numberShape(type));
  if (type.kind === TypeKind.Bool) return ok({ kind: ShapeKind.Boolean });
  if (type.kind === TypeKind.Array) return arrayShape(type, rules);
  if (type.kind === TypeKind.Struct) return rules.struct(resolveStruct(type));

  return err({});
}

/** The rules of an exported signature: a plain struct with public fields, and no drop at any depth. dropped holds struct ids. */
export function exportRules(dropped: ReadonlySet<number>): ShapeRules {
  const rules: ShapeRules = {
    owned: false,
    struct: (struct) => {
      const refuse = (why: string): Result<Shape, ShapeProblem> => err({ cause: `the struct "${struct.name}" in an exported signature ${why}` });
      if (struct.opaque === true) return refuse("is an extern type");
      if (struct.template !== undefined || struct.params.length > 0) return refuse("is generic");
      if (struct.fields.some((field) => field.hidden === true)) return refuse("has a private field");
      if (dropped.has(struct.id) || (struct.owned?.length ?? 0) > 0) return refuse("has a drop");

      return allResults(struct.fields, (field) =>
        shapeOfType(field.type, rules)
          .map((shape) => ({ name: field.name, shape, must: field.must }))
          .mapErr((problem): ShapeProblem => ({ cause: problem.cause ?? `the field "${field.name}" of the struct "${struct.name}" in an exported signature has a type that TypeScript cannot hold` })),
      ).map((fields): Shape => ({ kind: ShapeKind.Struct, id: struct.id, name: struct.name, fields }));
    },
  };
  return rules;
}

/** The TypeScript type of a value of the shape, given the name each struct has by its id. */
export function tsType(shape: Shape, names: ReadonlyMap<number, string>): string | undefined {
  if (shape.kind === ShapeKind.Number) return shape.type.endsWith("64") || shape.type.endsWith("size") ? "bigint" : "number";
  if (shape.kind === ShapeKind.Boolean) return "boolean";
  if (shape.kind === ShapeKind.Struct) return names.get(shape.id);

  const element = tsType(shape.element, names);
  return element === undefined ? undefined : `${element}[]`;
}
