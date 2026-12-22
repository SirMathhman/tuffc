// The parts of a struct-fn that a method can be read from: the parameters that its out fns read, which become out lets, and
// a fn for each receiver-less out fn, which takes the struct by reference first, so Point::manhattan is a function value.
import { ExprKind, StatementKind, TypeKind, type CallExpr, type Expr, type FnParam, type FnStatement, type Statement } from "../../ast.ts";
import { memberPath, PATH_SEPARATOR, RECEIVER_SUFFIX } from "../../ast-kinds.ts";
import { collectNames } from "../../names.ts";
import type { Context } from "../../parse-base.ts";

/**
 * The parameters of a struct-fn that its out fns read. Each becomes an out let, "out let p = p;", at the start of the body, so
 * that it is a field of the struct, as the out fns of a body read only its out lets and their own parameters.
 */
export function capturedLets(params: readonly FnParam[], statements: readonly Statement[]): readonly Statement[] {
  const read = new Set<string>();
  collectNames(statements.filter((stmt) => stmt.kind === StatementKind.OutFn), read);
  const declared = new Set(statements.flatMap((stmt) => (stmt.kind === StatementKind.Let ? [stmt.name] : [])));

  return params
    .filter((param) => !param.name.endsWith(RECEIVER_SUFFIX) && read.has(param.name) && !declared.has(param.name))
    .map((param): Statement => ({ kind: StatementKind.Let, name: param.name, mutable: false, value: { kind: ExprKind.Identifier, name: param.name, alias: false }, out: true }));
}

/** The fns and the paths of a struct-fn's receiver-less out fns, and the paths of those that change the struct. */
export interface MethodValues {
  readonly fns: readonly FnStatement[];
  readonly paths: readonly string[];
  readonly mutating: readonly string[];
}

const NO_VALUES: MethodValues = { fns: [], paths: [], mutating: [] };

/**
 * Each receiver-less out fn of a struct-fn, as a fn named NAME::method that takes &NAME.this first. Its body calls the method on
 * that receiver, so the value runs the one method of the struct and copies none of its fields. A method that changes the struct
 * has no value.
 */
export function methodValues(stmt: FnStatement): MethodValues {
  if (stmt.thisResult !== true || stmt.returnType.kind !== TypeKind.Struct || stmt.body.kind !== ExprKind.Block) return NO_VALUES;

  const placeholder = stmt.returnType;
  const struct = placeholder.name;
  // The first parameter is not named NAME.this, which would make the fn a receiver fn, and no value of one is allowed.
  const receiver = `${struct}${PATH_SEPARATOR}this`;
  const outs = stmt.body.statements.flatMap((inner) => (inner.kind === StatementKind.OutFn && inner.receiver === undefined ? [inner] : []));
  const methods = outs.filter((method) => method.mutates !== true);
  const mutating = outs.filter((method) => method.mutates === true).map((method) => memberPath(struct, method.name));

  const fns = methods.map((method): FnStatement => {
    const call: CallExpr = {
      kind: ExprKind.Call,
      name: method.name,
      typeArgs: [],
      args: method.params.map((param): Expr => ({ kind: ExprKind.Identifier, name: param.name, alias: false })),
      receiver,
    };
    const self: FnParam = { name: receiver, type: { kind: TypeKind.Ref, referent: placeholder, writable: false } };
    const body: Expr = { kind: ExprKind.Block, statements: [], result: call };
    return { kind: StatementKind.Fn, name: memberPath(struct, method.name), typeParams: [], params: [self, ...method.params], returnType: { kind: TypeKind.Inferred }, body };
  });

  return { fns, paths: fns.map((fn) => fn.name), mutating };
}

/**
 * The statements that a declaration leaves in its block, and the context they are read in: a struct-fn adds the fns of its
 * method values after it, and their paths, so a method is read as a function value wherever the struct-fn is declared.
 */
/** The context and the statements that a declaration leaves behind. */
export interface Declared {
  readonly ctx: Context;
  readonly statements: readonly Statement[];
}

export function declareMethods(ctx: Context, stmt: Statement): Declared {
  if (stmt.kind !== StatementKind.Fn) return { ctx, statements: [stmt] };

  const values = methodValues(stmt);
  const inside: Context = {
    ...ctx,
    methodPaths: new Set([...(ctx.methodPaths ?? []), ...values.paths]),
    mutatingPaths: new Set([...(ctx.mutatingPaths ?? []), ...values.mutating]),
  };
  return { ctx: inside, statements: [stmt, ...values.fns] };
}
