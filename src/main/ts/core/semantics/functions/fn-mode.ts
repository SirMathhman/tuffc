// The names a closure sees from outside, and whether it writes each one.
import type { Expr } from "../../syntax/base/ast.ts";
import { collectNames } from "../../syntax/base/names.ts";

/**
 * The names that a closure with these parameters and this body sees from outside, each with whether it writes the
 * name. writes holds the names the body writes, directly or through the fns it calls.
 */
export function captures(params: readonly string[], body: Expr, writes: ReadonlySet<string>): ReadonlyMap<string, boolean> {
  const named = new Set<string>();
  collectNames(body, named);
  const seen = new Map<string, boolean>();
  for (const name of [...named, ...writes]) {
    if (!params.includes(name)) seen.set(name, writes.has(name));
  }

  return seen;
}
