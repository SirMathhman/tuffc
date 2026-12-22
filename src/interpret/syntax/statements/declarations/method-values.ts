// The parts of a struct-fn that a method can be read from: the parameters that its out fns read, which become out lets, and
// a fn for each receiver-less out fn, which takes the struct by reference first, so Point::manhattan is a function value.
import { ExprKind, StatementKind, TypeKind, type Expr, type FnParam, type FnStatement, type Statement } from "../../ast.ts";
import { memberPath, PATH_SEPARATOR, RECEIVER_SUFFIX } from "../../ast-kinds.ts";

/** The names that a tree reads through an identifier, at any depth. */
export function identifierNames(node: unknown, names: Set<string> = new Set()): Set<string> {
  if (typeof node !== "object" || node === null) return names;
  if (Array.isArray(node)) {
    for (const child of node) identifierNames(child, names);

    return names;
  }

  if ("kind" in node && node.kind === ExprKind.Identifier && "name" in node && typeof node.name === "string") names.add(node.name);
  for (const child of Object.values(node)) identifierNames(child, names);

  return names;
}

/**
 * The parameters of a struct-fn that its out fns read. Each becomes an out let, "out let p = p;", at the start of the body, so
 * that it is a field of the struct, as the out fns of a body read only its out lets and their own parameters.
 */
export function capturedLets(params: readonly FnParam[], statements: readonly Statement[]): readonly Statement[] {
  const read = identifierNames(statements.filter((stmt) => stmt.kind === StatementKind.OutFn));
  const declared = new Set(statements.flatMap((stmt) => (stmt.kind === StatementKind.Let ? [stmt.name] : [])));

  return params
    .filter((param) => !param.name.endsWith(RECEIVER_SUFFIX) && read.has(param.name) && !declared.has(param.name))
    .map((param): Statement => ({ kind: StatementKind.Let, name: param.name, mutable: false, value: { kind: ExprKind.Identifier, name: param.name, alias: false }, out: true }));
}

/** The fns and the paths of a struct-fn's receiver-less out fns, as read from its body. */
export interface MethodValues {
  readonly fns: readonly FnStatement[];
  readonly paths: readonly string[];
}

const NO_VALUES: MethodValues = { fns: [], paths: [] };

/**
 * Each receiver-less out fn of a struct-fn, as a fn named NAME::method that takes &NAME.this first. Its body reads each out let
 * of the struct from that receiver, so the value is the method on that struct. A method that changes the struct has no value.
 */
export function methodValues(stmt: FnStatement): MethodValues {
  if (stmt.thisResult !== true || stmt.returnType.kind !== TypeKind.Struct || stmt.body.kind !== ExprKind.Block) return NO_VALUES;

  const placeholder = stmt.returnType;
  const struct = placeholder.name;
  // The first parameter is not named NAME.this, which would make the fn a receiver fn, and no value of one is allowed.
  const receiver = `${struct}${PATH_SEPARATOR}this`;
  const fields = stmt.body.statements.flatMap((inner) => (inner.kind === StatementKind.Let && inner.out === true ? [inner.name] : []));
  const methods = stmt.body.statements.flatMap((inner) => (inner.kind === StatementKind.OutFn && inner.receiver === undefined && inner.mutates !== true ? [inner] : []));

  const fns = methods.map((method): FnStatement => {
    const params = method.params.map((param) => param.name);
    const lets = fields.filter((field) => !params.includes(field)).map((field): Statement => ({
      kind: StatementKind.Let,
      name: field,
      mutable: false,
      value: { kind: ExprKind.Field, target: { kind: ExprKind.Identifier, name: receiver, alias: false }, name: field },
    }));
    const inner: Expr = method.body;
    const statements = inner.kind === ExprKind.Block ? inner.statements : [];
    const result: Expr = inner.kind === ExprKind.Block ? inner.result : inner;

    const body: Expr = { kind: ExprKind.Block, statements: [...lets, ...statements], result };
    const self: FnParam = { name: receiver, type: { kind: TypeKind.Ref, referent: placeholder, writable: false } };
    return { kind: StatementKind.Fn, name: memberPath(struct, method.name), typeParams: [], params: [self, ...method.params], returnType: { kind: TypeKind.Inferred }, body };
  });

  return { fns, paths: fns.map((fn) => fn.name) };
}
