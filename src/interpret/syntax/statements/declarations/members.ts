// The members of a struct-fn that its methods reach: the lets and parameters they read become fields of the struct, and the fns
// they call become methods of it. Those that are not declared out are private: only the methods see them.
import { ExprKind, StatementKind, TypeKind, type CallExpr, type Expr, type FnParam, type FnStatement, type OutFnStatement, type Statement } from "../../ast.ts";
import { memberPath, PATH_SEPARATOR, RECEIVER_SUFFIX } from "../../ast-kinds.ts";
import { collectFieldReads } from "../../names.ts";
import type { Context } from "../../parse-base.ts";

/** The names that a tree reads or writes, and the names of the fns it calls, at any depth. seen holds the objects already visited. */
function collectUses(node: unknown, names: Set<string>, calls: Set<string>, seen: Set<object>): void {
  if (typeof node !== "object" || node === null || seen.has(node)) return;

  seen.add(node);
  if ("kind" in node && node.kind !== ExprKind.Field) {
    if ("name" in node && typeof node.name === "string") names.add(node.name);
    if ("receiver" in node && typeof node.receiver === "string") names.add(node.receiver);
    if (node.kind === ExprKind.Call && "name" in node && typeof node.name === "string") calls.add(node.name);
  }
  for (const child of Object.values(node)) collectUses(child, names, calls, seen);
}

function callsOf(nodes: unknown): ReadonlySet<string> {
  const calls = new Set<string>();
  collectUses(nodes, new Set(), calls, new Set());
  return calls;
}

/** The fns of the body that are methods of the struct: those that take it as this, and those a method calls. */
function memberFns(struct: string, statements: readonly Statement[]): ReadonlySet<FnStatement> {
  const fns = statements.flatMap((stmt) => (stmt.kind === StatementKind.Fn && stmt.typeParams.length === 0 && stmt.thisResult !== true ? [stmt] : []));
  const members = new Set(fns.filter((fn) => fn.params[0]?.name === `${struct}${RECEIVER_SUFFIX}`));
  let found = true;
  while (found) {
    const called = callsOf([...members, ...statements.filter((stmt) => stmt.kind === StatementKind.OutFn)]);
    const next = fns.filter((fn) => !members.has(fn) && called.has(fn.name) && fn.params[0]?.name.endsWith(RECEIVER_SUFFIX) !== true);
    for (const fn of next) members.add(fn);

    found = next.length > 0;
  }

  return members;
}

/** The private method that a member fn of the body is. */
function privateMethod(struct: string, fn: FnStatement): OutFnStatement {
  const receiver = fn.params[0]?.name === `${struct}${RECEIVER_SUFFIX}` ? fn.params[0] : undefined;
  const writable = receiver?.type.kind === TypeKind.Ref && receiver.type.writable;
  const returnType = fn.returnType.kind === TypeKind.Inferred ? undefined : fn.returnType;

  return { kind: StatementKind.OutFn, name: fn.name, receiver, params: receiver === undefined ? fn.params : fn.params.slice(1), body: fn.body, mutates: writable && returnType !== undefined, returnType, private: true };
}

/**
 * The body with each member fn as a private method, in its place. A member without this stays a fn too when the body itself
 * calls it while it builds the struct.
 */
function withPrivateMethods(struct: string, statements: readonly Statement[], result: unknown): readonly Statement[] {
  const members = memberFns(struct, statements);
  const building = callsOf([...statements.filter((stmt) => stmt.kind !== StatementKind.OutFn && !(stmt.kind === StatementKind.Fn && members.has(stmt))), result]);

  return statements.flatMap((stmt): readonly Statement[] => {
    if (stmt.kind !== StatementKind.Fn || !members.has(stmt)) return [stmt];

    const method = privateMethod(struct, stmt);
    return method.receiver === undefined && building.has(stmt.name) ? [stmt, method] : [method];
  });
}

