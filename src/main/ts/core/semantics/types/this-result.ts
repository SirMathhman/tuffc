// The struct that a fn without a return type returns. Its name is a placeholder until the checker reads the body.
import { TypeKind, type StructType, type TypeExpr } from "../../syntax/base/ast.ts";
import { isStructKind, type StructKind } from "./base/kinds.ts";
import type { Value } from "./base/operate.ts";
import { instantiate } from "../../syntax/types/instantiate.ts";

/** Records the struct that a placeholder stands for, which the checker takes from the body of its fn. */
export function setResult(placeholder: StructType, struct: StructType): void {
  placeholder.resolution = struct;
}

/** The struct a type stands for: the resolved struct of a fn's placeholder, or the type itself. */
export function resolveStruct(struct: StructType): StructType {
  // An instance of a generic struct-fn was made before its fields were known, so it is made again from what the body gave.
  const generic = struct.template?.resolution;
  if (generic !== undefined) return { ...instantiate(generic, struct.args), owned: struct.owned };

  return struct.resolution === undefined ? struct : { ...struct.resolution, owned: struct.owned };
}

/** The value of a fn's result, labelled with the struct its placeholder resolves to, so the return check accepts it. */
export function labelResult(value: Value, returnType: TypeExpr): Value {
  if (!("elements" in value) || returnType.kind !== TypeKind.Struct || !isStructKind(value.kind)) return value;

  const kind: StructKind = { struct: resolveStruct(returnType) };
  return { kind, elements: value.elements };
}
