// The mode of a closure, read from the names its body writes.
import { FnMode } from "../../syntax/ast-kinds.ts";
import type { Expr } from "../../syntax/ast.ts";
import { collectWrites } from "./signature.ts";

/**
 * The mode of a closure with these parameters and this body: FnMut when the body writes a name it sees from outside,
 * and Fn otherwise. isOutside tells whether a name is a variable of the scope the closure was written in.
 */
export function closureMode(params: readonly string[], body: Expr, isOutside: (name: string) => boolean): FnMode {
  const written = new Set<string>();
  collectWrites(body, written, new Set());
  for (const name of written) {
    if (!params.includes(name) && isOutside(name)) return FnMode.FnMut;
  }

  return FnMode.Fn;
}