/**
 * The statements of a struct-fn's body with its members in place. A parameter written out, or read by a method, becomes a let at
 * the start of the body, "let p = p;", so that it is a field of the struct. An out one is a public field. A let or parameter
 * that a method uses and that is not out is a private field.
 */
export function structMembers(struct: string, params: readonly FnParam[], statements: readonly Statement[], result: unknown): readonly Statement[] {
  const members = withPrivateMethods(struct, statements, result);
  const methods = members.flatMap((stmt) => (stmt.kind === StatementKind.OutFn ? [stmt] : []));
  const used = new Set<string>();
  collectUses(methods, used, new Set(), new Set());
  // A method with a receiver reads a field of its struct through it too, as P.this.x does.
  for (const method of methods) {
    if (method.receiver !== undefined) collectFieldReads(method.body, method.receiver.name, used);
  }

  const declared = new Set(members.flatMap((stmt) => (stmt.kind === StatementKind.Let ? [stmt.name] : [])));
  const fromParams = params
    .filter((param) => !param.name.endsWith(RECEIVER_SUFFIX) && (param.out === true || used.has(param.name)) && !declared.has(param.name))
    .map((param): Statement => ({ kind: StatementKind.Let, name: param.name, mutable: false, value: { kind: ExprKind.Identifier, name: param.name, alias: false }, out: param.out, captured: param.out !== true }));
  const lets = members.map((stmt): Statement => (stmt.kind === StatementKind.Let && stmt.out !== true && used.has(stmt.name) ? { ...stmt, captured: true } : stmt));

  return [...fromParams, ...lets];
}

/** The fns and the paths of a struct-fn's receiver-less out fns, and the paths of those that change the struct. */
export interface MethodValues {
  readonly fns: readonly FnStatement[];
  readonly paths: readonly string[];
  readonly mutating: readonly string[];
}

const NO_VALUES: MethodValues = { fns: [], paths: [], mutating: [] };

/**
 * Each out fn of a struct-fn that takes no receiver or one of that struct, as a fn named NAME::method that takes &NAME.this first. Its body calls the method on
 * that receiver, which is taken by value when the method takes its struct by value, so the value runs the one method of the struct and copies none of its fields. A method that changes the struct
 * has no value.
 */
export function methodValues(stmt: FnStatement): MethodValues {
  // A generic struct-fn's methods have no paths, since a path names no type arguments.
  if (stmt.thisResult !== true || stmt.typeParams.length > 0 || stmt.returnType.kind !== TypeKind.Struct || stmt.body.kind !== ExprKind.Block) return NO_VALUES;

  const placeholder = stmt.returnType;
  const struct = placeholder.name;
  // The first parameter is not named NAME.this, which would make the fn a receiver fn, and no value of one is allowed.
  const receiver = `${struct}${PATH_SEPARATOR}this`;
  const outs = stmt.body.statements.flatMap((inner) => (inner.kind === StatementKind.OutFn && inner.private !== true && inner.thisResult !== true && (inner.receiver === undefined || inner.receiver.name === `${struct}${RECEIVER_SUFFIX}`) ? [inner] : []));
  const changes = (method: OutFnStatement): boolean => method.mutates === true || (method.receiver?.type.kind === TypeKind.Ref && method.receiver.type.writable);
  const methods = outs.filter((method) => !changes(method));
  const mutating = outs.filter(changes).map((method) => memberPath(struct, method.name));

  const fns = methods.map((method): FnStatement => {
    const call: CallExpr = {
      kind: ExprKind.Call,
      name: method.name,
      typeArgs: [],
      args: method.params.map((param): Expr => ({ kind: ExprKind.Identifier, name: param.name, alias: false })),
      receiver,
    };
    const byValue = method.receiver !== undefined && method.receiver.type.kind !== TypeKind.Ref;
    const self: FnParam = { name: receiver, type: byValue ? placeholder : { kind: TypeKind.Ref, referent: placeholder, writable: false } };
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
