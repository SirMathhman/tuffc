// A yield leaves the braced block that holds it with its value. The checker gathers the yields of each block, so the block's
// kind is the join of their kinds and its result's, as the branches of an if join.
import { markYielding } from "../types/base/plain.ts";
import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import type { BlockExpr, Expr, YieldStatement } from "../../syntax/base/ast.ts";
import { joinKinds, typeMismatch } from "../arrays/kind-lengths.ts";
import type { InferKind, NameKinds } from "../calls/signature/signature.ts";
import { recordSized } from "./joined.ts";
import { aKind, joinKind, structUnion, type Kind } from "../types/base/kinds.ts";

/** One yield of a block: its value, and the kind of that value, undefined when it is not known before running. */
export interface Yielded {
  readonly expr: Expr;
  readonly kind: Kind | undefined;
}

/** What a block gives its check: the value of its check, and the yields it holds. */
export interface InBlock<T> {
  readonly value: T;
  readonly yields: readonly Yielded[];
}

/** The yields of each block being checked, innermost last. */
const frames: Yielded[][] = [];

/** Checks the statements of a block in a frame of its own, and gives the yields the block holds. */
export function inBlock<T>(run: () => T): InBlock<T> {
  const frame: Yielded[] = [];
  frames.push(frame);
  try {
    return { value: run(), yields: frame };
  } finally {
    frames.pop();
  }
}

/** Checks a yield: its value is checked, and it is added to the block that holds it. */
export function checkYield(
  source: string,
  stmt: YieldStatement,
  kinds: NameKinds,
  inferKind: InferKind,
): Result<NameKinds, InterpretTuffError> {
  const value = inferKind(source, stmt.value, kinds);
  return value.andThen((valueValue) => {
    const frame = frames[frames.length - 1];
    if (frame === undefined) {
      return err(
        interpretError(
          InterpretTuffReason.MalformedExpression,
          FILES.check,
          echoInput(source),
          `"yield" is not inside a braced block`,
          "a yield leaves the braced block that holds it, and this yield is in no block.",
          `put the yield inside braces that end in a value, such as let x = { yield 1; 0 };.`,
        ),
      );
    }

    frame.push({ expr: stmt.value, kind: valueValue });
    return ok(kinds);
  });
}

/**
 * The kind of a block whose yields are gathered: the join of their kinds and the kind of its result. Each value must have
 * one type, as the branches of an if must, and a plain number takes the sized type the others give.
 */
export function blockKind(
  source: string,
  block: BlockExpr,
  yields: readonly Yielded[],
  resultKind: Kind | undefined,
): Result<Kind | undefined, InterpretTuffError> {
  if (yields.length === 0) return ok(resultKind);

  markYielding(block);

  let joined: Kind | undefined;
  // The first kind starts the join as it is, so its lengths are kept when every kind agrees on them.
  for (const [index, kind] of [...yields.map((item) => item.kind), resultKind].entries()) {
    if (joined !== undefined && kind !== undefined && (joinKind(joined, kind) ?? structUnion(joined, kind)) === undefined) {
      return err(
        typeMismatch(
          source,
          `the yields and the final value of a block must have the same type, but one is ${aKind(joined)} and another is ${aKind(kind)}`,
          "a block yields one value, so every yield and its final value must have one type.",
          "give each yield and the final value the same type, such as yield 1; and then 2.",
        ),
      );
    }

    joined = index === 0 ? kind : joinKinds(joined, kind);
  }

  for (const item of yields) {
    const problem = recordSized(item.expr, joined, [item.expr], source);
    if (problem !== undefined) return err(problem);
  }

  const problem = recordSized(block, joined, [block.result], source);
  return problem === undefined ? ok(joined) : err(problem);
}
