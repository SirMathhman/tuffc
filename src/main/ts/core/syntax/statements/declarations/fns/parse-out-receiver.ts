// The receiver of an out fn: &NAME.this, &mut NAME.this, or NAME.this, where NAME. may be left out.
import { locateToken } from "../../../base/parse-base.ts";
import { locate } from "../../../../diagnostics/locate.ts";
import { err } from "../../../../diagnostics/result.ts";
import { TypeKind, type FnParam, type TypeExpr } from "../../../base/ast.ts";
import { scanReceiver, type ReceiverScan } from "../../../base/scan-receiver.ts";
import { describe, malformed, parsed, type Context, type Step } from "../../../base/parse-base.ts";

const RECEIVER_FIX = `write the receiver as &NAME.this, &mut NAME.this, or NAME.this, such as out fn get(&this) => 100;.`;

function problem<T>(ctx: Context, cause: string, why: string, fix = RECEIVER_FIX): Step<T> {
  return err(malformed(ctx.source, cause, why, fix));
}

/** The receiver as a parameter named NAME.this, with the reference mode that was written. */
function receiverParam(scan: ReceiverScan, name: string, struct: TypeExpr): FnParam {
  return { name: `${name}.this`, type: scan.reference ? { kind: TypeKind.Ref, referent: struct, writable: scan.writable } : struct };
}

/**
 * Parses the receiver of an out fn at pos, and gives the token after it. NAME must be the struct of the enclosing fn, or a struct
 * without type parameters. When NAME. is left out, the receiver names the struct of the enclosing fn.
 */
export function parseOutReceiver(ctx: Context, pos: number): Step<FnParam> {
  const scan = scanReceiver(ctx, pos);
  const form = scan.form;
  if (form === undefined) {
    return problem(ctx, `${describe(ctx.source, ctx.tokens[scan.at])}, where "NAME.this" is required for the receiver`, "a method's first parameter is the receiver, written &STRUCT.this, &mut STRUCT.this, or STRUCT.this, and the tokens here are not that.");
  }

  const written = form.name;
  if (written === undefined) {
    const enclosing = ctx.enclosing;
    if (enclosing === undefined) {
      return problem(
        ctx,
        `the receiver "this" at ${locateToken(ctx, scan.at)} has no enclosing struct`,
        "this, &this, and &mut this name the struct of the nearest enclosing fn without a return type, and this out fn is in none.",
        "declare the out fn inside a fn that ends in this, such as fn Wrapper() => { out fn get(&this) => 100; this }, or remove the receiver.",
      );
    }

    return parsed(receiverParam(scan, enclosing.name, enclosing), form.next);
  }

  const declared: TypeExpr | undefined = written.text === ctx.enclosing?.name ? ctx.enclosing : ctx.types.get(written.text);
  if (declared === undefined && ctx.enclosing !== undefined) {
    return problem(ctx, `"${written.text}" is not the fn "${ctx.enclosing.name}" whose body holds this out fn, so its receiver must name that fn`, "a receiver of an out fn names the struct of the nearest enclosing fn without a return type, and this name is neither that fn nor a struct in scope.");
  }
  if (declared?.kind !== TypeKind.Struct || declared.params.length > 0) {
    return problem(ctx, `"${written.text}" is not a struct declared without type parameters`, "a receiver is a struct or a reference to one, and the name before .this is not a struct.");
  }

  return parsed(receiverParam(scan, written.text, declared), form.next);
}
