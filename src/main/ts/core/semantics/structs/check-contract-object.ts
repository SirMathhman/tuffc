// List<I32>(value): the value is a reference to a type that satisfies the contract, and the result is an object that keeps
// the reference's mutability and forgets the type.
import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import type { Contract, ContractObjectExpr } from "../../syntax/base/ast.ts";
import { objectType } from "../../syntax/types/object-type.ts";
import { typeName } from "../../syntax/types/type-name.ts";
import { meets } from "../calls/type-bounds.ts";
import type { InferKind, NameKinds } from "../calls/signature/signature.ts";
import { typeOfKind } from "../types/kind-type.ts";
import { aKind, isRefKind, type Kind } from "../types/base/kinds.ts";
import { kindOfType } from "../types/type-test.ts";

export function inferContractObject(source: string, expr: ContractObjectExpr, kinds: NameKinds, inferKind: InferKind): Result<Kind | undefined, InterpretTuffError> {
  const value = inferKind(source, expr.value, kinds);
  return value.andThen((valueValue) => {
    const name = contractName(expr.contract);
    const held = valueValue;
    if (held === undefined || !isRefKind(held)) {
      return err(problem(source, `${name}(...) is given ${held === undefined ? "a value of unknown type" : aKind(held)}, where a reference is required`, "a contract object borrows the value it is made from, and it cannot own one.", `give it a reference, such as ${name}(&mut value), or ${name}(&value) to only read.`));
    }

    const referent = held.referent === undefined ? undefined : typeOfKind(held.referent);
    if (referent === undefined || !meets(expr.contract, referent)) {
      return err(problem(source, `${name}(...) is given ${aKind(held)}, whose type does not satisfy ${name}`, "a contract object calls the contract's methods on what it refers to, so that type must declare the contract.", `refer to a struct-fn's value, and declare type NAME satisfies ${name}; beside the struct-fn.`));
    }

    return ok(kindOfType(objectType(expr.contract, held.writable)));
  });
}

function contractName(contract: Contract): string {
  const args = contract.args.length === 0 ? "" : `<${contract.args.map(typeName).join(", ")}>`;
  return echoInput(`${contract.name}${args}`);
}

function problem(source: string, cause: string, why: string, fix: string): InterpretTuffError {
  return interpretError(InterpretTuffReason.TypeMismatch, FILES.check, echoInput(source), cause, why, fix);
}
