// Writes contract objects. An object is the reference it is made from, with the methods of its struct in the order the
// contract declares them, so a call through it needs no name of the source.
import { isParamKind, isRefKind, isStructKind, type Kind, type ParamKind, type RefKind } from "../../../core/semantics/types/kinds.ts";
import { kindOfType } from "../../../core/semantics/types/type-test.ts";
import { objectType } from "../../../core/syntax/types/object-type.ts";
import { bindTypes, substitute } from "../../../core/syntax/types/instantiate.ts";
import { TypeKind, type CallExpr, type Contract, type ContractObjectExpr } from "../../../core/syntax/ast.ts";
import { boundKind, typeIn } from "../base/bound.ts";
import { holding } from "../base/drops.ts";
import { hold, type EmitExpression, type Emitted, type Env, type Writer } from "../base/writer.ts";
import { typed } from "../data/aggregates.ts";
import { followed } from "../data/references.ts";
import { methodFn } from "./methods.ts";

/** A reference to the struct behind a contract object, or to what is already one. */
export function emitContractObject(writer: Writer, env: Env, expr: ContractObjectExpr, expression: EmitExpression): Emitted | undefined {
  const value = expression(writer, env, expr.value);
  if (value === undefined || typeof value.kind === "string" || !isRefKind(value.kind)) return undefined;

  const { referent, writable } = value.kind;
  const contract = { ...expr.contract, args: expr.contract.args.map((arg) => typeIn(writer, arg)) };
  const kind = kindOfType(objectType(contract, writable));
  if (referent === undefined || typeof referent === "string") return undefined;
  if (isParamKind(referent)) return { js: value.js, kind };
  if (!isStructKind(referent)) return undefined;

  const table: string[] = [];
  for (const { name } of contract.methods) {
    const method = referent.struct.methods?.find((candidate) => candidate.name === name);
    const fn = method === undefined ? undefined : methodFn(writer, env.drops, referent, method, expression);
    if (method === undefined || fn === undefined) return undefined;

    // An entry takes the reference, and passes the struct, and the receiver as the method declares it.
    const receiver = method.receiver === undefined ? "" : method.receiver.type.kind === TypeKind.Ref ? "r, " : "$.copy(r.o[r.k]), ";
    table.push(`(r, ...args) => ${fn.name}(r.o[r.k], ${receiver}...args)`);
  }

  return hold(writer, `{ o: ${value.js}.o, k: ${value.js}.k, vt: [${table.join(", ")}] }`, kind);
}

/** The contract of the object that a reference of this kind refers to. */
function objectOf(kind: RefKind): ParamKind | undefined {
  const { referent } = kind;
  return referent !== undefined && typeof referent !== "string" && isParamKind(referent) && referent.object === true ? referent : undefined;
}

/** The contract that a name reaches through its references, when it holds or refers to a contract object. */
function contractOf(writer: Writer, kind: Kind | undefined): Contract | undefined {
  let reached = kind === undefined ? undefined : boundKind(kind, writer.bindings);
  while (reached !== undefined && typeof reached !== "string" && isRefKind(reached)) {
    const object = objectOf(reached);
    if (object !== undefined) return object.contract;

    reached = reached.referent;
  }

  return undefined;
}

export function isContractCall(writer: Writer, env: Env, expr: CallExpr): boolean {
  const local = expr.receiver === undefined ? undefined : env.locals.get(expr.receiver);
  return contractOf(writer, local?.kind)?.methods.some((method) => method.name === expr.name) === true;
}

/** NAME.f(...) on a contract object: a step, the check that it may be changed, then the arguments in order. */
export function emitContractCall(writer: Writer, env: Env, expr: CallExpr, expression: EmitExpression): Emitted | undefined {
  const local = expr.receiver === undefined ? undefined : env.locals.get(expr.receiver);
  const contract = contractOf(writer, local?.kind);
  const index = contract?.methods.findIndex((method) => method.name === expr.name) ?? -1;
  const method = contract?.methods[index];
  if (local === undefined || contract === undefined || method === undefined || expr.args.length !== method.params.length) return undefined;

  writer.lines.push("$.step();");
  let value: Emitted | undefined = { js: local.name, kind: boundKind(local.kind, writer.bindings) };
  // The object may be changed only when every reference passed through to it may.
  let writable = true;
  while (value !== undefined && typeof value.kind !== "string" && isRefKind(value.kind) && objectOf(value.kind) === undefined) {
    writable = writable && value.kind.writable;
    value = followed(writer, value);
  }
  if (value === undefined || typeof value.kind === "string" || !isRefKind(value.kind)) return undefined;
  if (method.mutates && !(writable && value.kind.writable)) writer.lines.push("$.immutable();");

  const bindings = bindTypes(contract.typeParams, contract.args);
  const result = kindOfType(typeIn(writer, substitute(method.returnType, bindings)));
  const { inside, take } = holding(env);
  const inputs: string[] = [];
  for (const [at, argument] of expr.args.entries()) {
    const param = method.params[at];
    const given = param === undefined ? undefined : typed(writer, inside, argument, kindOfType(typeIn(writer, substitute(param.type, bindings))), expression);
    if (given === undefined) return undefined;

    take(given);
    inputs.push(given.js);
  }

  return hold(writer, `${value.js}.vt[${index}](${[value.js, ...inputs].join(", ")})`, result);
}
