// type NAME satisfies CONTRACT;: each method of the contract must be an out fn of the struct, with the same signature.
import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import { TypeKind, type MethodDecl, type SatisfiesStatement, type ContractMethod } from "../../syntax/base/ast.ts";
import { bindTypes, substitute, type Bindings } from "../../syntax/types/instantiate.ts";
import { sameType } from "../../syntax/types/same-type.ts";
import { typeName } from "../../syntax/types/type-name.ts";
import { resolveStruct } from "../types/this-result.ts";
import { err, ok, type Result } from "../../diagnostics/result.ts";
import { CLOSURE_KEY } from "../calls/signature/name-keys.ts";
import { FIRST_PASS_KEY } from "../functions/functions.ts";
import { SCOPE_MARK, signatureKey, type NameKinds } from "../calls/signature/signature.ts";

/** Checks the declaration, which adds no name. The first check of an enclosing body only finds its struct, so it waits. */
export function checkSatisfies(source: string, stmt: SatisfiesStatement, kinds: NameKinds): Result<NameKinds, InterpretTuffError> {
  const problem = kinds.has(FIRST_PASS_KEY) ? undefined : placeProblem(source, stmt, kinds) ?? satisfiesProblem(source, stmt);
  return problem === undefined ? ok(kinds) : err(problem);
}

/**
 * The problem with a declaration that is not in the fn body that declares its struct-fn. It holds wherever the struct-fn is
 * used, so it cannot sit in the body of another fn.
 */
function placeProblem(source: string, stmt: SatisfiesStatement, kinds: NameKinds): InterpretTuffError | undefined {
  const keys = [...kinds.keys()];
  if (keys.indexOf(signatureKey(stmt.struct.name)) > Math.max(keys.lastIndexOf(SCOPE_MARK), keys.lastIndexOf(CLOSURE_KEY))) return undefined;

  return interpretError(
    InterpretTuffReason.MalformedExpression,
    FILES.check,
    echoInput(source),
    `"type ${echoInput(stmt.struct.name)} satisfies ${echoInput(stmt.contract.name)}" is in another fn body than the one that declares "${echoInput(stmt.struct.name)}"`,
    "a contract holds for a struct-fn everywhere it is used, so it is declared beside the struct-fn.",
    `move the declaration into the body that declares fn ${echoInput(stmt.struct.name)}, after the fn.`,
  );
}

/** The problem with the declaration, or undefined when the struct has every method the contract asks for. */
function satisfiesProblem(source: string, stmt: SatisfiesStatement): InterpretTuffError | undefined {
  const methods = resolveStruct(stmt.struct.template ?? stmt.struct).methods ?? [];
  const bindings = bindTypes(stmt.contract.typeParams, stmt.contract.args);
  for (const wanted of stmt.contract.methods) {
    const found = methods.find((method) => method.name === wanted.name && method.private !== true);
    const why = found === undefined ? `it has no out fn "${wanted.name}"` : mismatch(found, wanted, bindings);
    if (why !== undefined) {
      return interpretError(
        InterpretTuffReason.TypeMismatch,
        FILES.check,
        echoInput(source),
        `"${echoInput(stmt.struct.name)}" does not satisfy the contract "${echoInput(stmt.contract.name)}": ${why}`,
        "a type satisfies a contract only when it has each of its methods, with the same parameter and return types.",
        `declare out fn ${wanted.name} in "${echoInput(stmt.struct.name)}" with the signature the contract gives.`,
      );
    }
  }

  return undefined;
}

/** How a method differs from the one a contract asks for, or undefined when it fits. */
function mismatch(found: MethodDecl, wanted: ContractMethod, bindings: Bindings): string | undefined {
  if ((found.modules?.length ?? 0) > 0) return `"${wanted.name}" calls another module, which a call through the contract would not track`;
  if (found.mutates === true && !wanted.mutates) return `"${wanted.name}" changes the struct, but the contract does not take &mut this`;
  if (found.params.length !== wanted.params.length) return `"${wanted.name}" takes ${found.params.length} parameters, but the contract asks for ${wanted.params.length}`;

  for (const [index, param] of wanted.params.entries()) {
    const type = substitute(param.type, bindings);
    const own = found.params[index];
    const given = own?.type;
    // A contract states no refinement, so a method whose parameter has one does not match the contract's plain parameter.
    if (own !== undefined && given?.kind === TypeKind.Sized && given.refinement !== undefined) return `the parameter "${own.name}" of "${wanted.name}" is ${typeName(given)}, a refinement that the contract cannot state`;
    if (given !== undefined && !sameType(given, type)) return `the parameter "${param.name}" of "${wanted.name}" is ${typeName(given)}, but the contract asks for ${typeName(type)}`;
  }

  const result = substitute(wanted.returnType, bindings);
  const same = result.kind === TypeKind.Void ? found.returnType.kind === TypeKind.Void : sameType(found.returnType, result);
  return same ? undefined : `"${wanted.name}" returns ${typeName(found.returnType)}, but the contract asks for ${typeName(result)}`;
}
