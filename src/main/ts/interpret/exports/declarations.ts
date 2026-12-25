// Writes the TypeScript declaration of the fns that a compiled file exports, with an interface for each struct they take or give.
import { echoInput, FILES, InterpretTuffReason, interpretError, type InterpretTuffError } from "../../core/diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../core/diagnostics/result.ts";
import { allResults } from "../../core/diagnostics/result-loops.ts";
import { isArrayKind, isStructKind, ValueKind, type Kind } from "../../core/semantics/types/base/kinds.ts";
import { kindOfType } from "../../core/semantics/types/type-test.ts";
import type { StructType } from "../../core/syntax/base/ast.ts";
import type { ExportedFn } from "../../compile/js/emit.ts";
import { typeOf } from "./emit-types.ts";

/** Adds each struct that a value of the kind holds, at any depth, by its id. */
function collect(kind: Kind, structs: Map<number, StructType>): void {
  if (typeof kind === "string") return;
  if (isArrayKind(kind)) {
    collect(kind.element, structs);
    return;
  }
  if (!isStructKind(kind) || structs.has(kind.struct.id)) return;

  structs.set(kind.struct.id, kind.struct);
  for (const field of kind.struct.fields) collect(kindOfType(field.type), structs);
}

function refused(entry: string, cause: string, fix: string): InterpretTuffError {
  const why = "TypeScript passes and receives plain values, so an exported fn takes and gives only numbers, booleans, owned arrays, and structs of these with public fields.";
  return interpretError(InterpretTuffReason.Export, FILES.interpretTuff, echoInput(entry), cause, why, fix);
}

/** Why a struct has no interface, or undefined when it has one. */
function structProblem(struct: StructType, structs: readonly StructType[]): string | undefined {
  if (struct.opaque === true) return "is an extern type";
  if (struct.template !== undefined || struct.params.length > 0) return "is generic";
  if (struct.fields.some((field) => field.hidden === true)) return "has a private field";

  return structs.some((other) => other.id !== struct.id && other.name === struct.name) ? "has the name of another struct in an exported signature" : undefined;
}

function interfaceOf(entry: string, struct: StructType, structs: readonly StructType[], names: ReadonlyMap<number, string>): Result<string, InterpretTuffError> {
  const problem = structProblem(struct, structs);
  if (problem !== undefined) return err(refused(entry, `the struct "${struct.name}" in an exported signature of "${entry}" ${problem}`, `give the exported fn a plain struct in place of "${struct.name}", with a name no other struct in a signature has.`));

  return allResults(struct.fields, (field) => {
    const type = typeOf(kindOfType(field.type), names);
    return type === undefined ? err(refused(entry, `the field "${field.name}" of the struct "${struct.name}" in an exported signature of "${entry}" has a type that TypeScript cannot hold`, `change the type of the field "${field.name}", or stop exporting the fn that uses "${struct.name}".`)) : ok(`  ${field.name}: ${type};`);
  }).map((lines) => `export interface ${struct.name} {\n${lines.join("\n")}\n}`);
}

/** The declaration of one exported fn, as a constant, so that a name TypeScript reserves can still be exported. */
function fnOf(entry: string, fn: ExportedFn, index: number, names: ReadonlyMap<number, string>): Result<string, InterpretTuffError> {
  const { kinds, name } = fn;
  if (kinds === undefined) return err(refused(entry, `the exported fn "${name}" of "${entry}" is generic`, `write "${name}" without type parameters, or remove its "out".`));

  const params = kinds.params.map((kind) => typeOf(kind, names));
  const result = kinds.result === ValueKind.Void ? "void" : typeOf(kinds.result, names);
  const bad = params.findIndex((type) => type === undefined);
  if (bad !== -1) return err(refused(entry, `the parameter "${fn.params[bad]}" of the exported fn "${name}" of "${entry}" has a type that TypeScript cannot pass`, `change the type of "${fn.params[bad]}", or remove the "out" of "${name}".`));
  if (result === undefined) return err(refused(entry, `the result of the exported fn "${name}" of "${entry}" has a type that TypeScript cannot receive`, `change the result type of "${name}", or remove its "out".`));

  const written = params.map((type, at) => `${fn.params[at]}: ${type}`).join(", ");
  return ok(`declare const $${index}: (${written}) => ${result};\nexport { $${index} as ${name} };`);
}

/** The text of the .d.ts file of the compiled entry module, or why one of its exported fns cannot be exported. */
export function emitExportDeclarations(entry: string, fns: readonly ExportedFn[]): Result<string, InterpretTuffError> {
  const found = new Map<number, StructType>();
  for (const { kinds } of fns) {
    if (kinds === undefined) continue;
    for (const kind of [...kinds.params, kinds.result]) collect(kind, found);
  }

  const structs = [...found.values()];
  const names: ReadonlyMap<number, string> = new Map(structs.map((struct) => [struct.id, struct.name]));
  const header = `// Generated by tuffc from the Tuff module ${JSON.stringify(entry)}. Change the Tuff fns and run tuffc again, rather than this file.`;
  return allResults(structs, (struct) => interfaceOf(entry, struct, structs, names)).andThen((interfaces) =>
    allResults(fns.map((fn, index) => ({ fn, index })), ({ fn, index }) => fnOf(entry, fn, index, names)).map((declared) => [header, ...interfaces, ...declared].join("\n\n") + "\n"),
  );
}
